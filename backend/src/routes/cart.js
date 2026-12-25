const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db/schema');
const { authenticateToken, rowToObj } = require('../middleware/auth');
const { checkDietConstraint, checkAllergenConstraint } = require('../middleware/guardrails');

const router = express.Router();

function rowsToObjs(result) {
  return result.rows.map(row => rowToObj(row, result.columns));
}

async function getOrCreateCart(db, userId) {
  const r = await db.execute({ sql: 'SELECT * FROM carts WHERE user_id=?', args: [userId] });
  if (r.rows.length > 0) return rowToObj(r.rows[0], r.columns);
  const id = uuidv4();
  await db.execute({ sql: 'INSERT INTO carts (id, user_id) VALUES (?,?)', args: [id, userId] });
  const r2 = await db.execute({ sql: 'SELECT * FROM carts WHERE id=?', args: [id] });
  return rowToObj(r2.rows[0], r2.columns);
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

// GET /api/cart
router.get('/', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const cart = await getOrCreateCart(db, req.user.id);
    const items = await getCartItems(db, cart.id);
    const total = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);

    res.json({
      cart_id: cart.id,
      restaurant_id: cart.restaurant_id,
      restaurant_name: items.length > 0 ? items[0].restaurant_name : null,
      items: items.map(i => ({
        cart_item_id: i.id, dish_id: i.dish_id, name: i.name,
        quantity: i.quantity, unit_price: i.unit_price,
        subtotal: parseFloat((i.unit_price * i.quantity).toFixed(2)),
        veg_type: i.veg_type, allergens: JSON.parse(i.allergens || '[]')
      })),
      total_amount: parseFloat(total.toFixed(2)),
      item_count: items.reduce((s, i) => s + i.quantity, 0)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/cart/items
router.post('/items', authenticateToken, async (req, res) => {
  try {
    const { dish_id, quantity = 1 } = req.body;
    if (!dish_id) return res.status(400).json({ error: 'dish_id required' });

    const db = getDb();
    const dResult = await db.execute({
      sql: `SELECT d.*, r.is_open, r.name as restaurant_name, r.id as restaurant_id
            FROM dishes d JOIN restaurants r ON d.restaurant_id=r.id WHERE d.id=?`,
      args: [dish_id]
    });
    if (dResult.rows.length === 0) return res.status(404).json({ error: 'Dish not found' });
    const dish = rowToObj(dResult.rows[0], dResult.columns);

    if (!dish.is_open) return res.status(400).json({ error: 'Restaurant is currently closed' });

    // ===== GUARDRAILS IN CODE =====
    const dietErr = checkDietConstraint(req.user.diet, dish.veg_type, dish.jain_friendly);
    if (dietErr) return res.status(400).json({ error: dietErr, guardrail: 'diet' });

    const dishAllergens = JSON.parse(dish.allergens || '[]');
    const allergenErr = checkAllergenConstraint(req.user.allergens, dishAllergens);
    if (allergenErr) return res.status(400).json({ error: allergenErr, guardrail: 'allergen' });

    const cart = await getOrCreateCart(db, req.user.id);

    // Single restaurant per cart constraint
    if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id) {
      return res.status(400).json({
        error: 'Cart has items from a different restaurant. Clear cart first.',
        current_restaurant_id: cart.restaurant_id,
        guardrail: 'single_restaurant'
      });
    }

    if (!cart.restaurant_id) {
      await db.execute({ sql: 'UPDATE carts SET restaurant_id=? WHERE id=?', args: [dish.restaurant_id, cart.id] });
    }

    // Update or insert
    const existing = await db.execute({ sql: 'SELECT * FROM cart_items WHERE cart_id=? AND dish_id=?', args: [cart.id, dish_id] });
    if (existing.rows.length > 0) {
      const ex = rowToObj(existing.rows[0], existing.columns);
      await db.execute({ sql: 'UPDATE cart_items SET quantity=quantity+? WHERE id=?', args: [parseInt(quantity), ex.id] });
    } else {
      await db.execute({
        sql: 'INSERT INTO cart_items (id, cart_id, dish_id, quantity, unit_price) VALUES (?,?,?,?,?)',
        args: [uuidv4(), cart.id, dish_id, parseInt(quantity), dish.price]
      });
    }

    const items = await getCartItems(db, cart.id);
    const total = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);

    res.status(201).json({
      message: `${dish.name} added to cart`,
      cart_id: cart.id,
      items: items.map(i => ({ cart_item_id: i.id, dish_id: i.dish_id, name: i.name, quantity: i.quantity, unit_price: i.unit_price, subtotal: parseFloat((i.unit_price*i.quantity).toFixed(2)) })),
      total_amount: parseFloat(total.toFixed(2))
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// PUT /api/cart/items/:itemId
router.put('/items/:itemId', authenticateToken, async (req, res) => {
  try {
    const { quantity } = req.body;
    if (quantity === undefined || quantity < 0) return res.status(400).json({ error: 'Valid quantity required' });
    const db = getDb();
    const cart = await getOrCreateCart(db, req.user.id);

    if (parseInt(quantity) === 0) {
      await db.execute({ sql: 'DELETE FROM cart_items WHERE id=? AND cart_id=?', args: [req.params.itemId, cart.id] });
      const rem = await db.execute({ sql: 'SELECT COUNT(*) as c FROM cart_items WHERE cart_id=?', args: [cart.id] });
      if (Number(rem.rows[0][0]) === 0) {
        await db.execute({ sql: 'UPDATE carts SET restaurant_id=NULL WHERE id=?', args: [cart.id] });
      }
    } else {
      await db.execute({ sql: 'UPDATE cart_items SET quantity=? WHERE id=? AND cart_id=?', args: [parseInt(quantity), req.params.itemId, cart.id] });
    }
    const items = await getCartItems(db, cart.id);
    const total = items.reduce((s, i) => s + i.unit_price * i.quantity, 0);
    res.json({ message: 'Cart updated', total_amount: parseFloat(total.toFixed(2)), items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/cart
router.delete('/', authenticateToken, async (req, res) => {
  const db = getDb();
  const cart = await getOrCreateCart(db, req.user.id);
  await db.execute({ sql: 'DELETE FROM cart_items WHERE cart_id=?', args: [cart.id] });
  await db.execute({ sql: 'UPDATE carts SET restaurant_id=NULL WHERE id=?', args: [cart.id] });
  res.json({ message: 'Cart cleared' });
});

// DELETE /api/cart/items/:itemId
router.delete('/items/:itemId', authenticateToken, async (req, res) => {
  const db = getDb();
  const cart = await getOrCreateCart(db, req.user.id);
  await db.execute({ sql: 'DELETE FROM cart_items WHERE id=? AND cart_id=?', args: [req.params.itemId, cart.id] });
  const rem = await db.execute({ sql: 'SELECT COUNT(*) as c FROM cart_items WHERE cart_id=?', args: [cart.id] });
  if (Number(rem.rows[0][0]) === 0) {
    await db.execute({ sql: 'UPDATE carts SET restaurant_id=NULL WHERE id=?', args: [cart.id] });
  }
  res.json({ message: 'Item removed' });
});

module.exports = router;
