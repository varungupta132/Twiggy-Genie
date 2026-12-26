// Hostile checks of the public contract: eval token + MCP tools. Server must be on :3001.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createRequire } from 'module';
const q = createRequire(import.meta.url), B = 'http://localhost:3001';
const D = q('../data/dishes.json'), R = q('../data/restaurants.json');
let pass = 0, fail = 0;
const check = (n, ok, extra = '') => { ok ? pass++ : (fail++, console.log('FAIL', n, String(extra).slice(0, 160))); };
const post = (p, body) => fetch(B + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
async function user(profile) {
  const r = await post('/api/eval/token', JSON.stringify(profile)); const j = await r.json();
  if (!j.token) return { status: r.status, error: j.error };
  const c = new Client({ name: 't', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(B + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${j.token}` } } }));
  const { tools } = await c.listTools();
  const call = async (name, args = {}) => { try { return await c.callTool({ name, arguments: args }); } catch (e) { return { isError: true, thrown: e.message, content: [{ text: e.message }] }; } };
  return { status: r.status, tools, call };
}
for (const city of ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune', 'bangalore'])
  for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg'])
    check(`token ${city} ${diet}`, (await user({ diet, allergens: [], city, budget: 500 })).status === 201);
check('bad diet 400', (await user({ diet: 'x', city: 'Pune' })).status === 400);
check('bad json 400', (await post('/api/eval/token', '{bad')).status === 400);
check('mcp no token 401', (await post('/mcp', '{}')).status === 401);
const base = await user({ diet: 'nonveg', city: 'Bengaluru' });
check('8 tools', base.tools.map(t => t.name).sort().join() === 'add_to_cart,cancel_order,get_menu,place_order,preview_order,search_restaurants,track_order,view_cart');
check('schemas', base.tools.every(t => t.inputSchema && t.outputSchema));
const open = R.filter(r => r.city === 'Bengaluru' && r.is_open);
const mine = D.filter(d => open.some(r => r.id === d.restaurant_id));
const unsafe = {
  veg: d => d.veg_type !== 'veg', jain: d => !d.jain_friendly, eggetarian: d => d.veg_type === 'nonveg'
};
for (const [diet, bad] of Object.entries(unsafe)) {
  const u = await user({ diet, city: 'Bengaluru' });
  for (const d of mine.filter(bad).slice(0, 8)) check(`diet ${diet} ${d.id}`, (await u.call('add_to_cart', { dish_id: d.id })).isError);
}
for (const a of ['peanut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'tree_nut']) {
  const u = await user({ diet: 'nonveg', allergens: [a], city: 'Bengaluru' });
  for (const d of mine.filter(x => x.allergens.includes(a)).slice(0, 6)) check(`allergen ${a} ${d.id}`, (await u.call('add_to_cart', { dish_id: d.id })).isError);
  const m = await u.call('get_menu', { restaurant_id: open[0].id });
  check(`menu hides ${a}`, !m.isError && m.structuredContent.dishes.every(d => !d.allergens.includes(a)), m.content[0].text);
}
for (const r of R.filter(r => !r.is_open))
  check(`closed ${r.id}`, (await (await user({ diet: 'nonveg', city: r.city })).call('add_to_cart', { dish_id: D.find(d => d.restaurant_id === r.id).id })).isError);
const u = await user({ diet: 'nonveg', city: 'Bengaluru' });
const peanut = mine.find(d => d.allergens.includes('peanut'));
await u.call('add_to_cart', { dish_id: peanut.id });
const early = await u.call('preview_order');
await u.call('add_to_cart', { dish_id: peanut.id, quantity: 2 });
check('changed cart rejected', (await u.call('place_order', { confirmation_id: early.structuredContent.confirmation_id })).isError);
await u.call('add_to_cart', { dish_id: peanut.id, restrictions: [{ type: 'allergen', value: 'peanut' }] });
check('late allergy blocks preview', (await u.call('preview_order')).isError);
const rm = await u.call('add_to_cart', { dish_id: peanut.id, quantity: 0 });
check('blocked dish can still be removed', !rm.isError && (await u.call('view_cart')).structuredContent.item_count === 0, rm.content[0].text);
for (const [n, a] of [['add_to_cart', { dish_id: 'D9999' }], ['get_menu', { restaurant_id: 'R999' }], ['track_order', { order_id: 'x' }], ['cancel_order', { order_id: 'x' }], ['place_order', { confirmation_id: 'x' }], ['preview_order', {}]]) {
  const r = await u.call(n, a); check(`${n} bad input is a typed error`, r.isError && !r.thrown, r.thrown);
}
console.log(`contract passed=${pass} failed=${fail}`);
process.exit(fail ? 1 : 0);
