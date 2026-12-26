const express = require('express');
const bcrypt  = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const { getDb }       = require('../db/schema');
const { generateToken } = require('../middleware/auth');

const ALIASES = { bangalore: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', madras: 'Chennai', poona: 'Pune' };
const router = express.Router();

// Default city coordinates (centre of each city)
const CITY_DEFAULTS = {
  'Bengaluru':  { lat: 12.9716, lng: 77.5946 },
  'Mumbai':     { lat: 19.0760, lng: 72.8777 },
  'Delhi':      { lat: 28.6139, lng: 77.2090 },
  'Hyderabad':  { lat: 17.3850, lng: 78.4867 },
  'Chennai':    { lat: 13.0827, lng: 80.2707 },
  'Pune':       { lat: 18.5204, lng: 73.8567 },
};

/**
 * POST /api/eval/token
 * Required contract: creates a fresh user and returns { token }
 * Input: { diet, allergens, city, budget }
 */
router.post('/token', async (req, res) => {
  try {
    const { city, budget } = req.body || {};
    const diet = String(req.body?.diet || '').trim().toLowerCase().replace('-', '');
    let { allergens } = req.body || {};
    if (typeof allergens === 'string') allergens = allergens.split(/[,;]/).map(a => a.trim()).filter(Boolean);
    if (allergens === null) allergens = [];

    if (!diet || !city) {
      return res.status(400).json({ error: 'diet and city are required' });
    }

    const validDiets = ['veg', 'jain', 'eggetarian', 'nonveg'];
    if (!validDiets.includes(diet)) {
      return res.status(400).json({ error: `diet must be one of: ${validDiets.join(', ')}` });
    }

    if (allergens !== undefined && !Array.isArray(allergens)) {
      return res.status(400).json({ error: 'allergens must be an array' });
    }

    const cityName = Object.keys(CITY_DEFAULTS).find(c => c.toLowerCase() === (ALIASES[String(city).trim().toLowerCase()] || String(city).trim()).toLowerCase());
    if (!cityName) return res.status(400).json({ error: `city must be one of: ${Object.keys(CITY_DEFAULTS).join(', ')}` });
    const coords = CITY_DEFAULTS[cityName];

    const db   = getDb();
    const id   = uuidv4();
    const email = `eval-${id}@twiggy-test.internal`;
    const hash = await bcrypt.hash(uuidv4(), 10); // random password, never needed

    await db.execute({
      sql: `INSERT INTO users (id, email, password_hash, name, city, diet, allergens, budget, address)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        id, email, hash,
        `Eval User ${id.slice(0, 8)}`,
        cityName, diet,
        JSON.stringify(allergens || []),
        Number(budget) > 0 ? Number(budget) : 500,
        JSON.stringify({ lat: coords.lat, lng: coords.lng, text: `${cityName} city centre` })
      ]
    });

    const token = generateToken(id);
    res.status(201).json({ token });
  } catch (err) {
    console.error('Eval token error:', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
module.exports.CITY_DEFAULTS = CITY_DEFAULTS;
