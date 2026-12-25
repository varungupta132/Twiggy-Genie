const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db/schema');
const { authenticateToken, rowToObj } = require('../middleware/auth');
const { checkBudgetWarning } = require('../middleware/guardrails');

// In-memory SSE subscribers: orderId → Set of res objects
const sseSubscribers = new Map();

function notifyOrderUpdate(orderId, status, data) {
  const subs = sseSubscribers.get(orderId);
  if (!subs || subs.size === 0) return;
  const payload = JSON.stringify({ order_id: orderId, status, ...data });
  for (const res of subs) {
    try { res.write(`data: ${payload}\n\n`); } catch (_) {}
  }
  if (status === 'DELIVERED' || status === 'CANCELLED') {
    sseSubscribers.delete(orderId);
  }
}

const router = express.Router();

function rowsToObjs(result) {
  return result.rows.map(row => rowToObj(row, result.columns));
}

const ORDER_LIFECYCLE = ['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'];

function scheduleOrderProgression(orderId) {
  const transitions = [
    { status: 'ACCEPTED',         delay: 15000 },
    { status: 'PREPARING',        delay: 45000 },
    { status: 'OUT_FOR_DELIVERY', delay: 90000 },
    { status: 'DELIVERED',        delay: 150000 }
  ];
  for (const { status, delay } of transitions) {
    setTimeout(async () => {
      try {
        const db = getDb();
        const r = await db.execute({ sql: 'SELECT status FROM orders WHERE id=?', args: [orderId] });
        if (r.rows.length === 0 || r.rows[0][0] === 'CANCELLED') return;
        await db.execute({ sql: 'UPDATE orders SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?', args: [status, orderId] });
        await db.execute({ sql: 'INSERT INTO order_history (id, order_id, status) VALUES (?,?,?)', args: [uuidv4(), orderId, status] });
        // Push SSE update
        notifyOrderUpdate(orderId, status, { updated_at: new Date().toISOString() });
      } catch (e) { console.error('Order progression error:', e.message); }
    }, delay);
  }
}

// POST /api/orders/preview
router.post('/preview', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const cartR = await db.execute({ sql: 'SELECT * FROM carts WHERE user_id=?', args: [req.user.id] });
    if (cartR.rows.length === 0) return res.status(400).json({ error: 'Cart is empty' });
    const cart = rowToObj(cartR.rows[0], cartR.columns);
    if (!cart.restaurant_id) return res.status(400).json({ error: 'Cart is empty' });

    const itemsR = await db.execute({
      sql: `SELECT ci.*, d.name, d.price, d.prep_minutes, r.name as restaurant_name, r.is_open
            FROM cart_items ci
            JOIN dishes d ON ci.dish_id=d.id
            JOIN restaurants r ON d.restaurant_id=r.id
            WHERE ci.cart_id=?`,
      args: [cart.id]
    });
    const items = rowsToObjs(itemsR);
    if (items.length === 0) return res.status(400).json({ error: 'Cart is empty' });

    const isOpen = items[0].is_open === 1 || items[0].is_open === true;
    if (!isOpen) return res.status(400).json({ error: 'Restaurant is currently closed' });

    const total = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
    const budgetWarning = checkBudgetWarning(total);

    const confirmId = uuidv4();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    const cartSnapshot = JSON.stringify({
      items: items.map(i => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, subtotal: parseFloat((i.unit_price*i.quantity).toFixed(2)) })),
      restaurant_id: cart.restaurant_id,
      restaurant_name: items[0].restaurant_name
    });

    await db.execute({
      sql: 'INSERT INTO confirmation_tokens (id, user_id, cart_snapshot, total_amount, expires_at) VALUES (?,?,?,?,?)',
      args: [confirmId, req.user.id, cartSnapshot, total, expiresAt]
    });

    res.json({
      confirmation_id: confirmId,
      expires_at: expiresAt,
      restaurant: { id: cart.restaurant_id, name: items[0].restaurant_name },
      items: items.map(i => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, subtotal: parseFloat((i.unit_price*i.quantity).toFixed(2)) })),
      total_amount: parseFloat(total.toFixed(2)),
      budget_warning: budgetWarning || undefined,
      message: budgetWarning ? `⚠️ ${budgetWarning} Use confirmation_id to place order.` : 'Preview ready. Use confirmation_id to place order.'
    });
  } catch (err) {
    console.error('Preview error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/place
router.post('/place', authenticateToken, async (req, res) => {
  try {
    const { confirmation_id, delivery_address } = req.body;
    if (!confirmation_id) {
      return res.status(400).json({ error: 'confirmation_id is required. Call /api/orders/preview first.' });
    }

    const db = getDb();
    const tokenR = await db.execute({ sql: 'SELECT * FROM confirmation_tokens WHERE id=? AND user_id=?', args: [confirmation_id, req.user.id] });
    if (tokenR.rows.length === 0) return res.status(400).json({ error: 'Invalid confirmation_id. Call preview first.' });

    const token = rowToObj(tokenR.rows[0], tokenR.columns);
    if (token.used === 1 || token.used === true) return res.status(400).json({ error: 'confirmation_id already used.' });
    if (new Date(token.expires_at) < new Date()) return res.status(400).json({ error: 'Confirmation expired. Call preview again.' });

    const snapshot = JSON.parse(token.cart_snapshot);

    const rR = await db.execute({ sql: 'SELECT * FROM restaurants WHERE id=?', args: [snapshot.restaurant_id] });
    if (rR.rows.length === 0) return res.status(400).json({ error: 'Restaurant not found' });
    const restaurant = rowToObj(rR.rows[0], rR.columns);
    if (!restaurant.is_open) return res.status(400).json({ error: 'Restaurant is now closed.' });

    const orderId = uuidv4();
    const address = delivery_address || req.user.address || 'Default address';

    await db.execute({
      sql: 'INSERT INTO orders (id, user_id, restaurant_id, status, items, total_amount, delivery_address, estimated_delivery_minutes) VALUES (?,?,?,?,?,?,?,?)',
      args: [orderId, req.user.id, snapshot.restaurant_id, 'PLACED', JSON.stringify(snapshot.items), token.total_amount, address, 35]
    });
    await db.execute({ sql: 'INSERT INTO order_history (id, order_id, status) VALUES (?,?,?)', args: [uuidv4(), orderId, 'PLACED'] });
    await db.execute({ sql: 'UPDATE confirmation_tokens SET used=1 WHERE id=?', args: [confirmation_id] });

    // Clear cart
    const cartR = await db.execute({ sql: 'SELECT id FROM carts WHERE user_id=?', args: [req.user.id] });
    if (cartR.rows.length > 0) {
      const cartId = cartR.rows[0][0];
      await db.execute({ sql: 'DELETE FROM cart_items WHERE cart_id=?', args: [cartId] });
      await db.execute({ sql: 'UPDATE carts SET restaurant_id=NULL WHERE id=?', args: [cartId] });
    }

    scheduleOrderProgression(orderId);

    res.status(201).json({
      order_id: orderId, status: 'PLACED',
      restaurant_name: restaurant.name,
      items: snapshot.items, total_amount: token.total_amount,
      delivery_address: address, estimated_delivery_minutes: 35,
      message: `Order placed! Order ID: ${orderId}`
    });
  } catch (err) {
    console.error('Place order error:', err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/orders
router.get('/', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const result = await db.execute({
      sql: `SELECT o.*, r.name as restaurant_name FROM orders o JOIN restaurants r ON o.restaurant_id=r.id WHERE o.user_id=? ORDER BY o.placed_at DESC LIMIT 20`,
      args: [req.user.id]
    });
    const orders = rowsToObjs(result);
    res.json(orders.map(o => ({ id: o.id, restaurant_name: o.restaurant_name, status: o.status, total_amount: o.total_amount, items: JSON.parse(o.items), placed_at: o.placed_at })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/orders/:id
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const result = await db.execute({
      sql: `SELECT o.*, r.name as restaurant_name FROM orders o JOIN restaurants r ON o.restaurant_id=r.id WHERE o.id=? AND o.user_id=?`,
      args: [req.params.id, req.user.id]
    });
    if (result.rows.length === 0) return res.status(404).json({ error: 'Order not found' });
    const order = rowToObj(result.rows[0], result.columns);

    const histResult = await db.execute({ sql: 'SELECT status, changed_at FROM order_history WHERE order_id=? ORDER BY changed_at', args: [order.id] });
    const history = rowsToObjs(histResult);

    const statusIndex = ORDER_LIFECYCLE.indexOf(order.status);
    const nextStatus = statusIndex < ORDER_LIFECYCLE.length - 1 ? ORDER_LIFECYCLE[statusIndex + 1] : null;

    res.json({
      id: order.id, restaurant_name: order.restaurant_name, status: order.status,
      next_status: nextStatus,
      progress_percent: Math.round((statusIndex / (ORDER_LIFECYCLE.length - 1)) * 100),
      total_amount: order.total_amount, items: JSON.parse(order.items),
      delivery_address: order.delivery_address,
      estimated_delivery_minutes: order.estimated_delivery_minutes,
      placed_at: order.placed_at, updated_at: order.updated_at, history
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/:id/cancel
router.post('/:id/cancel', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const result = await db.execute({ sql: 'SELECT * FROM orders WHERE id=? AND user_id=?', args: [req.params.id, req.user.id] });
    if (result.rows.length === 0) return res.status(404).json({ error: 'Order not found' });
    const order = rowToObj(result.rows[0], result.columns);

    if (!['PLACED','ACCEPTED'].includes(order.status)) {
      return res.status(400).json({ error: `Cannot cancel order in ${order.status} status.` });
    }

    await db.execute({ sql: 'UPDATE orders SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?', args: ['CANCELLED', order.id] });
    await db.execute({ sql: 'INSERT INTO order_history (id, order_id, status) VALUES (?,?,?)', args: [uuidv4(), order.id, 'CANCELLED'] });

    res.json({ message: 'Order cancelled', order_id: order.id, status: 'CANCELLED' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/orders/:id/stream — SSE live order tracking (G3)
router.get('/:id/stream', authenticateToken, async (req, res) => {
  const orderId = req.params.id;
  const db = getDb();

  // Verify order belongs to user
  const r = await db.execute({ sql: 'SELECT status FROM orders WHERE id=? AND user_id=?', args: [orderId, req.user.id] });
  if (r.rows.length === 0) return res.status(404).json({ error: 'Order not found' });

  // SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();

  // Send current status immediately
  const currentStatus = r.rows[0][0];
  res.write(`data: ${JSON.stringify({ order_id: orderId, status: currentStatus, updated_at: new Date().toISOString() })}\n\n`);

  // Register subscriber
  if (!sseSubscribers.has(orderId)) sseSubscribers.set(orderId, new Set());
  sseSubscribers.get(orderId).add(res);

  // Keep-alive ping every 20s
  const ping = setInterval(() => {
    try { res.write(': ping\n\n'); } catch (_) { clearInterval(ping); }
  }, 20000);

  // Cleanup on disconnect
  req.on('close', () => {
    clearInterval(ping);
    const subs = sseSubscribers.get(orderId);
    if (subs) { subs.delete(res); if (subs.size === 0) sseSubscribers.delete(orderId); }
  });
});

module.exports = router;
