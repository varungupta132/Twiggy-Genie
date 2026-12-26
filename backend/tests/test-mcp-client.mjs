// Real MCP client (validates output schemas) against every tool. Needs the server on :3001.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const B = 'http://localhost:3001';
const { token } = await (await fetch(B + '/api/eval/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ diet: 'veg', city: 'Bengaluru' }) })).json();
const c = new Client({ name: 'test', version: '1' });
await c.connect(new StreamableHTTPClientTransport(new URL(B + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
await c.listTools();
let failed = 0;
async function run(name, args = {}, expectError = false) {
  try { const r = await c.callTool({ name, arguments: args }); const ok = !!r.isError === expectError; if (!ok) failed++; console.log(ok ? 'PASS' : 'FAIL', name); return r.structuredContent; }
  catch (e) { failed++; console.log('FAIL', name, e.message.slice(0, 100)); }
}
await run('search_restaurants', { max_price: 300 });
await run('get_menu', { restaurant_id: 'R001', dish_query: 'idli' });
await run('add_to_cart', { dish_id: 'D0001' });
await run('view_cart');
await run('add_to_cart', { dish_id: 'D0001', quantity: 0 });
await run('add_to_cart', { dish_id: 'D0001' });
const p = await run('preview_order');
const o = await run('place_order', { confirmation_id: p?.confirmation_id });
await run('track_order', { order_id: o?.order_id });
await run('cancel_order', { order_id: o?.order_id });
await run('add_to_cart', { dish_id: 'D0301' }, true);
process.exit(failed ? 1 : 0);
