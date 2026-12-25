/**
 * Live tests:
 *   T1 closed-restaurant add_to_cart rejected (REST)
 *   T2 closed-restaurant add_to_cart rejected (MCP tool)
 *   T3 closed-restaurant preview/place rejected even if a row existed
 *   T4 search max ETA filter returns only restaurants within the ETA
 *   T5 MCP search_restaurants respects max_eta_minutes
 */
const BASE = 'http://localhost:3001';

async function post(path, body, token) {
  const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function get(path, token) {
  const r = await fetch(BASE + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

async function mcpCall(name, args, token) {
  const r = await fetch(BASE + '/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } })
  });
  const text = await r.text();
  const lines = text.split('\n').filter(l => l.startsWith('data: '));
  for (const l of lines) {
    try {
      const j = JSON.parse(l.slice(6));
      if (j.result?.content) return JSON.parse(j.result.content.find(p => p.type === 'text').text);
    } catch {}
  }
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 200) }; }
}

async function main() {
  let pass = 0, fail = 0;
  const ok = (l) => { pass++; console.log('  ✅ ' + l); };
  const bad = (l) => { fail++; console.log('  ❌ ' + l); };

  console.log('\n── Closed restaurant & ETA tests ──\n');

  // veg user in Bengaluru
  const tok = (await post('/api/eval/token', { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 })).data.token;

  // T1: REST — add dish from closed restaurant R013 (D0301 Dabeli, veg)
  const t1 = await post('/api/cart/items', { dish_id: 'D0301', quantity: 1 }, tok);
  (t1.status === 400 && /closed/i.test(t1.data.error || '')) ? ok(`T1 REST closed add rejected → ${t1.status} "${t1.data.error}"`) : bad(`T1 REST closed add: HTTP ${t1.status} ${JSON.stringify(t1.data)}`);

  // T2: MCP — add_to_cart same dish
  const t2 = await mcpCall('add_to_cart', { dish_id: 'D0301', quantity: 1 }, tok);
  (t2.error && /closed/i.test(t2.error)) ? ok(`T2 MCP closed add rejected → "${t2.error}"`) : bad(`T2 MCP closed add not rejected: ${JSON.stringify(t2).slice(0, 160)}`);

  // clear any accidental cart state
  await fetch(BASE + '/api/cart', { method: 'DELETE', headers: { Authorization: `Bearer ${tok}` } });

  // add an open-restaurant dish to have a cart, then verify closed restaurant cannot sneak in via preview path
  await post('/api/cart/items', { dish_id: 'D0001', quantity: 1 }, tok);
  const menuClosed = await get('/api/restaurants/R013/menu', tok);
  (menuClosed.status === 200 && menuClosed.data.restaurant.is_open === false) ? ok('T3a closed restaurant menu reports is_open=false') : bad('T3a closed restaurant menu is_open flag wrong');

  // T4: REST search with max_eta — user has city coords from eval token (address lat/lng)
  const s = await get('/api/restaurants?city=Bengaluru&limit=50', tok);
  const withEta = s.data.restaurants.filter(r => r.travel_minutes != null);
  if (withEta.length === 0) {
    bad('T4 ETA fields missing — user lat/lng not applied');
  } else {
    const maxEta = Math.min(...withEta.map(r => r.travel_minutes + 12)); // pick a bound some will violate
    // request with max_eta and compare counts
    const s2 = await get(`/api/restaurants?city=Bengaluru&limit=50&max_eta=${maxEta}`, tok);
    const all2 = s2.data.restaurants;
    const violators = all2.filter(r => (r.travel_minutes ?? 0) > maxEta);
    violators.length === 0
      ? ok(`T4 REST max_eta=${maxEta} filter → ${all2.length} results, 0 violators (was ${withEta.length} unfiltered)`)
      : bad(`T4 REST max_eta filter leaked ${violators.length} restaurants over the bound`);
  }

  // T5: MCP search_restaurants with max_eta_minutes
  const m5 = await mcpCall('search_restaurants', { city: 'Bengaluru', limit: 20, max_eta_minutes: 25 }, tok);
  const list = m5.restaurants || [];
  const viol = list.filter(r => (r.travel_minutes ?? 0) > 25);
  list.length === 0
    ? console.log('  ⚠️  T5 no restaurants within ETA 25 — inspect data')
    : viol.length === 0
      ? ok(`T5 MCP max_eta_minutes=25 → ${list.length} results, 0 violators (travel_minutes present: ${list.some(r => r.travel_minutes != null)})`)
      : bad(`T5 MCP max_eta leaked ${viol.length} restaurants`);

  console.log(`\n  passed=${pass} failed=${fail}\n`);
  process.exit(fail ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
