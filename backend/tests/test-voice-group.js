// Hindi confirmation and safety words, plus group checkout guardrails. Server on :3001.
const g = require('../src/routes/genie');
let fail = 0; const check = (n, ok) => { if (!ok) fail++; console.log(ok ? 'PASS' : 'FAIL', n); };
(async () => {
  for (const m of ['yes', 'हाँ', 'ऑर्डर कर दो', 'ठीक है ऑर्डर कर दो']) check('yes: ' + m, g._isYes(m));
  for (const m of ['नहीं', 'मत करो ऑर्डर', 'कुछ स्पाइसी ऑर्डर कर दो']) check('not yes: ' + m, !g._isYes(m));
  check('hindi allergy', g._extractStatedRestrictions('मुझे मूंगफली से एलर्जी है').some(r => r.value === 'peanut'));
  check('hindi budget', g._extractStatedRestrictions('पिज़्ज़ा अंदर 300').some(r => r.value === 300));
  const B = 'http://localhost:3001';
  const post = async (u, b, t) => (await fetch(B + u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(t && { Authorization: `Bearer ${t}` }) }, body: JSON.stringify(b) })).json();
  const { token } = await post('/api/eval/token', { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
  const s = await post('/api/group/create', {}, token);
  await post(`/api/group/${s.session_id}/add`, { dish_id: 'D0010' }, token);
  const out = await post(`/api/group/${s.session_id}/checkout`, {}, token);
  check('group checkout blocks allergen dish', out.items_merged === 0 && out.rejected?.length === 1);
  process.exit(fail ? 1 : 0);
})();
