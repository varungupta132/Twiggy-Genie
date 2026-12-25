/** Wall-time probe for the Genie agent. Usage: node tests/time-chat.js "message" */
const BASE = 'http://localhost:3001';
(async () => {
  const msg = process.argv[2] || 'suggest one veg dish';
  const tok = (await (await fetch(BASE + '/api/eval/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }) })).json()).token;
  const c0 = Date.now();
  const r = await fetch(BASE + '/api/genie/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
    body: JSON.stringify({ message: msg })
  });
  const data = await r.json().catch(() => ({}));
  const ms = Date.now() - c0;
  const tools = (data.toolCalls || []).map(t => t.tool).join(',');
  console.log(`chat_probe http=${r.status} ms=${ms} tools=${tools || 'none'} reply=${(data.reply || data.error || '').slice(0, 100).replace(/\n/g, ' ')}`);
})();
