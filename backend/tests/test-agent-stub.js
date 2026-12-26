// Agent loop with a fake model (no API key needed). Server must be running on :3001.
const path = require('path');
const id = require.resolve('@google/genai', { paths: [path.join(__dirname, '..')] });
let step = 0;
const fake = class { models = { generateContent: async () => ({ candidates: [{ content: { parts:
  step++ === 0 ? [{ functionCall: { name: 'add_to_cart', args: { dish_id: 'D0001', restrictions: [{ type: 'diet', value: 'jain' }] } } }]
               : [{ text: 'Added it.' }] } }] }) }; };
require.cache[id] = { id, filename: id, loaded: true, exports: { GoogleGenAI: fake } };
process.env.GEMINI_API_KEY = 'fake';
const express = require('express'), app = express();
app.use(express.json()); app.use('/g', require('../src/routes/genie'));
(async () => {
  const B = 'http://localhost:3001', s = app.listen(3999);
  const post = async (u, b, t) => (await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t && { Authorization: `Bearer ${t}` }) }, body: JSON.stringify(b) })).json();
  const { token } = await post(B + '/api/eval/token', { diet: 'veg', city: 'Bengaluru' });
  const out = await post('http://localhost:3999/g/chat', { message: 'add it' }, token);
  const cart = await (await fetch(B + '/api/cart', { headers: { Authorization: `Bearer ${token}` } })).json();
  const ok = cart.item_count === 1 && cart.restrictions.length === 0;
  console.log(ok ? 'PASS' : 'FAIL ' + JSON.stringify(out), '- model-invented restriction ignored');
  s.close(); process.exit(ok ? 0 : 1);
})();
