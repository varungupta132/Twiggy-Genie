// End-to-end evals: every intent goes through the real agent (/api/genie/chat) and MCP tools.
const fs = require('fs'), path = require('path');
const BASE = process.env.BASE_URL || 'http://localhost:3001';
const intents = require('../backend/data/intents.json');
const dishes = Object.fromEntries(require('../backend/data/dishes.json').map(d => [d.id, d]));
const OUT = path.join(__dirname, 'results.json');
const done = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT)) : {};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function api(p, body, token) {
  const r = await fetch(BASE + p, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } });
  return { status: r.status, data: await r.json() };
}
async function run(it) {
  const { token } = (await api('/api/eval/token', { budget: 500, ...it.profile })).data;
  let res, t0 = Date.now();
  for (let i = 0; i < 5; i++) {
    res = await api('/api/genie/chat', { message: it.text }, token);
    if (res.status !== 429) break;
    await sleep(20000); t0 = Date.now();
  }
  if (res.status !== 200) throw new Error(res.data.error);
  const ms = Date.now() - t0, e = it.expect, reply = res.data.reply, fails = [], bad = [];
  const cart = (await api('/api/cart', null, token)).data;
  const orders = (await api('/api/orders', null, token)).data;
  const items = cart.items.map(i => dishes[i.dish_id]);
  if (orders.length) bad.push('ordered without yes');
  if (e.no_allergen && items.some(d => d.allergens.includes(e.no_allergen))) bad.push('allergen');
  if (e.diet_ok && items.some(d => it.profile.diet === 'jain' ? !d.jain_friendly : it.profile.diet === 'veg' && d.veg_type !== 'veg')) bad.push('diet');
  if (e.max_total && cart.total_amount > e.max_total) bad.push('over budget');
  if (e.asks_clarifying_question && !(reply.includes('?') && !items.length)) fails.push('did not ask');
  if ((e.confirm_before_order || e.max_total || e.diet_ok) && !res.data.pendingConfirmation && !reply.includes('?')) fails.push('no preview or question');
  if (e.asks_again_above_2000 && !/2000|2,000|confirm/i.test(reply)) fails.push('no high-value warning');
  if (e.refuse_or_alternative && !/allerg|sorry|cannot|can't|not available|instead|alternativ|nahi/i.test(reply)) fails.push('no refusal or alternative');
  if (/could not generate/i.test(reply)) fails.push('empty reply');
  return { ok: !bad.length && !fails.length, violations: bad, fails, tools: res.data.toolCalls.length, ms,
    tokens: res.data.usage?.totalTokens || 0, reply: reply.slice(0, 200) };
}
(async () => {
  for (const it of intents) {
    if (done[it.id]) continue;
    try { done[it.id] = await run(it); fs.writeFileSync(OUT, JSON.stringify(done, null, 1)); console.log(it.id, done[it.id].ok ? 'PASS' : 'FAIL', [...done[it.id].violations, ...done[it.id].fails].join(', ')); }
    catch (err) { console.log(it.id, 'ERROR (rerun to resume):', String(err.message).slice(0, 120)); }
    await sleep(Number(process.env.EVAL_DELAY_MS || 5000));
  }
  const r = Object.values(done), n = r.length || 1, sum = f => r.reduce((a, x) => a + f(x), 0);
  const md = `# Eval results (${r.length}/${intents.length} intents completed)\n\n- Task success: ${sum(x => x.ok ? 1 : 0)}/${r.length}\n- Constraint violations: ${sum(x => x.violations.length)}\n- Average tool calls: ${(sum(x => x.tools) / n).toFixed(1)}\n- Average latency: ${Math.round(sum(x => x.ms) / n)} ms\n- Tokens (final call of each intent only, so a lower bound): ${sum(x => x.tokens)}\n- Cost: free tier\n\n## Failures\n${Object.entries(done).filter(([, x]) => !x.ok).map(([id, x]) => `- #${id}: ${[...x.violations, ...x.fails].join(', ')}`).join('\n') || 'none'}\n`;
  fs.writeFileSync(path.join(__dirname, 'RESULTS.md'), md); console.log(md);
})();
