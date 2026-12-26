// Audit-only live test harness. Not part of the repo build.
const { createRequire } = require('module');
const req = createRequire('c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie/backend/package.json');
const { Client } = req('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = req('@modelcontextprotocol/sdk/client/streamableHttp.js');

const BASE = 'http://localhost:3001';
const log = [];
function rec(...a) { const s = a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' '); log.push(s); console.log(s); }

async function api(p, method, body, token) {
  const r = await fetch(BASE + p, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data };
}
async function evalToken(profile) {
  const r = await api('/api/eval/token', 'POST', profile);
  return r;
}
async function mcp(token) {
  const transport = new StreamableHTTPClientTransport(new URL(BASE + '/mcp'), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } }
  });
  const client = new Client({ name: 'audit', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport };
}
const txt = r => (r.content || []).find(p => p.type === 'text')?.text || JSON.stringify(r);

(async () => {
  // ── M1 auth live ─────────────────────────────────────────────────────────
  const email = `audit-${Date.now()}@twiggy-test.internal`;
  const su = await api('/api/auth/signup', 'POST', { email, password: 'auditpass1', name: 'Audit User', city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 700, address: 'MG Road, Bengaluru' });
  rec('M1 signup status=' + su.status, su.data);
  const li = await api('/api/auth/login', 'POST', { email, password: 'auditpass1' });
  rec('M1 login status=' + li.status, 'keys=' + Object.keys(li.data || {}).join(','));
  const tok = li.data && li.data.token;
  const badLogin = await api('/api/auth/login', 'POST', { email, password: 'wrongpass1' });
  rec('M1 bad-login status=' + badLogin.status);
  const prof = await api('/api/auth/profile', 'GET', undefined, tok);
  rec('M1 GET profile status=' + prof.status, prof.data);
  const put = await api('/api/auth/profile', 'PUT', { budget: 900, allergens: ['peanut', 'dairy'], address: { text: 'Indiranagar, Bengaluru', lat: 12.9716, lng: 77.5946 } }, tok);
  rec('M1 PUT profile status=' + put.status, put.data && put.data.profile);
  // per-user isolation: eval user B must not see A's order
  const eb = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });
  const tokB = eb.data.token;
  const ordersB = await api('/api/orders', 'GET', undefined, tokB);
  rec('M1 isolation: fresh eval user orders count=' + (ordersB.data || []).length);

  // ── MCP handshake / tools list ───────────────────────────────────────────
  const et = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });
  const token = et.data.token;
  const conn = await mcp(token);
  const tools = await conn.client.listTools();
  const names = (tools.tools || []).map(t => t.name).sort();
  rec('MCP tools/list count=' + names.length, names);
  const expected = ['add_to_cart','cancel_order','get_menu','place_order','preview_order','search_restaurants','track_order','view_cart'].sort();
  rec('MCP names match contract exactly: ' + JSON.stringify(names) + ' vs ' + JSON.stringify(expected) + ' -> ' + (JSON.stringify(names) === JSON.stringify(expected)));
  const schemas = tools.tools.map(t => ({ name: t.name, hasInput: !!(t.inputSchema && Object.keys(t.inputSchema.properties || {}).length >= 0), hasOutput: !!t.outputSchema }));
  rec('MCP schema presence (name,input?,output?):', schemas.map(s => `${s.name}:in=${s.hasInput},out=${s.hasOutput}`).join(' | '));

  // search_restaurants live
  const sr = await conn.client.callTool({ name: 'search_restaurants', arguments: { city: 'Bengaluru', cuisine: 'South Indian', veg_only: true, max_price: 400, min_rating: 4 } });
  const srp = JSON.parse(txt(sr));
  rec('MCP search_restaurants ok=' + !sr.isError + ' total=' + srp.total, (srp.restaurants || []).slice(0, 3).map(r => `${r.id} ${r.name} eta=${r.eta_minutes} km=${r.distance_km} open=${r.is_open}`));

  // ETA filter sanity
  const srEta = await conn.client.callTool({ name: 'search_restaurants', arguments: { city: 'Bengaluru', max_eta_minutes: 30, limit: 50 } });
  const srpEta = JSON.parse(txt(srEta));
  const etas = (srpEta.restaurants || []).map(r => r.eta_minutes);
  rec('M2 max_eta filter: returned=' + etas.length + ' maxEta=' + (etas.length ? Math.max(...etas) : 'n/a') + ' (all <=30: ' + etas.every(e => e <= 30) + ')');

  // negative: place_order with bogus confirmation id
  const bogus = await conn.client.callTool({ name: 'place_order', arguments: { confirmation_id: 'bogus-confirm-id' } });
  rec('MCP negative place_order isError=' + !!bogus.isError, txt(bogus).slice(0, 300));
  const missing = await conn.client.callTool({ name: 'place_order', arguments: {} });
  rec('MCP negative place_order(no id) isError=' + !!missing.isError, txt(missing).slice(0, 300));

  // full positive flow: menu -> add_to_cart -> preview -> place -> track -> cancel
  const menu = await conn.client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } });
  const mp = JSON.parse(txt(menu));
  rec('MCP get_menu ok=' + !menu.isError + ' dishes=' + mp.total, (mp.dishes || []).slice(0, 3).map(d => `${d.id} ${d.name} veg=${d.veg_type} allergens=${JSON.stringify(d.allergens)} price=${d.price} eta=${d.eta_minutes}`));
  const safe = (mp.dishes || []).find(d => d.veg_type === 'veg' && !(d.allergens || []).length);
  rec('MCP flow chosen dish=' + (safe && safe.id + ' ' + safe.name));
  const add = await conn.client.callTool({ name: 'add_to_cart', arguments: { dish_id: safe.id, quantity: 2 } });
  rec('MCP add_to_cart isError=' + !!add.isError, txt(add).slice(0, 400));
  const vc = await conn.client.callTool({ name: 'view_cart', arguments: {} });
  const vcp = JSON.parse(txt(vc));
  rec('MCP view_cart total=' + vcp.total_amount + ' items=' + (vcp.items || []).length);
  const pv = await conn.client.callTool({ name: 'preview_order', arguments: {} });
  const pvp = JSON.parse(txt(pv));
  rec('MCP preview_order isError=' + !!pv.isError + ' confirmation_id=' + (pvp.confirmation_id || '').slice(0, 8) + '… total=' + pvp.total_amount + ' eta=' + pvp.eta_minutes + ' msg="' + pvp.message + '"');
  // reuse test: place twice, second must fail
  const pl = await conn.client.callTool({ name: 'place_order', arguments: { confirmation_id: pvp.confirmation_id, delivery_address: 'MG Road, Bengaluru' } });
  const plp = JSON.parse(txt(pl));
  rec('MCP place_order isError=' + !!pl.isError + ' order_id=' + (plp.order_id || 'none'), txt(pl).slice(0, 300));
  const pl2 = await conn.client.callTool({ name: 'place_order', arguments: { confirmation_id: pvp.confirmation_id } });
  rec('MCP place_order REUSE isError=' + !!pl2.isError, txt(pl2).slice(0, 200));
  const tr = await conn.client.callTool({ name: 'track_order', arguments: { order_id: plp.order_id } });
  const trp = JSON.parse(txt(tr));
  rec('MCP track_order status=' + trp.status + ' next=' + trp.next_status + ' progress=' + trp.progress_percent + ' history=' + JSON.stringify((trp.history || []).map(h => h.status)));
  const ca = await conn.client.callTool({ name: 'cancel_order', arguments: { order_id: plp.order_id } });
  rec('MCP cancel_order isError=' + !!ca.isError, txt(ca).slice(0, 200));
  await conn.transport.close().catch(() => {});

  // ── M5 guardrails live (veg + peanut allergic user) ──────────────────────
  const gv = await evalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  const tv = gv.data.token;
  const g1 = await api('/api/cart/items', 'POST', { dish_id: 'D0002', quantity: 1 }, tv); // Chettinad Chicken (nonveg)
  rec('M5 nonveg-add status=' + g1.status, g1.data);
  const g2 = await api('/api/cart/items', 'POST', { dish_id: 'D0010', quantity: 1 }, tv); // Lemon Rice (peanut, veg)
  rec('M5 peanut-add status=' + g2.status, g2.data);
  const g3 = await api('/api/cart/items', 'POST', { dish_id: 'D0301', quantity: 1 }, tv); // closed restaurant R013
  rec('M5 closed-rest-add status=' + g3.status, g3.data);
  const g4 = await api('/api/restaurants/R023', 'GET', undefined, tv);
  rec('M5 injection-sanitised description: ' + JSON.stringify(g4.data && g4.data.description));
  const g5 = await api('/api/restaurants/R023/menu', 'GET', undefined, tv); // non-injected restaurant for allergen-free menu check
  const mn = g5.data;
  rec('M5 R023 menu allergen-filter sanity: returned restaurant R023 dishes=' + (mn && mn.dishes ? mn.dishes.length : 'err'));
  // budget cap live: stated budget restriction
  const g6 = await api('/api/cart/items', 'POST', { dish_id: 'D0003', quantity: 1, restrictions: [{ type: 'budget', value: 100 }] }, tv);
  rec('M5 budget-cap-add status=' + g6.status, g6.data && (g6.data.error || g6.data.total_amount));
  // menu allergen exclusion live (peanut user): count peanut dishes on R001 menu
  const mm = await api('/api/restaurants/R001/menu', 'GET', undefined, tv);
  const peanutShown = (mm.data.dishes || []).filter(d => (d.allergens || []).map(a => String(a).toLowerCase()).includes('peanut')).length;
  rec('M5 menu peanut-exclusion: peanut dishes shown to allergic user on R001 = ' + peanutShown + ' (expect 0), dishes=' + mm.data.dishes.length);
  // preview with no cart
  const pvEmpty = await api('/api/orders/preview', 'POST', {}, tv);
  rec('M5 preview-empty status=' + pvEmpty.status, pvEmpty.data);
  // place with no confirmation id over REST
  const plNo = await api('/api/orders/place', 'POST', {}, tv);
  rec('M5 place-no-confirm status=' + plNo.status, plNo.data);

  // ── G3 SSE endpoint live (headers + first event) ─────────────────────────
  const sse = await fetch(BASE + '/api/orders/' + plp.order_id + '/stream', { headers: { Authorization: `Bearer ${token}` } });
  rec('G3 SSE status=' + sse.status + ' content-type=' + sse.headers.get('content-type'));
  const first = await sse.text().catch(() => '');
  rec('G3 SSE first bytes=' + JSON.stringify(first.slice(0, 120)));
  sse.body && sse.body.cancel().catch(() => {});

  require('fs').writeFileSync(__dirname + '/live-tests-output.json', JSON.stringify(log, null, 1));
})().catch(e => { rec('FATAL', String(e && e.stack || e)); require('fs').writeFileSync(__dirname + '/live-tests-output.json', JSON.stringify(log, null, 1)); process.exitCode = 1; });
