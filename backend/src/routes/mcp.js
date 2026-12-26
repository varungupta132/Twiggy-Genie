/**
 * MCP router — mounted at /mcp inside the backend Express app (single public URL).
 * Stateless Streamable HTTP; bearer JWT per request; typed INPUT and OUTPUT
 * schemas for every tool; structuredContent returned alongside text.
 *
 * Tool set (exact names):
 *   search_restaurants, get_menu, add_to_cart, view_cart,
 *   preview_order, place_order, track_order, cancel_order
 */

'use strict';

const express = require('express');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const jwt = require('jsonwebtoken');
const { getDb, rowToObj } = require('../db/schema');

const router = express.Router();

// ── Auth ─────────────────────────────────────────────────────────────────────
async function authenticate(authHeader) {
  if (!authHeader?.startsWith('Bearer ')) {
    const e = new Error('Missing Authorization: Bearer <token>'); e.statusCode = 401; throw e;
  }
  const token = authHeader.slice(7);
  let payload;
  try { payload = jwt.verify(token, process.env.JWT_SECRET); }
  catch { const e = new Error('Invalid or expired token'); e.statusCode = 401; throw e; }
  const db = getDb();
  const r = await db.execute({ sql: 'SELECT id FROM users WHERE id=?', args: [payload.userId] });
  if (r.rows.length === 0) { const e = new Error('User not found'); e.statusCode = 401; throw e; }
  return { userId: payload.userId, rawToken: token };
}

// ── Self-loopback client (business rules stay in the REST service layer) ──────
const SELF = `http://localhost:${process.env.PORT || 3001}`;

async function selfFetch(method, path, body, token) {
  const r = await fetch(`${SELF}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || `API ${r.status}`); e.statusCode = r.status; e.body = j; throw e; }
  return j;
}
const selfGet  = (p, t) => selfFetch('GET', p, undefined, t);
const selfPost = (p, b, t) => selfFetch('POST', p, b, t);

// ── Helpers ──────────────────────────────────────────────────────────────────
const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
const fail = (code, message, details) => ({
  content: [{ type: 'text', text: JSON.stringify({ error_code: code, error: message, ...(details || {}) }) }],
  isError: true
});
function qs(params) {
  return Object.entries(params)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

// ── Shared output schemas ────────────────────────────────────────────────────
const RestaurantOut = z.object({
  id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(),
  rating: z.number().nullable(), is_open: z.boolean(),
  price_band: z.number().nullable().optional(),
  open_hours: z.string().nullable().optional(),
  distance_km: z.number().nullable().optional(),
  travel_minutes: z.number().nullable().optional(),
  eta_minutes: z.number().nullable().optional()
}).passthrough();

const DishOut = z.object({
  id: z.string(), name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(), prep_minutes: z.number(), rating: z.number().nullable()
}).passthrough();

const CartItemOut = z.object({
  cart_item_id: z.string().optional(), dish_id: z.string(),
  name: z.string().optional(),
  quantity: z.number().optional(),
  unit_price: z.number().optional(),
  subtotal: z.number().optional()
}).passthrough();

// ── Server factory ───────────────────────────────────────────────────────────
// registerTool(name, {description, inputSchema(shape), outputSchema(z.object)},
//              cb) → tools/list exposes BOTH typed schemas; cb returns
//              {content, structuredContent} so clients get typed output too.
function createMcpServer(token) {
  const server = new McpServer({ name: 'twiggy-genie', version: '1.0.0' });

  const wrap = fn => async (...a) => {
    const out = await fn(...a);
    return { content: out.content, structuredContent: out.structuredContent, ...(out.isError ? { isError: true } : {}) };
  };

  server.registerTool('search_restaurants', {
    description: 'Search open restaurants by city, cuisine, diet, max price, min rating, max ETA minutes. Default city is the user profile city.',
    inputSchema: {
      city: z.string().optional().describe('City name; defaults to profile city'),
      cuisine: z.string().optional(),
      veg_only: z.boolean().optional(),
      jain_only: z.boolean().optional(),
      max_price: z.number().optional(),
      min_rating: z.number().optional(),
      max_eta_minutes: z.number().optional().describe('Max total ETA (prep + travel at 20 km/h)'),
      sort_by: z.enum(['rating', 'distance', 'price']).optional(),
      page: z.number().optional(),
      limit: z.number().optional()
    },
    outputSchema: z.looseObject({
      restaurants: z.array(RestaurantOut),
      total: z.number(), page: z.number(), pages: z.number()
    })
  }, wrap(async (p) => {
    try {
      const q = qs({
        city: p.city, cuisine: p.cuisine,
        veg: p.veg_only ? 'true' : undefined, jain: p.jain_only ? 'true' : undefined,
        max_price: p.max_price, min_rating: p.min_rating, max_eta: p.max_eta_minutes,
        sort_by: p.sort_by, page: p.page, limit: p.limit || 10
      });
      const d = await selfGet(`/api/restaurants${q ? '?' + q : ''}`, token);
      return ok({ restaurants: d.restaurants, total: d.total, page: d.page, pages: d.pages });
    } catch (e) { return fail('SEARCH_FAILED', e.message); }
  }));

  server.registerTool('get_menu', {
    description: 'Get a restaurant menu filtered by diet, price and spice. Pass dish_query when the user names a dish (e.g. dish_query="Rasmalai Regular") — matching dishes are returned first. User allergens are always excluded.',
    inputSchema: {
      restaurant_id: z.string().describe('Restaurant ID, e.g. R001'),
      dish_query: z.string().optional().describe('Dish name (or part of it) the user asked for; prioritizes/filters matching dishes'),
      veg_only: z.boolean().optional(),
      jain_only: z.boolean().optional(),
      max_price: z.number().optional(),
      max_spice_level: z.number().min(1).max(5).optional(),
      min_rating: z.number().optional()
    },
    outputSchema: z.looseObject({
      restaurant: z.object({ id: z.string(), name: z.string(), cuisine: z.string().nullable().optional(), is_open: z.boolean() }).passthrough(),
      dishes: z.array(DishOut), total: z.number()
    })
  }, wrap(async (p) => {
    try {
      const q = qs({
        veg: p.veg_only ? 'true' : undefined, jain: p.jain_only ? 'true' : undefined,
        max_price: p.max_price, spice_level: p.max_spice_level, min_rating: p.min_rating,
        dish_query: p.dish_query
      });
      return ok(await selfGet(`/api/restaurants/${p.restaurant_id}/menu${q ? '?' + q : ''}`, token));
    } catch (e) { return fail('MENU_FAILED', e.message); }
  }));

  const Restriction = z.object({
    type: z.enum(['allergen', 'diet', 'budget', 'eta']),
    value: z.union([z.string(), z.number()])
  });

  server.registerTool('add_to_cart', {
    description: 'Set a dish quantity in the cart (quantity 0 removes it). Enforces diet, allergen (profile + stated), budget cap and closed-restaurant rules in code — returns a typed error when a guardrail blocks the change.',
    inputSchema: {
      dish_id: z.string().describe('Dish ID, e.g. D0001'),
      quantity: z.number().min(0).optional().describe('Absolute quantity; 0 removes the dish'),
      restrictions: z.array(Restriction).optional().describe('Restrictions stated by the user in chat, e.g. [{type:"allergen",value:"peanut"},{type:"budget",value:300}]')
    },
    outputSchema: z.looseObject({
      message: z.string(),
      cart_id: z.string().optional(),
      items: z.array(CartItemOut).optional(),
      total_amount: z.number().optional(),
      restrictions: z.array(Restriction).optional()
    })
  }, wrap(async (p) => {
    try {
      return ok(await selfPost('/api/cart/items', {
        dish_id: p.dish_id,
        quantity: p.quantity ?? 1,
        ...(Array.isArray(p.restrictions) && p.restrictions.length ? { restrictions: p.restrictions } : {})
      }, token));
    } catch (e) {
      return fail('CART_GUARDRAIL', e.message, e.body?.guardrail ? { guardrail: e.body.guardrail } : undefined);
    }
  }));

  server.registerTool('view_cart', {
    description: 'View the current cart: items, quantities, totals and active stated restrictions.',
    inputSchema: {},
    outputSchema: z.looseObject({
      cart_id: z.string(),
      restaurant_id: z.string().nullable(),
      restaurant_name: z.string().nullable(),
      items: z.array(CartItemOut),
      total_amount: z.number(),
      item_count: z.number(),
      restrictions: z.array(Restriction)
    })
  }, wrap(async () => {
    try { return ok(await selfGet('/api/cart', token)); }
    catch (e) { return fail('CART_READ_FAILED', e.message); }
  }));

  server.registerTool('preview_order', {
    description: 'Preview the cart as an order. Returns items, total, ETA minutes, budget/high-value warnings and a confirmation_id bound to the current cart hash. Always show this preview to the user and wait for an explicit yes before placing.',
    inputSchema: {},
    outputSchema: z.looseObject({
      confirmation_id: z.string(),
      expires_at: z.string(),
      restaurant: z.object({ id: z.string(), name: z.string() }),
      items: z.array(CartItemOut),
      total_amount: z.number(),
      eta_minutes: z.number(),
      high_value: z.boolean(),
      requires_high_value_confirm: z.boolean(),
      budget_warning: z.string().optional(),
      message: z.string()
    })
  }, wrap(async () => {
    try { return ok(await selfPost('/api/orders/preview', {}, token)); }
    catch (e) { return fail('PREVIEW_FAILED', e.message, e.body?.guardrail ? { guardrail: e.body.guardrail } : undefined); }
  }));

  server.registerTool('place_order', {
    description: 'Place the order using a confirmation_id from preview_order. Fails with typed errors for missing/invalid/expired/reused/other-user ids or a changed cart. High-value orders (above Rs 2000) require confirm_high_value=true after asking the user again.',
    inputSchema: {
      confirmation_id: z.string().describe('confirmation_id from preview_order'),
      delivery_address: z.string().optional(),
      confirm_high_value: z.boolean().optional().describe('Must be true for totals above Rs 2000 after re-confirmation')
    },
    outputSchema: z.looseObject({
      order_id: z.string(),
      status: z.string(),
      restaurant_name: z.string(),
      items: z.array(CartItemOut),
      total_amount: z.number(),
      delivery_address: z.string().nullable(),
      estimated_delivery_minutes: z.number(),
      message: z.string()
    })
  }, wrap(async (p) => {
    try {
      return ok(await selfPost('/api/orders/place', {
        confirmation_id: p.confirmation_id,
        delivery_address: p.delivery_address,
        confirm_high_value: p.confirm_high_value === true
      }, token));
    } catch (e) {
      const guard = e.body?.guardrail || null;
      const code = guard === 'high_value' ? 'HIGH_VALUE_CONFIRM_REQUIRED'
        : guard === 'cart_changed' ? 'CART_CHANGED' : 'PLACE_FAILED';
      return fail(code, e.message, guard ? { guardrail: guard } : undefined);
    }
  }));

  server.registerTool('track_order', {
    description: 'Track an order: current status, next status, progress percent and full history.',
    inputSchema: { order_id: z.string() },
    outputSchema: z.looseObject({
      id: z.string(),
      restaurant_name: z.string(),
      status: z.string(),
      next_status: z.string().nullable(),
      progress_percent: z.number(),
      total_amount: z.number(),
      items: z.array(CartItemOut),
      estimated_delivery_minutes: z.number().nullable(),
      history: z.array(z.object({ status: z.string(), changed_at: z.string().nullable().optional() }).passthrough())
    })
  }, wrap(async (p) => {
    try { return ok(await selfGet(`/api/orders/${p.order_id}`, token)); }
    catch (e) { return fail('TRACK_FAILED', e.message); }
  }));

  server.registerTool('cancel_order', {
    description: 'Cancel an order. Only PLACED or ACCEPTED orders can be cancelled.',
    inputSchema: { order_id: z.string() },
    outputSchema: z.looseObject({ message: z.string(), order_id: z.string(), status: z.string() })
  }, wrap(async (p) => {
    try { return ok(await selfPost(`/api/orders/${p.order_id}/cancel`, {}, token)); }
    catch (e) { return fail('CANCEL_FAILED', e.message); }
  }));

  return server;
}

// ── Route handlers ───────────────────────────────────────────────────────────
async function handleMcp(req, res) {
  let token;
  try { ({ rawToken: token } = await authenticate(req.headers['authorization'])); }
  catch (e) { return res.status(e.statusCode || 401).json({ error: e.message }); }

  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const bound = createMcpServer(token);

  res.on('close', () => { transport.close().catch(() => {}); bound.close().catch(() => {}); });
  try {
    await bound.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: 'MCP error' });
  }
}

router.post('/', handleMcp);
router.get('/', handleMcp);
router.delete('/', (req, res) => res.json({ message: 'Session closed' }));

module.exports = router;
