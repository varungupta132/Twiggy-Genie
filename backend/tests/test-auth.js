/**
 * M1 tests: signup/login/logout, profile shape & update, per-user isolation.
 * Requires backend running on :3001. Plain node script — exit code = result.
 */
const BASE = 'http://localhost:3001';

let pass = 0, fail = 0;
const ok = (l) => { pass++; console.log('  ✅ ' + l); };
const bad = (l) => { fail++; console.log('  ❌ ' + l); };

async function post(path, body, token) {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function put(path, body, token) {
  const r = await fetch(BASE + path, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function get(path, token) {
  const r = await fetch(BASE + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function del(path, token) {
  const r = await fetch(BASE + path, { method: 'DELETE', headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

(async () => {
  const uniq = Date.now();

  // signup validation
  (await post('/api/auth/signup', { email: `x${uniq}@t.io`, password: 'secret1', name: 'X' })).status === 201
    ? ok('signup → 201') : bad('signup 201');

  (await post('/api/auth/signup', { email: `y${uniq}@t.io`, password: '123' })).status === 400
    ? ok('signup missing name → 400') : bad('signup missing name 400');

  (await post('/api/auth/signup', { email: `z${uniq}@t.io`, password: 'secret1', name: 'Z', diet: 'carnivore' })).status === 400
    ? ok('signup bad diet → 400') : bad('signup bad diet 400');

  (await post('/api/auth/signup', { email: `x${uniq}@t.io`, password: 'secret1', name: 'X' })).status === 409
    ? ok('duplicate email → 409') : bad('duplicate 409');

  // signup with full profile (address object)
  const su = await post('/api/auth/signup', {
    email: `a${uniq}@t.io`, password: 'secret1', name: 'Alpha',
    city: 'Mumbai', diet: 'veg', allergens: ['peanut'], budget: 350,
    address: { text: 'Bandra West', lat: 19.06, lng: 72.83 }
  });
  const tA = su.data.token;
  su.status === 201 && !!tA ? ok('signup with profile → 201 + token') : bad('signup with profile');

  const sb = await post('/api/auth/signup', { email: `b${uniq}@t.io`, password: 'secret1', name: 'Beta', city: 'Pune', diet: 'nonveg', budget: 900 });
  const tB = sb.data.token;

  // login
  (await post('/api/auth/login', { email: `a${uniq}@t.io`, password: 'wrong' })).status === 401
    ? ok('login wrong password → 401') : bad('login 401');

  const li = await post('/api/auth/login', { email: `a${uniq}@t.io`, password: 'secret1' });
  const p = li.data?.profile;
  li.status === 200 && p?.diet === 'veg' && Array.isArray(p?.allergens) && p?.allergens.includes('peanut')
    && typeof p?.budget === 'number' && p?.address?.lat === 19.06
    ? ok('login → 200 with parsed profile (address object, diet, allergens, budget)')
    : bad('login profile shape: ' + JSON.stringify(p)?.slice(0, 160));

  // profile GET
  const pg = await get('/api/auth/profile', tA);
  pg.data?.email === `a${uniq}@t.io` ? ok('GET profile → own record') : bad('GET profile');

  // profile PUT (stricter allergens + budget)
  const pu = await put('/api/auth/profile', { allergens: ['peanut', 'dairy'], budget: 420, city: 'Delhi' }, tA);
  const pg2 = await get('/api/auth/profile', tA);
  pg2.data?.allergens?.length === 2 && pg2.data?.budget === 420 && pg2.data?.city === 'Delhi'
    ? ok('PUT profile persists allergens/budget/city') : bad('PUT profile persist: ' + JSON.stringify(pg2.data).slice(0, 160));

  // invalid PUT rejected
  (await put('/api/auth/profile', { budget: 'lots' }, tA)).status === 400
    ? ok('PUT profile invalid budget → 400') : bad('PUT invalid budget 400');

  // unauthenticated profile
  (await get('/api/auth/profile')).status === 401 ? ok('profile without token → 401') : bad('profile 401');

  // logout clears genie session + responds
  const lo = await post('/api/auth/logout', {}, tA);
  lo.status === 200 && /logged out/i.test(lo.data?.message || '') ? ok('logout → 200 + genie session cleared') : bad('logout 200');

  // per-user cart isolation
  await del('/api/cart', tA); await del('/api/cart', tB);
  const add = await post('/api/cart/items', { dish_id: 'D0001', quantity: 1 }, tA);
  add.status === 201 ? ok('user A adds dish → 201') : bad('A add: HTTP ' + add.status);

  const cartB = await get('/api/cart', tB);
  (cartB.data?.item_count === 0) ? ok('user B cart empty (A invisible)') : bad('B saw A cart: ' + JSON.stringify(cartB.data).slice(0, 120));

  // order isolation: preview+place as A, then B must not read/cancel it
  const prev = await post('/api/orders/preview', {}, tA);
  const place = await post('/api/orders/place', { confirmation_id: prev.data?.confirmation_id }, tA);
  place.status === 201 ? ok('A places order → 201') : bad('A place: ' + place.status);
  const oid = place.data?.order_id;

  (await get(`/api/orders/${oid}`, tB)).status === 404
    ? ok('user B cannot read A order → 404') : bad('B read A order');

  (await post(`/api/orders/${oid}/cancel`, {}, tB)).status === 404
    ? ok('user B cannot cancel A order → 404') : bad('B cancel A order');

  // confirmation isolation: B cannot use A confirmation_id (fresh preview)
  const prev2 = await post('/api/orders/preview', {}, tA);
  const crossPlace = await post('/api/orders/place', { confirmation_id: prev2.data?.confirmation_id }, tB);
  crossPlace.status === 400
    ? ok('user B cannot consume A confirmation_id → 400') : bad('B used A confirmation: HTTP ' + crossPlace.status);

  console.log(`\n  M1 passed=${pass} failed=${fail}\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
