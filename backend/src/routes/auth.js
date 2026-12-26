const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db/schema');
const { generateToken, authenticateToken, rowToObj, parseAllergens } = require('../middleware/auth');

const router = express.Router();

const { CITY_DEFAULTS } = require('./eval');
const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];

function normAddress(address) {
  // Accept {text?, lat?, lng?} object or a plain string; always store JSON.
  if (address == null) return null;
  if (typeof address === 'string') return JSON.stringify({ text: address });
  if (typeof address === 'object') {
    const a = {
      text: address.text || null,
      lat:  typeof address.lat === 'number' ? address.lat : parseFloat(address.lat) || null,
      lng:  typeof address.lng === 'number' ? address.lng : parseFloat(address.lng) || null
    };
    return JSON.stringify(a);
  }
  return null;
}

function parseProfile(u) {
  let address = u.address;
  try { address = address ? JSON.parse(address) : null; } catch { address = { text: address }; }
  return {
    id: u.id, name: u.name, email: u.email, phone: u.phone || null,
    address, city: u.city, diet: u.diet,
    allergens: parseAllergens(u.allergens), budget: Number(u.budget) || 500
  };
}

function validateProfileInput({ diet, allergens, budget }, res) {
  if (diet !== undefined && !DIETS.includes(diet)) {
    res.status(400).json({ error: `diet must be one of: ${DIETS.join(', ')}` }); return false;
  }
  if (allergens !== undefined && !Array.isArray(allergens)) {
    res.status(400).json({ error: 'allergens must be an array' }); return false;
  }
  if (budget !== undefined && (typeof budget !== 'number' || budget <= 0)) {
    res.status(400).json({ error: 'budget must be a positive number' }); return false;
  }
  return true;
}

// POST /api/auth/signup
router.post('/signup', async (req, res) => {
  try {
    const { email, password, name, phone, address, city, diet, allergens, budget } = req.body;
    if (!email || !password || !name) return res.status(400).json({ error: 'email, password, name are required' });
    if (typeof password !== 'string' || password.length < 6) return res.status(400).json({ error: 'password must be at least 6 characters' });
    if (!validateProfileInput({ diet, allergens, budget }, res)) return;

    const cityName = Object.keys(CITY_DEFAULTS).find(c => c.toLowerCase() === String(city || 'Bengaluru').toLowerCase());
    if (!cityName) return res.status(400).json({ error: 'Unsupported city' });

    const db = getDb();
    const existing = await db.execute({ sql: 'SELECT id FROM users WHERE email = ?', args: [email] });
    if (existing.rows.length > 0) return res.status(409).json({ error: 'Email already registered' });

    const hash = await bcrypt.hash(password, 10);
    const id = uuidv4();

    await db.execute({
      sql: `INSERT INTO users (id, email, password_hash, name, phone, address, city, diet, allergens, budget)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [id, email, hash, name,
             phone || null, normAddress(address?.lat ? address : { text: typeof address === 'string' ? address : address?.text || `${cityName} city centre`, ...CITY_DEFAULTS[cityName] }),
             cityName, DIETS.includes(diet) ? diet : 'nonveg',
             JSON.stringify(Array.isArray(allergens) ? allergens : []),
             typeof budget === 'number' ? budget : 500]
    });

    res.status(201).json({ token: generateToken(id), userId: id, message: 'Account created' });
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

    res.json({ token: generateToken(user.id), userId: user.id, profile: parseProfile(user) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/auth/logout — stateless JWT: client discards the token.
// Also wipe the server-side Genie conversation for this user.
router.post('/logout', authenticateToken, (req, res) => {
  try { require('./genie').resetSession(req.user.id); } catch {}
  res.json({ message: 'Logged out. Discard the token client-side.' });
});

// GET /api/auth/profile
router.get('/profile', authenticateToken, (req, res) => {
  res.json(parseProfile(req.user));
});

// PUT /api/auth/profile
router.put('/profile', authenticateToken, async (req, res) => {
  try {
    const { name, phone, address, city, diet, allergens, budget } = req.body;
    if (!validateProfileInput({ diet, allergens, budget }, res)) return;

    const db = getDb();
    await db.execute({
      sql: `UPDATE users SET name=?, phone=?, address=?, city=?, diet=?, allergens=?, budget=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`,
      args: [
        name !== undefined ? name : req.user.name,
        phone !== undefined ? phone : req.user.phone,
        address !== undefined ? normAddress(address) : req.user.address,
        city !== undefined ? city : req.user.city,
        diet !== undefined && DIETS.includes(diet) ? diet : req.user.diet,
        JSON.stringify(Array.isArray(allergens) ? allergens : req.user.allergens),
        typeof budget === 'number' ? budget : req.user.budget,
        req.user.id
      ]
    });

    const fresh = await db.execute({ sql: 'SELECT * FROM users WHERE id=?', args: [req.user.id] });
    res.json({ message: 'Profile updated', profile: parseProfile(rowToObj(fresh.rows[0], fresh.columns)) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
