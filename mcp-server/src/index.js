require('dotenv').config();
const express = require('express');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const { verifyBearerToken } = require('./auth');
const { apiGet, apiPost, apiDelete } = require('./api-client');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3002;

// ─── Tool helpers ────────────────────────────────────────────────────────────

function toolSuccess(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
  };
}

function toolError(message, details) {
  return {
    content: [{
      type: 'text',
      text: JSON.stringify({ error: message, ...(details ? { details } : {}) }, null, 2)
    }],
    isError: true
  };
}

// Build query string from non-undefined params
function buildQuery(params) {
  const qs = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return qs ? `?${qs}` : '';
}

// ─── MCP Server factory (one per request for per-user auth) ──────────────────

function createMcpServer(userToken) {
  const server = new McpServer({
    name: 'twiggy-genie',
    version: '1.0.0'
  });

  // ── Tool 1: search_restaurants ─────────────────────────────────────────────
  server.tool(
    'search_restaurants',
    'Search for restaurants by city, cuisine, dietary preference, price, rating, and delivery ETA. Returns a list of matching restaurants.',
    {
      city: z.string().optional().describe('City name (Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune). Defaults to user\'s city.'),
      cuisine: z.string().optional().describe('Cuisine type, e.g. "South Indian", "Chinese", "North Indian"'),
      veg_only: z.boolean().optional().describe('If true, only return restaurants with vegetarian dishes'),
      jain_only: z.boolean().optional().describe('If true, only return restaurants with Jain-friendly dishes'),
      max_price: z.number().optional().describe('Maximum price (₹) for a dish in the restaurant'),
      min_rating: z.number().optional().describe('Minimum restaurant rating (0-5)'),
      max_eta_minutes: z.number().optional().describe('Maximum delivery ETA in minutes (requires user lat/lng)'),
      sort_by: z.enum(['rating', 'distance', 'price']).optional().describe('Sort results by rating, distance, or price'),
      page: z.number().optional().describe('Page number (default 1)'),
      limit: z.number().optional().describe('Results per page (max 20)')
    },
    async (params) => {
      try {
        const qs = buildQuery({
          city: params.city,
          cuisine: params.cuisine,
          veg: params.veg_only ? 'true' : undefined,
          jain: params.jain_only ? 'true' : undefined,
          max_price: params.max_price,
          min_rating: params.min_rating,
          max_eta: params.max_eta_minutes,
          sort_by: params.sort_by,
          page: params.page,
          limit: params.limit
        });
        const data = await apiGet(`/api/restaurants${qs}`, userToken);
        return toolSuccess({
          restaurants: data.restaurants,
          total: data.total,
          page: data.page,
          pages: data.pages
        });
      } catch (e) {
        return toolError(e.message);
      }
    }
  );

  // ── Tool 2: get_menu ────────────────────────────────────────────────────────
  server.tool(
    'get_menu',
    'Get the menu for a specific restaurant, filtered by dietary preference, allergens, price, and spice level. The user\'s allergens are automatically excluded.',
    {
      restaurant_id: z.string().describe('Restaurant ID, e.g. "R001"'),
      veg_only: z.boolean().optional().describe('Return only vegetarian dishes'),
      jain_only: z.boolean().optional().describe('Return only Jain-friendly dishes'),
      max_price: z.number().optional().describe('Maximum dish price in ₹'),
      max_spice_level: z.number().min(1).max(5).optional().describe('Maximum spice level (1=mild, 5=very hot)'),
      min_rating: z.number().optional().describe('Minimum dish rating')
    },
    async (params) => {
      try {
        const qs = buildQuery({
          veg: params.veg_only ? 'true' : undefined,
          jain: params.jain_only ? 'true' : undefined,
          max_price: params.max_price,
          spice_level: params.max_spice_level,
          min_rating: params.min_rating
        });
        const data = await apiGet(`/api/restaurants/${params.restaurant_id}/menu${qs}`, userToken);
        return toolSuccess(data);
      } catch (e) {
        return toolError(e.message);
      }
    }
  );

  // ── Tool 3: add_to_cart ─────────────────────────────────────────────────────
  server.tool(
    'add_to_cart',
    'Add a dish to the cart. Automatically enforces diet and allergen constraints — will refuse if the dish violates the user\'s profile. Returns the updated cart.',
    {
      dish_id: z.string().describe('Dish ID, e.g. "D0001"'),
      quantity: z.number().min(1).optional().describe('Quantity to add (default 1)')
    },
    async (params) => {
      try {
        const data = await apiPost('/api/cart/items', {
          dish_id: params.dish_id,
          quantity: params.quantity || 1
        }, userToken);
        return toolSuccess(data);
      } catch (e) {
        // Return guardrail errors clearly so the agent can explain them to the user
        if (e.body?.guardrail) {
          return toolError(e.message, { guardrail: e.body.guardrail });
        }
        return toolError(e.message);
      }
    }
  );

  // ── Tool 4: view_cart ────────────────────────────────────────────────────────
  server.tool(
    'view_cart',
    'View the current cart contents, item quantities, prices, and total amount.',
    {},
    async () => {
      try {
        const data = await apiGet('/api/cart', userToken);
        return toolSuccess(data);
      } catch (e) {
        return toolError(e.message);
      }
    }
  );

  // ── Tool 5: preview_order ────────────────────────────────────────────────────
  server.tool(
    'preview_order',
    'Preview the order and get a confirmation_id. This confirmation_id is REQUIRED to place the order and expires in 10 minutes. Always call this before place_order and show the preview to the user.',
    {},
    async () => {
      try {
        const data = await apiPost('/api/orders/preview', {}, userToken);
        return toolSuccess({
          confirmation_id: data.confirmation_id,
          expires_at: data.expires_at,
          restaurant: data.restaurant,
          items: data.items,
          total_amount: data.total_amount,
          estimated_prep_minutes: data.estimated_prep_minutes,
          budget_warning: data.budget_warning,
          message: data.message
        });
      } catch (e) {
        return toolError(e.message);
      }
    }
  );

  // ── Tool 6: place_order ──────────────────────────────────────────────────────
  server.tool(
    'place_order',
    'Place the order using a confirmation_id from preview_order. The confirmation_id must be valid and unexpired. Never call this without first calling preview_order and getting user confirmation.',
    {
      confirmation_id: z.string().describe('The confirmation_id returned by preview_order. Required and must not be expired.'),
      delivery_address: z.string().optional().describe('Delivery address. Uses profile address if not provided.')
    },
    async (params) => {
      try {
        if (!params.confirmation_id) {
          return toolError('confirmation_id is required. Call preview_order first to get one.');
        }
        const data = await apiPost('/api/orders/place', {
          confirmation_id: params.confirmation_id,
          delivery_address: params.delivery_address
        }, userToken);
        return toolSuccess(data);
      } catch (e) {
        return toolError(e.message);
      }
    }
  );

  // ── Tool 7: track_order ──────────────────────────────────────────────────────
  server.tool(
    'track_order',
    'Track an existing order status. Returns current status, progress, estimated delivery time, and status history.',
    {
      order_id: z.string().describe('Order ID returned when the order was placed')
    },
    async (params) => {
      try {
        const data = await apiGet(`/api/orders/${params.order_id}`, userToken);
        return toolSuccess({
          order_id: data.id,
          status: data.status,
          next_status: data.next_status,
          progress_percent: data.progress_percent,
          restaurant_name: data.restaurant_name,
          total_amount: data.total_amount,
          estimated_delivery_minutes: data.estimated_delivery_minutes,
          placed_at: data.placed_at,
          history: data.history
        });
      } catch (e) {
        return toolError(e.message);
      }
    }
  );

  // ── Tool 8: cancel_order ─────────────────────────────────────────────────────
  server.tool(
    'cancel_order',
    'Cancel an order. Only PLACED or ACCEPTED orders can be cancelled.',
    {
      order_id: z.string().describe('Order ID to cancel')
    },
    async (params) => {
      try {
        const data = await apiPost(`/api/orders/${params.order_id}/cancel`, {}, userToken);
        return toolSuccess(data);
      } catch (e) {
        return toolError(e.message);
      }
    }
  );

  return server;
}

// ─── MCP Endpoint: POST /mcp ─────────────────────────────────────────────────
// Streamable HTTP transport — one session per request, authenticated per user

app.post('/mcp', async (req, res) => {
  let userToken;

  // Authenticate
  try {
    const payload = verifyBearerToken(req.headers['authorization']);
    userToken = req.headers['authorization'].slice(7); // raw JWT
  } catch (e) {
    return res.status(e.statusCode || 401).json({ error: e.message });
  }

  // Create a fresh MCP server instance bound to this user's token
  const server = createMcpServer(userToken);

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined // stateless per request
  });

  res.on('close', () => {
    transport.close();
    server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error('MCP transport error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'MCP server error' });
    }
  }
});

// GET /mcp — SSE for server-initiated messages (optional, some clients use it)
app.get('/mcp', async (req, res) => {
  let userToken;
  try {
    verifyBearerToken(req.headers['authorization']);
    userToken = req.headers['authorization'].slice(7);
  } catch (e) {
    return res.status(e.statusCode || 401).json({ error: e.message });
  }

  const server = createMcpServer(userToken);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  res.on('close', () => { transport.close(); server.close(); });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ error: 'MCP server error' });
  }
});

// DELETE /mcp — session teardown
app.delete('/mcp', async (req, res) => {
  res.json({ message: 'Session closed' });
});

// Health
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'twiggy-mcp-server', timestamp: new Date().toISOString() });
});

// Tool list (no auth) — for discovery
app.get('/tools', (req, res) => {
  res.json({
    tools: [
      { name: 'search_restaurants', description: 'Search restaurants by city, cuisine, diet, price, ETA' },
      { name: 'get_menu', description: 'Get menu for a restaurant with filters' },
      { name: 'add_to_cart', description: 'Add dish to cart (enforces diet+allergen guardrails)' },
      { name: 'view_cart', description: 'View current cart' },
      { name: 'preview_order', description: 'Preview order and get confirmation_id' },
      { name: 'place_order', description: 'Place order using confirmation_id from preview_order' },
      { name: 'track_order', description: 'Track order status and history' },
      { name: 'cancel_order', description: 'Cancel a PLACED or ACCEPTED order' }
    ],
    mcp_endpoint: '/mcp',
    auth: 'Bearer token — POST /api/eval/token to get a test token'
  });
});

app.listen(PORT, () => {
  console.log(`\n🤖 Twiggy MCP Server running on http://localhost:${PORT}`);
  console.log(`   MCP endpoint:  POST http://localhost:${PORT}/mcp`);
  console.log(`   Auth:          Bearer token (get from POST /api/eval/token on backend)`);
  console.log(`   Tools:         GET http://localhost:${PORT}/tools`);
  console.log(`   Health:        GET http://localhost:${PORT}/health\n`);
});
