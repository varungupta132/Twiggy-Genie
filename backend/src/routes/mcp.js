/**
 * MCP router — mounted at /mcp inside the backend Express app.
 *
 * Single-URL strategy: backend (:3001) serves:
 *   /api/*          → REST commerce API
 *   /mcp            → MCP StreamableHTTP endpoint
 *   /               → (proxied to by Vite in dev, or served as static in prod)
 *
 * This means one public URL (e.g. https://twiggy.up.railway.app) works for:
 *   - POST /api/eval/token        (test harness)
 *   - POST /mcp                   (MCP Inspector / Claude Desktop)
 *   - GET  /                      (Genie web app — Vite proxy in dev, static in prod)
 *
 * The separate mcp-server/ process is still available for local dev but is
 * NOT required; genie.js always connects to MCP_URL = http://localhost:PORT/mcp.
 */

'use strict';

const express  = require('express');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z }    = require('zod');
const jwt      = require('jsonwebtoken');
const { getDb, rowToObj } = require('../db/schema');

const router = express.Router();

// ── Auth: verify bearer token and load user ───────────────────────────────────
async function authenticate(authHeader) {
  if (!authHeader?.startsWith('Bearer ')) {
    const e = new Error('Missing Authorization: Bearer <token>'); e.statusCode = 401; throw e;
  }
  const token = authHeader.slice(7);
  let payload;
  try { payload = jwt.verify(token, process.env.JWT_SECRET); }
  catch { const e = new Error('Invalid or expired token'); e.statusCode = 401; throw e; }

  const db = getDb();
  const r  = await db.execute({ sql: 'SELECT * FROM users WHERE id=?', args: [payload.userId] });
  if (r.rows.length === 0) { const e = new Error('User not found'); e.statusCode = 401; throw e; }
  const user = rowToObj(r.rows[0], r.columns);
  user.allergens = JSON.parse(user.allergens || '[]');
  return { user, rawToken: token };
}

// ── Service-layer helpers (call REST routes on same process via import) ────────
// We re-use the existing REST logic by importing the service functions rather
// than making HTTP calls to ourselves, keeping latency near-zero.
const { getDb: db } = require('../db/schema');

// Forward a request to the same Express app as a loopback fetch.
// This keeps MCP tools thin and guardrails in one place (REST routes).
const SELF = `http://localhost:${process.env.PORT || 3001}`;

async function selfGet(path, token) {
  const r = await fetch(`${SELF}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || `${r.status}`); e.statusCode = r.status; e.body = j; throw e; }
  return j;
}
async function selfPost(path, body, token) {
  const r = await fetch(`${SELF}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || `${r.status}`); e.statusCode = r.status; e.body = j; throw e; }
  return j;
}

// ── Tool helpers ──────────────────────────────────────────────────────────────
const ok  = d  => ({ content: [{ type: 'text', text: JSON.stringify(d, null, 2) }] });
const err = msg => ({ content: [{ type: 'text', text: JSON.stringify({ error: msg }) }], isError: true });

function qs(params) {
  return Object.entries(params)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

// ── MCP server factory (stateless, one per HTTP request) ─────────────────────
function createMcpServer(token) {
  const server = new McpServer({ name: 'twiggy-genie', version: '1.0.0' });

  server.tool('search_restaurants',
    'Search open restaurants by city, cuisine, diet, max price, min rating, max ETA minutes.',
    {
      city:            z.string().optional(),
      cuisine:         z.string().optional(),
      veg_only:        z.boolean().optional(),
      jain_only:       z.boolean().optional(),
      max_price:       z.number().optional(),
      min_rating:      z.number().optional(),
      max_eta_minutes: z.number().optional(),
      sort_by:         z.enum(['rating','distance','price']).optional(),
      limit:           z.number().optional()
    },
    async p => {
      try {
        const q = qs({ city:p.city, cuisine:p.cuisine, veg:p.veg_only?'true':undefined,
          jain:p.jain_only?'true':undefined, max_price:p.max_price,
          min_rating:p.min_rating, max_eta:p.max_eta_minutes,
          sort_by:p.sort_by, limit:p.limit||10 });
        return ok(await selfGet(`/api/restaurants${q?'?'+q:''}`, token));
      } catch(e) { return err(e.message); }
    }
  );

  server.tool('get_menu',
    'Get menu for a restaurant. User allergens are automatically excluded.',
    {
      restaurant_id:  z.string(),
      veg_only:       z.boolean().optional(),
      jain_only:      z.boolean().optional(),
      max_price:      z.number().optional(),
      max_spice_level:z.number().min(1).max(5).optional(),
      min_rating:     z.number().optional()
    },
    async p => {
      try {
        const q = qs({ veg:p.veg_only?'true':undefined, jain:p.jain_only?'true':undefined,
          max_price:p.max_price, spice_level:p.max_spice_level, min_rating:p.min_rating });
        return ok(await selfGet(`/api/restaurants/${p.restaurant_id}/menu${q?'?'+q:''}`, token));
      } catch(e) { return err(e.message); }
    }
  );

  server.tool('add_to_cart',
    'Add or update a dish in the cart. Diet and allergen guardrails enforced server-side.',
    { dish_id: z.string(), quantity: z.number().min(1).optional() },
    async p => {
      try { return ok(await selfPost('/api/cart/items', { dish_id:p.dish_id, quantity:p.quantity||1 }, token)); }
      catch(e) { return err(e.message + (e.body?.guardrail ? ` [guardrail:${e.body.guardrail}]` : '')); }
    }
  );

  server.tool('view_cart', 'View current cart.', {},
    async () => { try { return ok(await selfGet('/api/cart', token)); } catch(e) { return err(e.message); } }
  );

  server.tool('preview_order',
    'Preview the order. Returns items, total, ETA, budget warnings and a confirmation_id (expires 10 min). ALWAYS show this to the user and wait for explicit "yes" before placing.',
    {},
    async () => { try { return ok(await selfPost('/api/orders/preview', {}, token)); } catch(e) { return err(e.message); } }
  );

  server.tool('place_order',
    'Place order using the confirmation_id from preview_order. Requires user explicit confirmation. All guardrails re-run.',
    { confirmation_id: z.string(), delivery_address: z.string().optional() },
    async p => {
      try { return ok(await selfPost('/api/orders/place', { confirmation_id:p.confirmation_id, delivery_address:p.delivery_address }, token)); }
      catch(e) { return err(e.message); }
    }
  );

  server.tool('track_order', 'Track order status and history.', { order_id: z.string() },
    async p => { try { return ok(await selfGet(`/api/orders/${p.order_id}`, token)); } catch(e) { return err(e.message); } }
  );

  server.tool('cancel_order', 'Cancel a PLACED or ACCEPTED order.', { order_id: z.string() },
    async p => { try { return ok(await selfPost(`/api/orders/${p.order_id}/cancel`, {}, token)); } catch(e) { return err(e.message); } }
  );

  return server;
}

// ── POST /mcp ─────────────────────────────────────────────────────────────────
router.post('/', async (req, res) => {
  let token;
  try { ({ rawToken: token } = await authenticate(req.headers['authorization'])); }
  catch (e) { return res.status(e.statusCode || 401).json({ error: e.message }); }

  const server    = createMcpServer(token);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  res.on('close', () => { transport.close().catch(()=>{}); server.close().catch(()=>{}); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: 'MCP error' });
  }
});

// ── GET /mcp (SSE channel) ────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  let token;
  try { ({ rawToken: token } = await authenticate(req.headers['authorization'])); }
  catch (e) { return res.status(e.statusCode || 401).json({ error: e.message }); }

  const server    = createMcpServer(token);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  res.on('close', () => { transport.close().catch(()=>{}); server.close().catch(()=>{}); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: 'MCP error' });
  }
});

// DELETE /mcp
router.delete('/', (req, res) => res.json({ message: 'Session closed' }));

module.exports = router;
