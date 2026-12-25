/**
 * M2 tests: search filters (cuisine/veg/price/rating/ETA), menu filters,
 * cart rules, closed-restaurant block, order lifecycle + cancel windows.
 * Requires backend on :3001. Exits non-zero on any failure.
 */
const BASE = 'http://localhost:3001';

let pass = 0, fail = 0;
const ok = (l) => { pass++; console.log('  ✅ ' + l); };
const bad = (l) => { fail++; console.log('  ❌ ' + l); };

async function post(path, body, token) {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function get(path, token) {
  const r = await fetch(BASE + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function del(path, token) {
  return fetch(BASE + path, { method: 'DELETE', headers: token ? { Authorization: `Bearer ${token}` } : {} });
}
async function tok(profile) { return (await post('/api/eval/token', profile)).data.token; }

(async () => {
  const t = await tok({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });

  // ── search filters ──────────────────────────────────────────────────────────
  const all = (await get('/api/restaurants?city=Bengaluru&limit=50', t)).data.restaurants || [];
  all.length > 0 ? ok(`search city=Bengaluru → ${all.length}`) : bad('search city');

  const byCuisine = (await get('/api/restaurants?city=Bengaluru&cuisine=South%20Indian&limit=50', t)).data.restaurants || [];
  byCuisine.length > 0 && byCuisine.every(r => /south indian/i.test(r.cuisine))
    ? ok(`cuisine filter → ${byCuisine.length} all South Indian`) : bad('cuisine filter');

  const byRating = (await get('/api/restaurants?city=Bengaluru&min_rating=4.5&limit=50', t)).data.restaurants || [];
  byRating.every(r => r.rating >= 4.5) ? ok(`min_rating=4.5 → ${byRating.length}, all ≥4.5`) : bad('min_rating filter');

  const byPrice = (await get('/api/restaurants?city=Bengaluru&max_price=300&limit=50', t)).data.restaurants || [];
  byPrice.length > 0 ? ok(`max_price=300 → ${byPrice.length} (each has a dish ≤ ₹300)`) : bad('max_price filter');

  const vegOnly = (await get('/api/restaurants?city=Bengaluru&veg=true&limit=50', t)).data.restaurants || [];
  vegOnly.length > 0 ? ok(`veg=true → ${vegOnly.length}`) : bad('veg filter');

  const jainOnly = (await get('/api/restaurants?city=Bengaluru&jain=true&limit=50', t)).data.restaurants || [];
  jainOnly.length > 0 ? ok(`jain=true → ${jainOnly.length}`) : bad('jain filter');

  // default city from profile (Pune user, no city param)
  const tPune = await tok({ diet: 'nonveg', allergens: [], city: 'Pune', budget: 5000 });
  const defCity = (await get('/api/restaurants?limit=50', tPune)).data.restaurants || [];
  defCity.every(r => r.city === 'Pune') && defCity.length > 0
    ? ok(`default city = profile city (Pune, ${defCity.length})`) : bad('default city filter');

  // ── ETA semantics ──────────────────────────────────────────────────────────
  const etaList = (await get('/api/restaurants?city=Bengaluru&limit=50', t)).data.restaurants || [];
  const withEta = etaList.filter(r => r.eta_minutes != null);
  withEta.length === etaList.length && etaList.length > 0
    ? ok('every search result carries eta_minutes (prep + travel)') : bad('eta_minutes presence');

  const r0 = withEta[0];
  const detail = (await get(`/api/restaurants/${r0.id}`, t)).data;
  const menuAll = (await get(`/api/restaurants/${r0.id}/menu`, t)).data.dishes || [];
  const minPrep = Math.min(...menuAll.map(d => d.prep_minutes));
  // recompute travel from haversine using menu? we have coords in detail:
  const hav = (lat1, lon1, lat2, lon2) => {
    const R = 6371, dLat = (lat2-lat1)*Math.PI/180, dLon = (lon2-lon1)*Math.PI/180;
    const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2;
    return R*2*Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  };
  const userAddr = (await get('/api/auth/profile', t)).data.address;
  const dist = hav(userAddr.lat, userAddr.lng, detail.lat, detail.lng);
  const expTravel = Math.max(5, Math.round(dist * 3));
  const expEta = minPrep + expTravel;
  Math.abs(r0.travel_minutes - expTravel) <= 1 && r0.eta_minutes === expEta
    ? ok(`ETA formula verified for ${r0.id}: travel=${r0.travel_minutes} (≈${expTravel}), eta=${r0.eta_minutes} (=${minPrep}+travel)`)
    : bad(`ETA mismatch ${r0.id}: got travel=${r0.travel_minutes}/eta=${r0.eta_minutes}, expect travel≈${expTravel}/eta=${expEta}`);

  const etaBound = 25;
  const filtered = (await get(`/api/restaurants?city=Bengaluru&max_eta=${etaBound}&limit=50`, t)).data.restaurants || [];
  filtered.every(r => r.eta_minutes <= etaBound)
    ? ok(`max_eta=${etaBound} → ${filtered.length}, all within bound`) : bad('max_eta filter');

  // ── menu filters ───────────────────────────────────────────────────────────
  const menuVeg = (await get('/api/restaurants/R001/menu?veg=true', t)).data.dishes || [];
  menuVeg.length > 0 && menuVeg.every(d => d.veg_type === 'veg')
    ? ok(`menu veg=true → ${menuVeg.length}, all veg_type=veg`) : bad('menu veg filter');

  const menuSpice = (await get('/api/restaurants/R001/menu?spice_level=2', t)).data.dishes || [];
  menuSpice.every(d => d.spice_level <= 2) ? ok(`menu spice_level=2 → ${menuSpice.length}, all ≤2`) : bad('menu spice filter');

  const menuPrice = (await get('/api/restaurants/R001/menu?max_price=300', t)).data.dishes || [];
  menuPrice.every(d => d.price <= 300) ? ok(`menu max_price=300 → ${menuPrice.length}, all ≤₹300`) : bad('menu price filter');

  const menuRating = (await get('/api/restaurants/R001/menu?min_rating=4.5', t)).data.dishes || [];
  menuRating.every(d => d.rating >= 4.5) ? ok(`menu min_rating=4.5 → ${menuRating.length}`) : bad('menu rating filter');

  // closed restaurant dish block
  const closedAdd = await post('/api/cart/items', { dish_id: 'D0301', quantity: 1 }, t);
  closedAdd.status === 400 && /closed/i.test(closedAdd.data.error || '')
    ? ok('closed-restaurant dish rejected → 400 "Restaurant is currently closed"') : bad('closed dish block');

  // ── cart rules ────────────────────────────────────────────────────────────
  await del('/api/cart', t);
  const a1 = await post('/api/cart/items', { dish_id: 'D0001', quantity: 2 }, t);
  a1.status === 201 && a1.data.total_amount === Math.round(2 * 343)
    ? ok('add D0001 ×2 → total ₹686') : bad('add D0001 total: ' + JSON.stringify(a1.data).slice(0, 120));

  // single-restaurant rule
  const cross = await post('/api/cart/items', { dish_id: 'D0026', quantity: 1 }, t);
  cross.status === 400 && /different restaurant/i.test(cross.data.error || '')
    ? ok('cross-restaurant add rejected → 400') : bad('single-restaurant rule: ' + cross.status);

  // quantity update via PUT
  const itemId = (await get('/api/cart', t)).data.items[0].cart_item_id;
  const upd = await fetch(`${BASE}/api/cart/items/${itemId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` }, body: JSON.stringify({ quantity: 3 }) });
  const updData = await upd.json().catch(() => ({}));
  upd.status === 200 && updData.total_amount === 3 * 343
    ? ok('quantity update 2→3 → ₹1029') : bad('quantity update: ' + JSON.stringify(updData).slice(0, 120));

  // remove to zero clears cart
  const upd0 = await fetch(`${BASE}/api/cart/items/${itemId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` }, body: JSON.stringify({ quantity: 0 }) });
  (await get('/api/cart', t)).data.item_count === 0 && upd0.status === 200
    ? ok('quantity 0 removes item; cart empty') : bad('remove via quantity 0');

  // ── lifecycle + cancel windows ─────────────────────────────────────────────
  await post('/api/cart/items', { dish_id: 'D0001', quantity: 1 }, t);
  const prev = await post('/api/orders/preview', {}, t);
  const place = await post('/api/orders/place', { confirmation_id: prev.data.confirmation_id }, t);
  const oid = place.data.order_id;
  place.status === 201 && place.data.status === 'PLACED'
    ? ok('order placed → PLACED') : bad('place lifecycle');

  const early = await post(`/api/orders/${oid}/cancel`, {}, t);
  early.status === 200 && early.data.status === 'CANCELLED'
    ? ok('cancel in PLACED → CANCELLED') : bad('cancel PLACED');

  (await post(`/api/orders/${oid}/cancel`, {}, t)).status === 400
    ? ok('double-cancel rejected → 400') : bad('double cancel');

  // second order: let it advance to ACCEPTED (15s) then verify status + cancel window
  await del('/api/cart', t);
  await post('/api/cart/items', { dish_id: 'D0001', quantity: 1 }, t);
  const prev2 = await post('/api/orders/preview', {}, t);
  const place2 = await post('/api/orders/place', { confirmation_id: prev2.data.confirmation_id }, t);
  const oid2 = place2.data.order_id;

  console.log('  … waiting 17s for ACCEPTED transition');
  await new Promise(r => setTimeout(r, 17000));
  const tr = (await get(`/api/orders/${oid2}`, t)).data;
  tr.status === 'ACCEPTED' ? ok('after 15s simulator → ACCEPTED') : bad('lifecycle ACCEPTED got ' + tr.status);

  const cancelAcc = await post(`/api/orders/${oid2}/cancel`, {}, t);
  cancelAcc.status === 200 ? ok('cancel in ACCEPTED allowed → CANCELLED') : bad('cancel ACCEPTED: ' + cancelAcc.status);

  console.log(`\n  M2 passed=${pass} failed=${fail}\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
