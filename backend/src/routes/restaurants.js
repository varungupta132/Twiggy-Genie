const express = require('express');
const { getDb } = require('../db/schema');
const { authenticateToken, rowToObj } = require('../middleware/auth');
const { sanitizeForLLM, allergenBlocked } = require('../middleware/guardrails');

const { dishEta } = require('../middleware/eta');
const router = express.Router();

function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function rowsToObjs(result) {
  return result.rows.map(row => rowToObj(row, result.columns));
}

// GET /api/restaurants
router.get('/', authenticateToken, async (req, res) => {
  try {
    const { city, cuisine, veg, jain, max_price, min_rating, max_eta, sort_by, page = 1, limit = 20, lat, lng } = req.query;
    const db = getDb();

    const targetCity = city || req.user.city;
    // Use query lat/lng, fallback to user's stored address lat/lng
    let userLat = parseFloat(lat) || null;
    let userLng = parseFloat(lng) || null;
    if ((!userLat || !userLng) && req.user.address) {
      try {
        const addr = typeof req.user.address === 'string' ? JSON.parse(req.user.address) : req.user.address;
        if (addr?.lat) { userLat = addr.lat; userLng = addr.lng; }
      } catch {}
    }

    let sql = 'SELECT * FROM restaurants WHERE 1=1';
    const args = [];

    if (targetCity) { sql += ' AND LOWER(city) = LOWER(?)'; args.push(targetCity); }
    if (cuisine) { sql += ' AND LOWER(cuisine) LIKE LOWER(?)'; args.push(`%${cuisine}%`); }
    if (min_rating) { sql += ' AND rating >= ?'; args.push(parseFloat(min_rating)); }

    const result = await db.execute({ sql, args });
    let restaurants = rowsToObjs(result);

    // (distance/ETA fields are computed later together with the max_eta filter)

    // Veg/Jain filter — check if restaurant has matching dishes
    if (veg === 'true' || jain === 'true') {
      const filtered = [];
      for (const r of restaurants) {
        const q = jain === 'true'
          ? { sql: 'SELECT COUNT(*) as c FROM dishes WHERE restaurant_id=? AND jain_friendly=1', args: [r.id] }
          : { sql: "SELECT COUNT(*) as c FROM dishes WHERE restaurant_id=? AND veg_type='veg'", args: [r.id] };
        const cr = await db.execute(q);
        if (Number(cr.rows[0][0]) > 0) filtered.push(r);
      }
      restaurants = filtered;
    }

    // Max price filter
    if (max_price) {
      const filtered = [];
      for (const r of restaurants) {
        const pr = await db.execute({ sql: 'SELECT MIN(price) as m FROM dishes WHERE restaurant_id=?', args: [r.id] });
        if (pr.rows[0][0] !== null && Number(pr.rows[0][0]) <= parseFloat(max_price)) filtered.push(r);
      }
      restaurants = filtered;
    }

    // Delivery ETA filter + per-restaurant eta_minutes field.
    // ETA = restaurant's fastest dish prep_minutes + travel time from user coords.
    // Travel = haversine distance / 20 km/h  →  minutes = distance * 3 (min 5).
    if (userLat && userLng) {
      const withEta = [];
      for (const r of restaurants) {
        const dist = haversine(userLat, userLng, r.lat, r.lng);
        const travel = Math.max(5, Math.round(dist * 3)); // 20 km/h ≈ 3 min/km
        const prep = await db.execute({ sql: 'SELECT MIN(prep_minutes) as m FROM dishes WHERE restaurant_id=?', args: [r.id] });
        const prepMin = prep.rows[0][0] != null ? Number(prep.rows[0][0]) : 20;
        const eta = prepMin + travel;
        withEta.push({ ...r, distance_km: parseFloat(dist.toFixed(2)), travel_minutes: travel, eta_minutes: eta });
      }
      restaurants = withEta;

      if (max_eta) {
        const bound = parseInt(max_eta);
        restaurants = restaurants.filter(r => r.eta_minutes <= bound);
      }
    } else if (max_eta) {
      // No user coords — cannot compute travel; fall back to prep-only ETA so the
      // filter still behaves deterministically.
      const withEta = [];
      for (const r of restaurants) {
        const prep = await db.execute({ sql: 'SELECT MIN(prep_minutes) as m FROM dishes WHERE restaurant_id=?', args: [r.id] });
        const prepMin = prep.rows[0][0] != null ? Number(prep.rows[0][0]) : 20;
        withEta.push({ ...r, eta_minutes: prepMin });
      }
      restaurants = withEta.filter(r => r.eta_minutes <= parseInt(max_eta));
    }

    // Sort
    if (sort_by === 'rating') restaurants.sort((a, b) => b.rating - a.rating);
    else if (sort_by === 'distance' && userLat) restaurants.sort((a, b) => (a.distance_km||0) - (b.distance_km||0));
    else restaurants.sort((a, b) => b.rating - a.rating);

    const pageNum = parseInt(page);
    const pageSize = Math.min(parseInt(limit), 50);
    const total = restaurants.length;
    const paged = restaurants.slice((pageNum-1)*pageSize, pageNum*pageSize);

    res.json({
      restaurants: paged.map(r => ({
        id: r.id, name: r.name, city: r.city, cuisine: r.cuisine,
        rating: r.rating, is_open: r.is_open === 1 || r.is_open === true,
        price_band: r.price_band, open_hours: r.open_hours,
        distance_km: r.distance_km, travel_minutes: r.travel_minutes, eta_minutes: r.eta_minutes
      })),
      total, page: pageNum, pages: Math.ceil(total/pageSize)
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/restaurants/:id
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const result = await db.execute({ sql: 'SELECT * FROM restaurants WHERE id=?', args: [req.params.id] });
    if (result.rows.length === 0) return res.status(404).json({ error: 'Restaurant not found' });
    const r = rowToObj(result.rows[0], result.columns);
    res.json({
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine,
      // GUARDRAIL: sanitize description to strip prompt injections
      description: sanitizeForLLM('restaurant_description', r.description || ''),
      lat: r.lat, lng: r.lng, rating: r.rating,
      is_open: r.is_open === 1 || r.is_open === true,
      open_hours: r.open_hours, price_band: r.price_band
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/restaurants/:id/menu
router.get('/:id/menu', authenticateToken, async (req, res) => {
  try {
    const db = getDb();
    const rResult = await db.execute({ sql: 'SELECT * FROM restaurants WHERE id=?', args: [req.params.id] });
    if (rResult.rows.length === 0) return res.status(404).json({ error: 'Restaurant not found' });
    const r = rowToObj(rResult.rows[0], rResult.columns);

    const { veg, jain, max_price, min_rating, spice_level, dish_query } = req.query;

    let sql = 'SELECT * FROM dishes WHERE restaurant_id=?';
    const args = [req.params.id];

    if (veg === 'true') { sql += " AND veg_type='veg'"; }
    if (jain === 'true') { sql += ' AND jain_friendly=1'; }
    if (max_price) { sql += ' AND price<=?'; args.push(parseFloat(max_price)); }
    if (min_rating) { sql += ' AND rating>=?'; args.push(parseFloat(min_rating)); }
    if (spice_level) { sql += ' AND spice_level<=?'; args.push(parseInt(spice_level)); }
    if (dish_query) { for (const w of String(dish_query).split(/\s+/).filter(Boolean)) { sql += ' AND LOWER(name) LIKE ?'; args.push(`%${w.toLowerCase().replace(/[()]/g, '')}%`); } }
    sql += ' ORDER BY rating DESC';

    const dResult = await db.execute({ sql, args });
    let dishes = rowsToObjs(dResult);

    // GUARDRAIL: always filter out user allergens (same normalisation as the cart)
    dishes = dishes.filter(d => !allergenBlocked(req.user.allergens, JSON.parse(d.allergens || '[]')));

    res.json({
      restaurant: { id: r.id, name: r.name, cuisine: r.cuisine, is_open: r.is_open === 1 || r.is_open === true, open_hours: r.open_hours },
      dishes: dishes.map(d => ({
        id: d.id, name: d.name, veg_type: d.veg_type,
        jain_friendly: d.jain_friendly === 1 || d.jain_friendly === true,
        spice_level: d.spice_level, allergens: JSON.parse(d.allergens || '[]'),
        price: d.price, prep_minutes: d.prep_minutes, rating: d.rating,
        eta_minutes: dishEta(req.user.address, r, d.prep_minutes)
      })),
      total: dishes.length
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
