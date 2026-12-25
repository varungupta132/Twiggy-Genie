const path = require('path');
const { initSchema, getDb } = require('./db/schema');

const DATASET_PATH = path.join(__dirname, '../../../twiggy_genie_v1');

async function seed() {
  console.log('🌱 Seeding Twiggy database...');
  await initSchema();
  const db = getDb();

  // Check if already seeded
  const existing = await db.execute('SELECT COUNT(*) as c FROM restaurants');
  if (Number(existing.rows[0][0]) > 0) {
    console.log('✅ Database already seeded. Skipping.');
    return;
  }

  const restaurants = require(path.join(DATASET_PATH, 'restaurants.json'));
  console.log(`Loading ${restaurants.length} restaurants...`);

  for (const r of restaurants) {
    await db.execute({
      sql: `INSERT OR REPLACE INTO restaurants (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      args: [r.id, r.name, r.city, r.cuisine, r.description || '', r.lat, r.lng, r.rating, r.open_hours, r.is_open ? 1 : 0, r.price_band]
    });
  }
  console.log(`✅ ${restaurants.length} restaurants seeded`);

  const dishes = require(path.join(DATASET_PATH, 'dishes.json'));
  console.log(`Loading ${dishes.length} dishes...`);

  // Batch in groups of 100 for speed
  for (let i = 0; i < dishes.length; i++) {
    const d = dishes[i];
    await db.execute({
      sql: `INSERT OR REPLACE INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating)
            VALUES (?,?,?,?,?,?,?,?,?,?)`,
      args: [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly ? 1 : 0, d.spice_level,
             JSON.stringify(Array.isArray(d.allergens) ? d.allergens : []), d.price, d.prep_minutes, d.rating]
    });
    if ((i+1) % 500 === 0) console.log(`  ${i+1}/${dishes.length} dishes...`);
  }
  console.log(`✅ ${dishes.length} dishes seeded`);

  const rCount = await db.execute('SELECT COUNT(*) FROM restaurants');
  const dCount = await db.execute('SELECT COUNT(*) FROM dishes');
  console.log(`\n📊 Database: ${rCount.rows[0][0]} restaurants, ${dCount.rows[0][0]} dishes`);
  console.log('✅ Seed complete!');
}

seed().catch(err => { console.error('Seed failed:', err); process.exit(1); });
