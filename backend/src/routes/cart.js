const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db/schema');
const { authenticateToken, rowToObj } = require('../middleware/auth');
const {
  effectiveDiet, checkDietConstraint, checkAllergenConstraint,
  checkBudgetCap, normalizeAllergenList
} = require('../middleware/guardrails');

const { dishEta } = require('../middleware/eta');
const router = express.Router();

function rowsToObjs(result) {
  return result.rows.map(row => rowToObj(row, result.columns));
}

function parseRestrictions(raw) {
  if (Array.isArray(raw)) return raw;
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; }
  catch { return []; }
}

/** Merge stated restrictions with stored ones — only ever stricter. */
function mergeRestrictions(stored, incoming = []) {
  const allergens = new Set(normalizeAllergenList([
    ...stored.filter(r => r?.type === 'allergen').map(r => r.value),
    ...incoming.filter(r => r?.type === 'allergen').map(r => r.value)
  ]));
  const diets = [...stored.filter(r => r?.type === 'diet').map(r => r.value),
                 ...incoming.filter(r => r?.type === 'diet').map(r => r.value)];
  const budgets = [...stored.filter(r => r?.type === 'budget').map(r => Number(r.value)),
                    ...incoming.filter(r => r?.type === 'budget').map(r => Number(r.value))]
                    .filter(n => Number.isFinite(n) && n > 0);
  const out = [];
  if (allergens.size) for (const a of allergens) out.push({ type: 'allergen', value: a });
  if (diets.length)   out.push({ type: 'diet',    value: effectiveDiet('nonveg', diets) });
  if (budgets.length) out.push({ type: 'budget',  value: Math.min(...budgets) });
  const etas = [...stored, ...incoming].filter(r => r?.type === 'eta').map(r => Number(r.value)).filter(n => n > 0);
  if (etas.length) out.push({ type: 'eta', value: Math.min(...etas) });
  return out;
}

function splitRestrictions(list) {
  const allergens = list.filter(r => r.type === 'allergen').map(r => r.value);
  const diets     = list.filter(r => r.type === 'diet').map(r => r.value);
  const budgets   = list.filter(r => r.type === 'budget').map(r => Number(r.value));
  return {
    allergens,
    diet: diets.length ? diets[diets.length - 1] : null,
    budget: budgets.length ? Math.min(...budgets) : null
  };
}

async function getOrCreateCart(db, userId) {
  const r = await db.execute({ sql: 'SELECT * FROM carts WHERE user_id=?', args: [userId] });
  if (r.rows.length > 0) return rowToObj(r.rows[0], r.columns);
  const id = uuidv4();
  await db.execute({ sql: "INSERT INTO carts (id, user_id, restrictions) VALUES (?,?,'[]')", args: [id, userId] });
  const r2 = await db.execute({ sql: 'SELECT * FROM carts WHERE id=?', args: [id] });
  return rowToObj(r2.rows[0], r2.columns);
}

async function currentCartTotal(db, cartId) {
  const r = await db.execute({ sql: 'SELECT COALESCE(SUM(unit_price*quantity),0) as t FROM cart_items WHERE cart_id=?', args: [cartId] });
  return Number(r.rows[0][0]) || 0;
}

async function getCartItems(db, cartId) {
  const result = await db.execute({
    sql: `SELECT ci.id, ci.dish_id, ci.quantity, ci.unit_price,
                 d.name, d.veg_type, d.jain_friendly, d.allergens, d.prep_minutes,
                 r.name as restaurant_name, r.id as restaurant_id, r.is_open
          FROM cart_items ci
          JOIN dishes d ON ci.dish_id=d.id
          JOIN restaurants r ON d.restaurant_id=r.id
          WHERE ci.cart_id=?`,
    args: [cartId]
  });
  return rowsToObjs(result);
}

function cartPayload(cart, items) {
  const total = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
  return {
    cart_id: cart.id,
    restaurant_id: cart.restaurant_id,
    restaurant_name: items.length ? items[0].restaurant_name : null,
    restrictions: parseRestrictions(cart.restrictions),
    items: items.map(i => ({
      cart_item_id: i.id, dish_id: i.dish_id, name: i.name,
      quantity: i.quantity, unit_price: i.unit_price,
      subtotal: parseFloat((i.unit_price * i.quantity).toFixed(2)),
      veg_type: i.veg_type, allergens: JSON.parse(i.allergens || '[]')
    })),
    total_amount: parseFloat(total.toFixed(2)),
    item_count: items.reduce((s, i) => s + i.quantity, 0)
  };
}

// GET /api/cart
router.get('/', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const cart = await getOrCreateCart(db, req.user.id);
    const items = await getCartItems(db, cart.id);
    res.json(cartPayload(cart, items));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/cart/items  { dish_id, quantity, restrictions? }
// restrictions (optional, from chat): [{type:'allergen'|'diet'|'budget', value}]
router.post('/items', authenticateToken, async (req, res) => {
  try {
    const { dish_id, quantity = 1, restrictions } = req.body;
    if (!dish_id) return res.status(400).json({ error: 'dish_id required' });
    const qty = parseInt(quantity, 10);
    if (!Number.isInteger(qty) || qty < 0) return res.status(400).json({ error: 'quantity must be a non-negative integer' });

    const db = getDb();
    const dResult = await db.execute({
      sql: `SELECT d.*, r.lat, r.lng, r.is_open, r.name as restaurant_name, r.id as restaurant_id
            FROM dishes d JOIN restaurants r ON d.restaurant_id=r.id WHERE d.id=?`,
      args: [dish_id]
    });
    if (dResult.rows.length === 0) return res.status(404).json({ error: 'Dish not found' });
    const dish = rowToObj(dResult.rows[0], dResult.columns);

    if (qty === 0) {
      // Removing is always allowed, even if the dish is now blocked or the restaurant closed.
      const cart = await getOrCreateCart(db, req.user.id);
      // quantity 0 = remove semantics via MCP add_to_cart
      const existing0 = await db.execute({ sql: 'SELECT id FROM cart_items WHERE cart_id=? AND dish_id=?', args: [cart.id, dish_id] });
      if (existing0.rows.length > 0) {
        await db.execute({ sql: 'DELETE FROM cart_items WHERE cart_id=? AND dish_id=?', args: [cart.id, dish_id] });
      }
      const remaining = await db.execute({ sql: 'SELECT COUNT(*) FROM cart_items WHERE cart_id=?', args: [cart.id] });
      if (Number(remaining.rows[0][0]) === 0) {
        await db.execute({ sql: 'UPDATE carts SET restaurant_id=NULL WHERE id=?', args: [cart.id] });
      }
      const items0 = await getCartItems(db, cart.id);
      return res.json({ message: `${dish.name} removed from cart`, ...cartPayload(cart, items0) });
    }

    if (!dish.is_open) return res.status(400).json({ error: 'Restaurant is currently closed', guardrail: 'closed_restaurant' });

    const cart = await getOrCreateCart(db, req.user.id);

    // merge chat-stated restrictions (persisted; can only tighten)
    if (Array.isArray(restrictions) && restrictions.length) {
      const merged = mergeRestrictions(parseRestrictions(cart.restrictions), restrictions);
      await db.execute({ sql: 'UPDATE carts SET restrictions=? WHERE id=?', args: [JSON.stringify(merged), cart.id] });
      cart.restrictions = JSON.stringify(merged);
    }
    const active = parseRestrictions(cart.restrictions);
    const rs = splitRestrictions(active);

    // ── GUARDRAILS (code-level) ────────────────────────────────────────────────
    const diet = effectiveDiet(req.user.diet, rs.diet ? [rs.diet] : []);
    const dietErr = checkDietConstraint(diet, dish.veg_type, dish.jain_friendly);
    if (dietErr) return res.status(400).json({ error: dietErr, guardrail: 'diet' });

    const dishAllergens = parseDishAllergens(dish.allergens);
    const allergenErr = checkAllergenConstraint(req.user.allergens, dishAllergens, rs.allergens);
    if (allergenErr) return res.status(400).json({ error: allergenErr, guardrail: 'allergen' });


    const maxEta = active.find(x => x.type === 'eta')?.value;
    const eta = dishEta(req.user.address, dish, dish.prep_minutes);
    if (maxEta && eta > maxEta) return res.status(400).json({ error: `${dish.name} takes about ${eta} min, above your ${maxEta} min limit.`, guardrail: 'eta' });

    // single restaurant per cart
    if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
      return res.status(400).json({
        error: 'Cart has items from a different restaurant. Clear cart first.',
        current_restaurant_id: cart.restaurant_id,
        guardrail: 'single_restaurant'
      });
    }

    // budget cap (stated budget restriction is a hard limit)
    const existing = await db.execute({ sql: 'SELECT * FROM cart_items WHERE cart_id=? AND dish_id=?', args: [cart.id, dish_id] });
    let currentQty = 0;
    if (existing.rows.length > 0) {
      currentQty = rowToObj(existing.rows[0], existing.columns).quantity;
    }
    const projectedTotal = (await currentCartTotal(db, cart.id)) + dish.price * (qty - currentQty);
    const capErr = checkBudgetCap(projectedTotal, rs.budget);
    if (capErr) return res.status(400).json({ error: capErr, guardrail: 'budget' });

    if (!cart.restaurant_id) {
      await db.execute({ sql: 'UPDATE carts SET restaurant_id=? WHERE id=?', args: [dish.restaurant_id, cart.id] });
      cart.restaurant_id = dish.restaurant_id;
    }

    if (existing.rows.length > 0) {
      await db.execute({ sql: 'UPDATE cart_items SET quantity=? WHERE cart_id=? AND dish_id=?', args: [qty, cart.id, dish_id] });
    } else {
      await db.execute({
        sql: 'INSERT INTO cart_items (id, cart_id, dish_id, quantity, unit_price) VALUES (?,?,?,?,?)',
        args: [uuidv4(), cart.id, dish_id, qty, dish.price]
      });
    }

    const items = await getCartItems(db, cart.id);
    const total = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
    res.status(201).json({
      message: `${dish.name} set to ×${qty} in cart`,
      cart_id: cart.id,
      items: items.map(i => ({ cart_item_id: i.id, dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, subtotal: parseFloat((i.unit_price * i.quantity).toFixed(2)) })),
      total_amount: parseFloat(total.toFixed(2)),
      restrictions: active
    });
  } catch (err) {
    console.error('cart add error', err);
    res.status(500).json({ error: err.message });
  }
});

function parseDishAllergens(raw) {
  try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; }
  catch { return String(raw || '').split(/[;,]/).map(s => s.trim()).filter(Boolean); }
}

// PUT /api/cart/items/:itemId  { quantity } — quantity 0 removes
router.put('/items/:itemId', authenticateToken, async (req, res) => {
  try {
    const { quantity } = req.body;
    const q = parseInt(quantity, 10);
    if (!Number.isInteger(q) || q < 0) return res.status(400).json({ error: 'Valid non-negative quantity required' });

    const db = getDb();
    const cart = await getOrCreateCart(db, req.user.id);

    if (q === 0) {
      await db.execute({ sql: 'DELETE FROM cart_items WHERE id=? AND cart_id=?', args: [req.params.itemId, cart.id] });
    } else {
      await db.execute({ sql: 'UPDATE cart_items SET quantity=? WHERE id=? AND cart_id=?', args: [q, req.params.itemId, cart.id] });
    }
    const remaining = await db.execute({ sql: 'SELECT COUNT(*) FROM cart_items WHERE cart_id=?', args: [cart.id] });
    if (Number(remaining.rows[0][0]) === 0) {
      await db.execute({ sql: 'UPDATE carts SET restaurant_id=NULL WHERE id=?', args: [cart.id] });
    }
    const items = await getCartItems(db, cart.id);
    res.json({ message: 'Cart updated', ...cartPayload(cart, items) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/cart — clears items AND stated restrictions
router.delete('/', authenticateToken, async (req, res) => {
  const db = getDb();
  const cart = await getOrCreateCart(db, req.user.id);
  await db.execute({ sql: 'DELETE FROM cart_items WHERE cart_id=?', args: [cart.id] });
  await db.execute({ sql: "UPDATE carts SET restaurant_id=NULL, restrictions='[]' WHERE id=?", args: [cart.id] });
  res.json({ message: 'Cart cleared' });
});

// DELETE /api/cart/items/:itemId
router.delete('/items/:itemId', authenticateToken, async (req, res) => {
  const db = getDb();
  const cart = await getOrCreateCart(db, req.user.id);
  await db.execute({ sql: 'DELETE FROM cart_items WHERE id=? AND cart_id=?', args: [req.params.itemId, cart.id] });
  const remaining = await db.execute({ sql: 'SELECT COUNT(*) FROM cart_items WHERE cart_id=?', args: [cart.id] });
  if (Number(remaining.rows[0][0]) === 0) {
    await db.execute({ sql: 'UPDATE carts SET restaurant_id=NULL WHERE id=?', args: [cart.id] });
  }
  const items = await getCartItems(db, cart.id);
  res.json({ message: 'Item removed', ...cartPayload(cart, items) });
});

/** Save restrictions stated in chat, even when nothing is being added. */
async function addRestrictions(userId, incoming) {
  const db = getDb();
  const cart = await getOrCreateCart(db, userId);
  // A newly typed budget or time limit replaces the old one, so the user can raise it.
  const replaced = new Set(incoming.filter(r => r.type === 'budget' || r.type === 'eta').map(r => r.type));
  const merged = mergeRestrictions(parseRestrictions(cart.restrictions).filter(r => !replaced.has(r.type)), incoming);
  await db.execute({ sql: 'UPDATE carts SET restrictions=? WHERE id=?', args: [JSON.stringify(merged), cart.id] });
}

module.exports = router;
module.exports.addRestrictions = addRestrictions;
