require('dotenv').config({ override: true, quiet: true });
const express = require('express');
const cors = require('cors');
const { initSchema } = require('./db/schema');

// ── Fail fast on missing secrets ─────────────────────────────────────────────
if (!process.env.JWT_SECRET) {
  console.error('FATAL: JWT_SECRET is not set. Add it to backend/.env');
  process.exit(1);
}

// Remove ambient Google credentials so the SDK can never prefer a stale
// machine-level GOOGLE_API_KEY over the explicit GEMINI_API_KEY we pass.
delete process.env.GOOGLE_API_KEY;
delete process.env.GOOGLE_GENAI_USE_VERTEXAI;
delete process.env.GOOGLE_GENAI_USE_RUNEOPIA;

const authRouter = require('./routes/auth');
const evalRouter = require('./routes/eval');
const restaurantsRouter = require('./routes/restaurants');
const cartRouter = require('./routes/cart');
const ordersRouter = require('./routes/orders');
const genieRouter = require('./routes/genie');
const mcpRouter = require('./routes/mcp');
const groupRouter = require('./routes/group');
const { getTimeWeatherContext } = require('./middleware/context');
const { authenticateToken } = require('./middleware/auth');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors({ origin: '*', credentials: true }));
app.use(express.json());

app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => console.log(`${req.method} ${req.path} ${res.statusCode} ${Date.now()-start}ms`));
  next();
});

app.use('/api/auth', authRouter);
app.use('/api/eval', evalRouter);
app.use('/api/restaurants', restaurantsRouter);
app.use('/api/cart', cartRouter);
app.use('/api/orders', ordersRouter);
app.use('/api/genie', genieRouter);
app.use('/api/group', groupRouter);

// Context endpoint (time + weather for frontend chips)
app.get('/api/context', authenticateToken, async (req, res) => {
  try {
    const city = req.user?.city || 'Bengaluru';
    const ctx = await getTimeWeatherContext(city);
    res.json(ctx);
  } catch (e) {
    res.json({ timeOfDay: 'dinner', temp: null, condition: null, suggestions: [] });
  }
});

// MCP endpoint on the SAME origin — one public URL serves API + MCP + web.
app.use('/mcp', mcpRouter);

app.get('/health', (req, res) => res.json({ status: 'ok', service: 'twiggy-backend' }));
const path = require('path');
const WEB_DIR = path.join(__dirname, '../../genie-web/dist');
app.use(express.static(WEB_DIR));
app.get(/^\/(?!api|mcp).*/, (req, res) => res.sendFile(path.join(WEB_DIR, 'index.html')));

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => { if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' }); console.error(err); res.status(500).json({ error: 'Internal error' }); });

async function start() {
  await initSchema();
  // Demo login documented in the README (set SEED_DEMO=false to skip).
  if (process.env.SEED_DEMO !== 'false') {
    const hash = await require('bcryptjs').hash('demo1234', 10);
    await require('./db/schema').getDb().execute({
      sql: `INSERT OR IGNORE INTO users (id,email,password_hash,name,city,diet,allergens,budget,address) VALUES ('demo-user','demo@twiggy.app',?,'Demo User','Bengaluru','veg','["peanut"]',500,?)`,
      args: [hash, JSON.stringify({ text: 'MG Road, Bengaluru', lat: 12.9716, lng: 77.5946 })]
    });
  }
  app.listen(PORT, () => {
    console.log(`\n🍔 Twiggy Commerce API → http://localhost:${PORT}`);
    console.log(`   POST /api/eval/token  (test harness)`);
    console.log(`   POST /api/auth/signup | POST /api/auth/login`);
    console.log(`   GET  /api/restaurants | GET /api/restaurants/:id/menu`);
    console.log(`   POST /api/cart/items  | GET /api/cart`);
    console.log(`   POST /api/orders/preview | POST /api/orders/place\n`);
  });
}

start().catch(err => { console.error('Startup error:', err); process.exit(1); });

module.exports = app;
