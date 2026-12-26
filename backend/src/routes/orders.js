const express = require('express');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db/schema');
const { authenticateToken, rowToObj } = require('../middleware/auth');
const {
  checkBudgetWarning, isHighValue, checkDietConstraint,
  checkAllergenConstraint, effectiveDiet
} = require('../middleware/guardrails');

const CONFIRM_TTL_MIN = parseFloat(process.env.CONFIRM_TTL_MIN || '10');

function cartHashOf(items, restrictions) {
  const canonical = JSON.stringify({
    i: items.map(x => [x.dish_id, x.quantity, x.unit_price]).sort((a, b) => a[0].localeCompare(b[0])),
    r: restrictions || []
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function parseRestrictions(raw) {
  if (Array.isArray(raw)) return raw;
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

function userAddressText(raw) {
  try { const a = typeof raw === 'string' ? JSON.parse(raw) : raw; return a?.text || null; } catch { return typeof raw === 'string' ? raw : null; }
}
function userCoords(raw) {
  try { const a = typeof raw === 'string' ? JSON.parse(raw) : raw; return (a?.lat && a?.lng) ? { lat: a.lat, lng: a.lng } : null; } catch { return null; }
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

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

// Status is derived from placed_at, so a server restart never leaves an order stuck.
const STAGE_AFTER_SEC = [0, 15, 45, 90, 150];
async function advanceOrders() {
  const db = getDb();
  const open = await db.execute("SELECT id, status, placed_at FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED')");
  for (const row of open.rows) {
    const id = row[0], status = row[1], placedAt = row[2];
    const age = (Date.now() - Date.parse(placedAt.replace(' ', 'T') + 'Z')) / 1000;
    for (let i = ORDER_LIFECYCLE.indexOf(status) + 1; i < ORDER_LIFECYCLE.length && age >= STAGE_AFTER_SEC[i]; i++) {
      const next = ORDER_LIFECYCLE[i];
      const r = await db.execute({ sql: "UPDATE orders SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND status=?", args: [next, id, ORDER_LIFECYCLE[i - 1]] });
      if (r.rowsAffected !== 1) break;
      await db.execute({ sql: 'INSERT INTO order_history (id, order_id, status) VALUES (?,?,?)', args: [uuidv4(), id, next] });
      notifyOrderUpdate(id, next, { updated_at: new Date().toISOString() });
    }
  }
}
setInterval(() => advanceOrders().catch(e => console.error('Order simulator:', e.message)), 3000).unref();

// POST /api/orders/preview
router.post('/preview', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const cartR = await db.execute({ sql: 'SELECT * FROM carts WHERE user_id=?', args: [req.user.id] });
    if (cartR.rows.length === 0) return res.status(400).json({ error: 'Cart is empty' });
    const cart = rowToObj(cartR.rows[0], cartR.columns);
    if (!cart.restaurant_id) return res.status(400).json({ error: 'Cart is empty' });

    const itemsR = await db.execute({
      sql: `SELECT ci.*, d.name, d.price, d.prep_minutes, d.veg_type, d.jain_friendly, d.allergens,
                   r.id AS rst_id, r.name as restaurant_name, r.is_open, r.lat, r.lng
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

    const restrictions = parseRestrictions(cart.restrictions);
    const rsBudget = Math.min(0, ...restrictions.filter(r => r.type === 'budget').map(r => Number(r.value) || 0)) || null;
    const rsAllergens = restrictions.filter(r => r.type === 'allergen').map(r => r.value);
    const rsDiets = restrictions.filter(r => r.type === 'diet').map(r => r.value);

    // Guardrails re-run at preview: diet/allergen must still hold for every item.
    const diet = effectiveDiet(req.user.diet, rsDiets);
    for (const i of items) {
      const dErr = checkDietConstraint(diet, i.veg_type, i.jain_friendly);
      if (dErr) return res.status(400).json({ error: dErr, guardrail: 'diet' });
      const dishAllergens = JSON.parse(i.allergens || '[]');
      const aErr = checkAllergenConstraint(req.user.allergens, dishAllergens, rsAllergens);
      if (aErr) return res.status(400).json({ error: aErr, guardrail: 'allergen' });
    }

    const total = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
    const high = isHighValue(total);
    const budgetWarning = checkBudgetWarning(total);

    // Real ETA: max prep across cart + travel from user coords at 20 km/h.
    const maxPrep = Math.max(...items.map(i => i.prep_minutes));
    const coords = userCoords(req.user.address);
    const travel = coords
      ? Math.max(5, Math.round(haversineKm(coords.lat, coords.lng, items[0].lat, items[0].lng) * 3))
      : 25; // nominal city travel when no coords
    const eta = maxPrep + travel;
    const maxEta = restrictions.find(r => r.type === 'eta')?.value;
    if (maxEta && eta > maxEta) return res.status(400).json({ error: `Delivery takes about ${eta} min, above your ${maxEta} min limit.`, guardrail: 'eta' });

    const confirmId = uuidv4();
    const expiresAt = new Date(Date.now() + CONFIRM_TTL_MIN * 60 * 1000).toISOString();

    const snapshotItems = items.map(i => ({
      dish_id: i.dish_id, name: i.name, quantity: i.quantity,
      unit_price: i.unit_price, subtotal: parseFloat((i.unit_price * i.quantity).toFixed(2))
    }));
    const cartSnapshot = JSON.stringify({
      items: snapshotItems,
      restaurant_id: cart.restaurant_id,
      restaurant_name: items[0].restaurant_name,
      total_amount: parseFloat(total.toFixed(2)),
      eta_minutes: eta,
      restrictions
    });
    const cHash = cartHashOf(items, restrictions);

    await db.execute({
      sql: 'INSERT INTO confirmation_tokens (id, user_id, cart_snapshot, cart_hash, total_amount, high_value, expires_at) VALUES (?,?,?,?,?,?,?)',
      args: [confirmId, req.user.id, cartSnapshot, cHash, total, high ? 1 : 0, expiresAt]
    });

    res.json({
      confirmation_id: confirmId,
      expires_at: expiresAt,
      restaurant: { id: cart.restaurant_id, name: items[0].restaurant_name },
      items: snapshotItems,
      total_amount: parseFloat(total.toFixed(2)),
      eta_minutes: eta,
      high_value: high,
      requires_high_value_confirm: high,
      budget_warning: budgetWarning || undefined,
      over_profile_budget: total > (Number(req.user.budget) || Infinity),
      message: budgetWarning
        ? `⚠️ ${budgetWarning} Reply yes to confirm this high-value order.`
        : 'Preview ready. Reply yes to place the order.'
    });
  } catch (err) {
    console.error('Preview error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/orders/place  { confirmation_id, delivery_address?, confirm_high_value? }
router.post('/place', authenticateToken, async (req, res) => {
  try {
    const { confirmation_id, delivery_address, confirm_high_value } = req.body;
    if (!confirmation_id) {
      return res.status(400).json({ error: 'confirmation_id is required. Call /api/orders/preview first.' });
    }

    const db = getDb();
    const tokenR = await db.execute({ sql: 'SELECT * FROM confirmation_tokens WHERE id=?', args: [confirmation_id] });
    if (tokenR.rows.length === 0) return res.status(400).json({ error: 'Invalid confirmation_id. Call preview first.' });
    const token = rowToObj(tokenR.rows[0], tokenR.columns);

    if (token.user_id !== req.user.id) {
      return res.status(400).json({ error: 'confirmation_id does not belong to this user.' });
    }
    if (token.used === 1 || token.used === true) {
      return res.status(400).json({ error: 'confirmation_id already used.' });
    }
    if (new Date(token.expires_at) < new Date()) {
      return res.status(400).json({ error: 'Confirmation expired. Call preview again.' });
    }

    const snapshot = JSON.parse(token.cart_snapshot);

    // Cart-change detection: hash must still match the live cart.
    const cartR = await db.execute({ sql: 'SELECT * FROM carts WHERE user_id=?', args: [req.user.id] });
    if (cartR.rows.length === 0) return res.status(400).json({ error: 'Cart changed since preview. Preview again.' });
    const cart = rowToObj(cartR.rows[0], cartR.columns);
    const liveItems = await getCartItemsForHash(db, cart.id);
    const liveHash = cartHashOf(liveItems, parseRestrictions(cart.restrictions));
    if (liveHash !== token.cart_hash) {
      return res.status(400).json({ error: 'Cart changed since preview. Preview again.', guardrail: 'cart_changed' });
    }
    if (liveItems.length === 0) return res.status(400).json({ error: 'Cart is empty. Preview again.' });

    // High-value gate: totals above ₹2000 need the explicit confirm flag.
    if (isHighValue(token.total_amount) && confirm_high_value !== true) {
      return res.status(400).json({ error: 'High-value order: explicit confirmation required. Ask the user again, then retry with confirm_high_value=true.', guardrail: 'high_value' });
    }

    // Closed restaurant can never take orders.
    const rR = await db.execute({ sql: 'SELECT * FROM restaurants WHERE id=?', args: [snapshot.restaurant_id] });
    if (rR.rows.length === 0) return res.status(400).json({ error: 'Restaurant not found' });
    const restaurant = rowToObj(rR.rows[0], rR.columns);
    if (!restaurant.is_open) return res.status(400).json({ error: 'Restaurant is now closed.' });

    // Guardrails re-run at place for every snapshot item.
    const restrictions = parseRestrictions(cart.restrictions);
    const rsAllergens = restrictions.filter(r => r.type === 'allergen').map(r => r.value);
    const rsDiets = restrictions.filter(r => r.type === 'diet').map(r => r.value);
    const diet = effectiveDiet(req.user.diet, rsDiets);
    for (const it of liveItems) {
      const dErr = checkDietConstraint(diet, it.veg_type, it.jain_friendly);
      if (dErr) return res.status(400).json({ error: dErr, guardrail: 'diet' });
      const aErr = checkAllergenConstraint(req.user.allergens, JSON.parse(it.allergens || '[]'), rsAllergens);
      if (aErr) return res.status(400).json({ error: aErr, guardrail: 'allergen' });
    }

    const claim = await db.execute({ sql: 'UPDATE confirmation_tokens SET used=1 WHERE id=? AND used=0', args: [confirmation_id] });
    if (claim.rowsAffected !== 1) return res.status(400).json({ error: 'confirmation_id already used.' });

    const orderId = uuidv4();
    const address = delivery_address || userAddressText(req.user.address) || 'Default address';

    await db.execute({
      sql: 'INSERT INTO orders (id, user_id, restaurant_id, status, items, total_amount, delivery_address, estimated_delivery_minutes) VALUES (?,?,?,?,?,?,?,?)',
      args: [orderId, req.user.id, snapshot.restaurant_id, 'PLACED', JSON.stringify(snapshot.items), token.total_amount, address, snapshot.eta_minutes || 35]
    });
    await db.execute({ sql: 'INSERT INTO order_history (id, order_id, status) VALUES (?,?,?)', args: [uuidv4(), orderId, 'PLACED'] });
    await db.execute({ sql: 'UPDATE confirmation_tokens SET used=1 WHERE id=?', args: [confirmation_id] });

    // Clear cart + stated restrictions.
    await db.execute({ sql: 'DELETE FROM cart_items WHERE cart_id=?', args: [cart.id] });
    await db.execute({ sql: "UPDATE carts SET restaurant_id=NULL, restrictions='[]' WHERE id=?", args: [cart.id] });

    res.status(201).json({
      order_id: orderId, status: 'PLACED',
      restaurant_name: restaurant.name,
      items: snapshot.items, total_amount: token.total_amount,
      delivery_address: address,
      estimated_delivery_minutes: snapshot.eta_minutes || 35,
      message: `Order placed! Order ID: ${orderId}`
    });
  } catch (err) {
    console.error('Place order error:', err);
    res.status(500).json({ error: err.message });
  }
});

async function getCartItemsForHash(db, cartId) {
  const r = await db.execute({
    sql: `SELECT ci.dish_id, ci.quantity, ci.unit_price, d.veg_type, d.jain_friendly, d.allergens
          FROM cart_items ci JOIN dishes d ON ci.dish_id=d.id WHERE ci.cart_id=?`,
    args: [cartId]
  });
  return rowsToObjs(r);
}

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
