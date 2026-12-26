'use strict';
const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db/schema');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

// Ensure group_sessions table exists
async function ensureTable() {
  const db = getDb();
  await db.execute(`CREATE TABLE IF NOT EXISTS group_sessions (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    owner_name TEXT NOT NULL,
    name TEXT NOT NULL,
    members TEXT NOT NULL DEFAULT '[]',
    cart_items TEXT NOT NULL DEFAULT '[]',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    expires_at DATETIME NOT NULL
  )`);
}
ensureTable().catch(e => console.warn('group table init:', e.message));

// POST /api/group/create
router.post('/create', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const id = uuidv4();
    const { name = 'Group Order' } = req.body;
    const owner = req.user;
    const now = new Date();
    const expires = new Date(now.getTime() + 2 * 60 * 60 * 1000); // 2 hours
    const members = JSON.stringify([{ user_id: owner.id, name: owner.name, joined_at: now.toISOString() }]);
    await db.execute({
      sql: `INSERT INTO group_sessions (id, owner_id, owner_name, name, members, cart_items, expires_at)
            VALUES (?, ?, ?, ?, ?, '[]', ?)`,
      args: [id, owner.id, owner.name, name, members, expires.toISOString()]
    });
    res.json({ session_id: id, link: `/join/${id}`, name, owner: owner.name, expires_at: expires.toISOString() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/group/:sessionId/join
router.post('/:sessionId/join', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const { sessionId } = req.params;
    const r = await db.execute({ sql: 'SELECT * FROM group_sessions WHERE id=?', args: [sessionId] });
    if (!r.rows.length) return res.status(404).json({ error: 'Group session not found' });
    const sess = formatSession(r.rows[0], r.columns);
    if (new Date(sess.expires_at) < new Date()) return res.status(410).json({ error: 'Group session expired' });

    const members = sess.members;
    const alreadyIn = members.some(m => m.user_id === req.user.id);
    if (!alreadyIn) {
      members.push({ user_id: req.user.id, name: req.user.name, joined_at: new Date().toISOString() });
      await db.execute({ sql: 'UPDATE group_sessions SET members=? WHERE id=?', args: [JSON.stringify(members), sessionId] });
    }
    const r2 = await db.execute({ sql: 'SELECT * FROM group_sessions WHERE id=?', args: [sessionId] });
    res.json(formatSession(r2.rows[0], r2.columns));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/group/:sessionId/add  — add dish to group cart
router.post('/:sessionId/add', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const { sessionId } = req.params;
    const { dish_id, quantity = 1 } = req.body;
    if (!dish_id) return res.status(400).json({ error: 'dish_id required' });

    const r = await db.execute({ sql: 'SELECT * FROM group_sessions WHERE id=?', args: [sessionId] });
    if (!r.rows.length) return res.status(404).json({ error: 'Session not found' });
    const sess = formatSession(r.rows[0], r.columns);

    const isMember = sess.members.some(m => m.user_id === req.user.id);
    if (!isMember) return res.status(403).json({ error: 'Join the group first' });

    // Look up dish details
    let dName = dish_id, dPrice = 0;
    try {
      const dr = await db.execute({ sql: 'SELECT name, price FROM dishes WHERE id=?', args: [dish_id] });
      if (dr.rows.length) { dName = dr.rows[0][0]; dPrice = dr.rows[0][1]; }
    } catch {}

    const items = sess.cart_items;
    items.push({
      id: uuidv4(), dish_id,
      dish_name: dName, unit_price: dPrice, quantity,
      added_by: req.user.name, added_by_id: req.user.id,
      added_at: new Date().toISOString()
    });
    await db.execute({ sql: 'UPDATE group_sessions SET cart_items=? WHERE id=?', args: [JSON.stringify(items), sessionId] });

    const r2 = await db.execute({ sql: 'SELECT * FROM group_sessions WHERE id=?', args: [sessionId] });
    res.json(formatSession(r2.rows[0], r2.columns));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/group/:sessionId
router.get('/:sessionId', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const r = await db.execute({ sql: 'SELECT * FROM group_sessions WHERE id=?', args: [req.params.sessionId] });
    if (!r.rows.length) return res.status(404).json({ error: 'Session not found' });
    res.json(formatSession(r.rows[0], r.columns));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /api/group/:sessionId/checkout  — owner merges into real cart
router.post('/:sessionId/checkout', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const r = await db.execute({ sql: 'SELECT * FROM group_sessions WHERE id=?', args: [req.params.sessionId] });
    if (!r.rows.length) return res.status(404).json({ error: 'Session not found' });
    const sess = formatSession(r.rows[0], r.columns);

    if (sess.owner_id !== req.user.id) return res.status(403).json({ error: 'Only the owner can checkout' });
    if (!sess.cart_items.length) return res.status(400).json({ error: 'Group cart is empty' });

    // Every shared item goes through the normal cart API, so diet, allergy, budget,
    // closed-restaurant and one-restaurant rules apply to the owner's order too.
    await db.execute({ sql: 'DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE user_id=?)', args: [req.user.id] });
    const wanted = {};
    for (const i of sess.cart_items) wanted[i.dish_id] = (wanted[i.dish_id] || 0) + Math.min(20, Math.max(1, parseInt(i.quantity, 10) || 1));
    let added = 0; const rejected = [];
    for (const [dish_id, quantity] of Object.entries(wanted)) {
      const out = await fetch(`http://localhost:${process.env.PORT || 3001}/api/cart/items`, { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: req.headers.authorization }, body: JSON.stringify({ dish_id, quantity }) });
      if (out.ok) added++; else rejected.push({ dish_id, reason: (await out.json()).error });
    }
    res.json({ success: added > 0, items_merged: added, rejected,
      message: `${added} items added to cart${rejected.length ? `, ${rejected.length} blocked: ${rejected.map(r => r.reason).join(' ')}` : '!'}` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

function formatSession(row, columns) {
  if (!row) return null;
  // libsql returns rows as arrays; columns is an array of column names
  const colList = Array.from(columns || []);
  const get = (col) => {
    const idx = colList.indexOf(col);
    return idx >= 0 ? row[idx] : undefined;
  };
  const members = JSON.parse(get('members') || '[]');
  const items = JSON.parse(get('cart_items') || '[]');
  const total = items.reduce((s, i) => s + (i.unit_price || 0) * (i.quantity || 1), 0);
  return {
    id: get('id'),
    owner_id: get('owner_id'),
    owner_name: get('owner_name'),
    name: get('name'),
    members,
    cart_items: items,
    total_amount: Math.round(total),
    created_at: get('created_at'),
    expires_at: get('expires_at'),
  };
}

module.exports = router;
