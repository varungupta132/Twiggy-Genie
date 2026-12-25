const { createClient } = require('@libsql/client');
const path = require('path');
require('dotenv').config({ override: true, quiet: true });

const DB_PATH = process.env.DB_PATH || './twiggy.db';

let db;

function getDb() {
  if (!db) {
    db = createClient({
      url: `file:${path.resolve(DB_PATH)}`
    });
  }
  return db;
}

async function initSchema() {
  const db = getDb();

  const statements = [
    `CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      phone TEXT,
      address TEXT,
      city TEXT NOT NULL DEFAULT 'Bengaluru',
      diet TEXT NOT NULL DEFAULT 'nonveg',
      allergens TEXT NOT NULL DEFAULT '[]',
      budget INTEGER NOT NULL DEFAULT 500,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      city TEXT NOT NULL,
      cuisine TEXT NOT NULL,
      description TEXT,
      lat REAL,
      lng REAL,
      rating REAL,
      open_hours TEXT,
      is_open INTEGER NOT NULL DEFAULT 1,
      price_band INTEGER NOT NULL DEFAULT 2
    )`,
    `CREATE TABLE IF NOT EXISTS dishes (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL,
      name TEXT NOT NULL,
      veg_type TEXT NOT NULL,
      jain_friendly INTEGER NOT NULL DEFAULT 0,
      spice_level INTEGER NOT NULL DEFAULT 1,
      allergens TEXT NOT NULL DEFAULT '[]',
      price REAL NOT NULL,
      prep_minutes INTEGER NOT NULL DEFAULT 20,
      rating REAL DEFAULT 4.0,
      FOREIGN KEY (restaurant_id) REFERENCES restaurants(id)
    )`,
    `CREATE TABLE IF NOT EXISTS carts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL UNIQUE,
      restaurant_id TEXT,
      restrictions TEXT NOT NULL DEFAULT '[]',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    )`,
    `CREATE TABLE IF NOT EXISTS cart_items (
      id TEXT PRIMARY KEY,
      cart_id TEXT NOT NULL,
      dish_id TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL,
      FOREIGN KEY (cart_id) REFERENCES carts(id),
      FOREIGN KEY (dish_id) REFERENCES dishes(id)
    )`,
    `CREATE TABLE IF NOT EXISTS confirmation_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      cart_snapshot TEXT NOT NULL,
      cart_hash TEXT NOT NULL DEFAULT '',
      total_amount REAL NOT NULL,
      high_value INTEGER NOT NULL DEFAULT 0,
      expires_at DATETIME NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      restaurant_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PLACED',
      items TEXT NOT NULL,
      total_amount REAL NOT NULL,
      delivery_address TEXT,
      estimated_delivery_minutes INTEGER,
      placed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE TABLE IF NOT EXISTS order_history (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL,
      status TEXT NOT NULL,
      changed_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
    `CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id)`,
    `CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_carts_user ON carts(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_restaurants_city ON restaurants(city)`
  ];

  for (const sql of statements) {
    await db.execute(sql);
  }

  // Lightweight migrations for databases created before new columns existed.
  await ensureColumns(db, 'carts', {
    restrictions: "TEXT NOT NULL DEFAULT '[]'"
  });
  await ensureColumns(db, 'confirmation_tokens', {
    cart_hash:  "TEXT NOT NULL DEFAULT ''",
    high_value: "INTEGER NOT NULL DEFAULT 0"
  });

  console.log('✅ Database schema initialized');
  return db;
}

async function ensureColumns(db, table, colDefs) {
  try {
    const info = await db.execute(`PRAGMA table_info(${table})`);
    const present = new Set(info.rows.map(r => r[1]));
    for (const [col, def] of Object.entries(colDefs)) {
      if (!present.has(col)) {
        await db.execute(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
      }
    }
  } catch (e) {
    console.warn(`migration warn (${table}): ${e.message}`);
  }
}

// Convert libsql row array + columns to a plain JS object
function rowToObj(row, columns) {
  const obj = {};
  columns.forEach((col, i) => { obj[col] = row[i]; });
  return obj;
}

module.exports = { getDb, initSchema, rowToObj };
