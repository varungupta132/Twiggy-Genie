const jwt = require('jsonwebtoken');
const { getDb } = require('../db/schema');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error('FATAL: JWT_SECRET missing in auth middleware');
  process.exit(1);
}

function parseAllergens(raw) {
  if (Array.isArray(raw)) return raw.map(a => String(a));
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v.map(String) : [String(v)]; }
  catch { return raw.split(',').map(s => s.trim()).filter(Boolean); }
}

async function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const db = getDb();
    const result = await db.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [payload.userId] });
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'User not found' });
    }
    const user = rowToObj(result.rows[0], result.columns);
    user.allergens = parseAllergens(user.allergens);
    req.user = user;
    next();
  } catch (err) {
    return res.status(403).json({ error: 'Invalid or expired token' });
  }
}

function generateToken(userId) {
  return jwt.sign({ userId }, JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d'
  });
}

// Helper: convert libsql row array + columns to plain object
function rowToObj(row, columns) {
  const obj = {};
  columns.forEach((col, i) => { obj[col] = row[i]; });
  return obj;
}

module.exports = { authenticateToken, generateToken, rowToObj, parseAllergens };
