const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db/schema');
const { generateToken, authenticateToken, rowToObj } = require('../middleware/auth');

const router = express.Router();

// POST /api/auth/signup
router.post('/signup', async (req, res) => {
  try {
    const { email, password, name, phone, address, city, diet, allergens, budget } = req.body;
    if (!email || !password || !name) {
      return res.status(400).json({ error: 'email, password, name are required' });
    }

    const db = getDb();
    const existing = await db.execute({ sql: 'SELECT id FROM users WHERE email = ?', args: [email] });
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const hash = await bcrypt.hash(password, 10);
    const id = uuidv4();

    await db.execute({
      sql: `INSERT INTO users (id, email, password_hash, name, phone, address, city, diet, allergens, budget)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [id, email, hash, name, phone || null, address || null,
             city || 'Bengaluru', diet || 'nonveg', JSON.stringify(allergens || []), budget || 500]
    });

    const token = generateToken(id);
    res.status(201).json({ token, userId: id, message: 'Account created' });
  } catch (err) {
    console.error('Signup error:', err);
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'email and password required' });

    const db = getDb();
    const result = await db.execute({ sql: 'SELECT * FROM users WHERE email = ?', args: [email] });
    if (result.rows.length === 0) return res.status(401).json({ error: 'Invalid credentials' });

    const user = rowToObj(result.rows[0], result.columns);
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    const token = generateToken(user.id);
    res.json({
      token,
      userId: user.id,
      profile: {
        name: user.name, email: user.email, city: user.city,
        diet: user.diet, allergens: JSON.parse(user.allergens || '[]'), budget: user.budget
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/auth/profile
router.get('/profile', authenticateToken, (req, res) => {
  const u = req.user;
  res.json({ id: u.id, name: u.name, email: u.email, phone: u.phone,
             address: u.address, city: u.city, diet: u.diet, allergens: u.allergens, budget: u.budget });
});

// PUT /api/auth/profile
router.put('/profile', authenticateToken, async (req, res) => {
  try {
    const { name, phone, address, city, diet, allergens, budget } = req.body;
    const db = getDb();
    await db.execute({
      sql: `UPDATE users SET name=?, phone=?, address=?, city=?, diet=?, allergens=?, budget=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
      args: [name || req.user.name, phone || req.user.phone, address || req.user.address,
             city || req.user.city, diet || req.user.diet,
             JSON.stringify(allergens || req.user.allergens), budget || req.user.budget, req.user.id]
    });
    res.json({ message: 'Profile updated' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
