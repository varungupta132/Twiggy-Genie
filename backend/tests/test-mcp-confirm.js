/**
 * M3 tests: /mcp auth, typed schemas, confirmation-id failure matrix.
 * Also covers M5 guardrail failures surfaced through MCP tools and stated
 * restrictions flowing through add_to_cart.
 * Optional: EXPIRY_CHECK=1 also runs the expired-id case (needs backend
 * started with CONFIRM_TTL_MIN=1; waits 65s).
 */
const BASE = 'http://localhost:3001';

let pass = 0, fail = 0;
const ok = l => { pass++; console.log('  ✅ ' + l); };
const bad = l => { fail++; console.log('  ❌ ' + l); };

async function post(p, b, t) {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(b) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function get(p, t) { const r = await fetch(BASE + p, { headers: t ? { Authorization: `Bearer ${t}` } : {} }); return { status: r.status, data: await r.json().catch(() => ({})) }; }
async function del(p, t) { return fetch(BASE + p, { method: 'DELETE', headers: t ? { Authorization: `Bearer ${t}` } : {} }); }
const tok = async p => (await post('/api/eval/token', p)).data.token;

async function mcpRaw(method, body, token) {
  const r = await fetch(BASE + '/mcp', {
    method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await r.text();
  let payload = null;
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    try { const j = JSON.parse(line.slice(6)); if (j.result !== undefined || j.error !== undefined) payload = j; } catch {}
  }
  if (!payload) { try { payload = JSON.parse(text); } catch {} }
  return { status: r.status, json: payload, text };
}
const mcpList = t => mcpRaw('POST', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, t);
async function mcpCall(name, args, t) {
  const r = await mcpRaw('POST', { jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name, arguments: args } }, t);
  const content = r.json?.result?.content;
  const structured = r.json?.result?.structuredContent;
  const txt = Array.isArray(content) ? (content.find(p => p.type === 'text')?.text ?? null) : null;
  let parsed = null;
  try { parsed = txt ? JSON.parse(txt) : (structured ?? null); } catch { parsed = structured ?? null; }
  return { status: r.status, isError: r.json?.result?.isError === true, parsed, structured };
}

(async () => {
  const t = await tok({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });

  (await mcpRaw('POST', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, null)).status === 401
    ? ok('/mcp without token → 401') : bad('/mcp 401');
  (await mcpRaw('POST', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, 'not-a-jwt')).status === 401
    ? ok('/mcp invalid token → 401') : bad('/mcp invalid 401');

  const list = await mcpList(t);
  const tools = list.json?.result?.tools || [];
  const names = tools.map(x => x.name);
  const REQUIRED = ['search_restaurants','get_menu','add_to_cart','view_cart','preview_order','place_order','track_order','cancel_order'];
  REQUIRED.every(n => names.includes(n)) && names.length === 8
    ? ok('tools/list → exactly the 8 required tool names') : bad('tool names: ' + names.join(','));
  tools.every(x => x.inputSchema && Object.keys(x.inputSchema.properties || {}).length >= 0)
    ? ok('every tool declares a typed input schema') : bad('input schemas missing');
  const withOut = tools.filter(x => x.outputSchema && Object.keys(x.outputSchema.properties || {}).length > 0);
  withOut.length === 8 ? ok('all 8 tools declare typed output schemas') : bad('output schemas on ' + withOut.length + '/8');
  const placeProps = tools.find(x => x.name === 'place_order')?.outputSchema?.properties || {};
  ['order_id','status','total_amount'].every(k => placeProps[k]) ? ok('place_order output schema typed') : bad('place output schema');

  const sr = await mcpCall('search_restaurants', { city: 'Bengaluru', limit: 3 }, t);
  sr.parsed?.restaurants?.length > 0 ? ok('search_restaurants structured output works') : bad('structured search');

  await del('/api/cart', t);
  const dietVeg = await tok({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 5000 });
  const gd = await mcpCall('add_to_cart', { dish_id: 'D0002', quantity: 1 }, dietVeg);
  gd.isError && /diet/i.test(JSON.stringify(gd.parsed)) ? ok('MCP diet block (veg × nonveg) → typed error') : bad('MCP diet block');

  const allergTok = await tok({ diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru', budget: 5000 });
  const ga = await mcpCall('add_to_cart', { dish_id: 'D0010', quantity: 1 }, allergTok);
  ga.isError && /allergen/i.test(JSON.stringify(ga.parsed)) ? ok('MCP allergen block → typed error') : bad('MCP allergen block');

  const jainTok = await tok({ diet: 'jain', allergens: [], city: 'Bengaluru', budget: 5000 });
  const gj = await mcpCall('add_to_cart', { dish_id: 'D0001', quantity: 1 }, jainTok);
  gj.isError && /jain/i.test(JSON.stringify(gj.parsed)) ? ok('MCP jain block → typed error') : bad('MCP jain block');

  const eggTok = await tok({ diet: 'eggetarian', allergens: ['egg'], city: 'Bengaluru', budget: 5000 });
  const ge = await mcpCall('add_to_cart', { dish_id: 'D0056', quantity: 1 }, eggTok);
  ge.isError ? ok('MCP egg-allergen block → typed error') : bad('MCP egg block');

  const closedG = await mcpCall('add_to_cart', { dish_id: 'D0301', quantity: 1 }, t);
  closedG.isError && /closed/i.test(JSON.stringify(closedG.parsed)) ? ok('MCP closed-restaurant block → typed error') : bad('MCP closed block');

  const statedTok = await tok({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 5000 });
  await del('/api/cart', statedTok);
  await mcpCall('add_to_cart', { dish_id: 'D0001', quantity: 1, restrictions: [{ type: 'budget', value: 300 }] }, statedTok);
  const gs2 = await mcpCall('add_to_cart', { dish_id: 'D0001', quantity: 2, restrictions: [{ type: 'budget', value: 300 }] }, statedTok);
  gs2.isError && /budget/i.test(JSON.stringify(gs2.parsed)) ? ok('stated budget restriction enforced via MCP (686 > 300)') : bad('stated budget via MCP');

  const soyTok = await tok({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 5000 });
  await del('/api/cart', soyTok);
  const gsoy = await mcpCall('add_to_cart', { dish_id: 'D0051', quantity: 1, restrictions: [{ type: 'allergen', value: 'soy' }] }, soyTok);
  gsoy.isError && /allergen/i.test(JSON.stringify(gsoy.parsed)) ? ok('stated allergen restriction enforced via MCP') : bad('stated allergen via MCP');

  const qtyTok = await tok({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 5000 });
  await del('/api/cart', qtyTok);
  const q1 = await mcpCall('add_to_cart', { dish_id: 'D0001', quantity: 2 }, qtyTok);
  q1.parsed?.total_amount === 686 ? ok('add_to_cart absolute quantity ×2 → ₹686') : bad('qty set: ' + JSON.stringify(q1.parsed).slice(0,120));
  await mcpCall('add_to_cart', { dish_id: 'D0001', quantity: 0 }, qtyTok);
  (await get('/api/cart', qtyTok)).data.item_count === 0 ? ok('add_to_cart quantity 0 removes dish') : bad('qty remove');

  const ordTok = await tok({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 5000 });
  await del('/api/cart', ordTok);
  await post('/api/cart/items', { dish_id: 'D0001', quantity: 1 }, ordTok);

  const m1 = await mcpCall('place_order', {}, ordTok);
  m1.isError ? ok('place_order missing id → typed error') : bad('missing id');
  const m2 = await mcpCall('place_order', { confirmation_id: '00000000-0000-0000-0000-000000000000' }, ordTok);
  m2.isError && /invalid/i.test(JSON.stringify(m2.parsed)) ? ok('place_order fake id → typed error') : bad('fake id');

  const pv = await mcpCall('preview_order', {}, ordTok);
  const cid = pv.parsed?.confirmation_id;
  pv.parsed?.items?.length === 1 && typeof pv.parsed.eta_minutes === 'number' && typeof pv.parsed.high_value === 'boolean'
    ? ok('preview_order typed output: items + eta_minutes + high_value') : bad('preview typed output');

  const otherTok = await tok({ diet: 'veg', allergens: [], city: 'Pune', budget: 5000 });
  const cross = await mcpCall('place_order', { confirmation_id: cid }, otherTok);
  cross.isError ? ok('place_order other-user id → typed error') : bad('cross-user id');

  await mcpCall('add_to_cart', { dish_id: 'D0001', quantity: 2 }, ordTok);
  const changed = await mcpCall('place_order', { confirmation_id: cid }, ordTok);
  changed.isError && /cart changed/i.test(JSON.stringify(changed.parsed)) ? ok('place_order after cart change → typed error (cart_changed)') : bad('cart change guard');

  const pv2 = await mcpCall('preview_order', {}, ordTok);
  const cid2 = pv2.parsed.confirmation_id;
  const p1 = await mcpCall('place_order', { confirmation_id: cid2 }, ordTok);
  !p1.isError && p1.parsed.order_id ? ok('place_order valid id → order created') : bad('valid place');
  const p2 = await mcpCall('place_order', { confirmation_id: cid2 }, ordTok);
  p2.isError && /used/i.test(JSON.stringify(p2.parsed)) ? ok('reused id → typed error') : bad('reuse guard');

  const hvTok = await tok({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 9000 });
  await del('/api/cart', hvTok);
  await post('/api/cart/items', { dish_id: 'D0001', quantity: 9 }, hvTok);
  const hpv = await mcpCall('preview_order', {}, hvTok);
  hpv.parsed.high_value === true && hpv.parsed.requires_high_value_confirm === true && !!hpv.parsed.budget_warning
    ? ok('preview flags high-value (>₹2000) + budget_warning') : bad('high-value preview flags');
  const hNo = await mcpCall('place_order', { confirmation_id: hpv.parsed.confirmation_id }, hvTok);
  hNo.isError && /high-value/i.test(JSON.stringify(hNo.parsed)) ? ok('place_order without confirm_high_value → typed error') : bad('hv gate');
  const hYes = await mcpCall('place_order', { confirmation_id: hpv.parsed.confirmation_id, confirm_high_value: true }, hvTok);
  !hYes.isError && hYes.parsed.order_id ? ok('place_order with confirm_high_value=true → order created') : bad('hv confirm place');

  const tr = await mcpCall('track_order', { order_id: hYes.parsed.order_id }, hvTok);
  tr.parsed?.status === 'PLACED' && typeof tr.parsed.progress_percent === 'number' ? ok('track_order typed output') : bad('track typed');
  const cn = await mcpCall('cancel_order', { order_id: hYes.parsed.order_id }, hvTok);
  !cn.isError && cn.parsed.status === 'CANCELLED' ? ok('cancel_order typed output → CANCELLED') : bad('cancel typed');

  if (process.env.EXPIRY_CHECK === '1') {
    const eTok = await tok({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 5000 });
    await del('/api/cart', eTok);
    await post('/api/cart/items', { dish_id: 'D0001', quantity: 1 }, eTok);
    const epv = await mcpCall('preview_order', {}, eTok);
    console.log('  … waiting 65s for confirmation expiry');
    await new Promise(r => setTimeout(r, 65000));
    const epl = await mcpCall('place_order', { confirmation_id: epv.parsed.confirmation_id }, eTok);
    epl.isError && /expired/i.test(JSON.stringify(epl.parsed)) ? ok('expired id → typed error') : bad('expiry guard');
  } else {
    console.log('  ⏭️  expiry case deferred to dedicated run (start backend with CONFIRM_TTL_MIN=1 and EXPIRY_CHECK=1)');
  }

  console.log('\n  M3/M5-surface passed=' + pass + ' failed=' + fail + '\n');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
