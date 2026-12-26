'use strict';
// Minimal supplemental live-test: G3 SSE first event, budget >2000 path, model names check
const { createRequire } = require('module');
const req = createRequire('c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie/backend/package.json');
const { Client } = req('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = req('@modelcontextprotocol/sdk/client/streamableHttp.js');

const BASE = 'http://localhost:3001';
const L = [];
const log = (...a) => { const s = a.join(' '); L.push(s); process.stdout.write(s + '\n'); };

async function api(p, method, body, token) {
  const r = await fetch(BASE + p, {
    method: method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  let data = null; try { data = await r.json(); } catch {}
  return { status: r.status, data };
}

async function evalToken(profile) {
  const r = await api('/api/eval/token', 'POST', profile);
  return r.data.token;
}

(async () => {
  // 1. budget > 2000 warning path
  const tk = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 3000 });
  // find a dish that costs ~300+ from R001 (D0014 Chettinad Chicken Special = 343)
  // add 7 of them to push over 2000
  const add7 = await api('/api/cart/items', 'POST', { dish_id: 'D0014', quantity: 7 }, tk);
  log('budget-add x7 status=' + add7.status + ' total=' + (add7.data && add7.data.total_amount));
  const pv = await api('/api/orders/preview', 'POST', {}, tk);
  log('preview high_value=' + (pv.data && pv.data.high_value) + ' total=' + (pv.data && pv.data.total_amount) + ' req_confirm=' + (pv.data && pv.data.requires_high_value_confirm));
  log('preview budget_warning=' + JSON.stringify(pv.data && pv.data.budget_warning));
  // try place without confirm_high_value=true
  const pl1 = await api('/api/orders/place', 'POST', { confirmation_id: pv.data.confirmation_id }, tk);
  log('place-no-hv-flag status=' + pl1.status + ' guardrail=' + (pl1.data && pl1.data.guardrail));
  // place with confirm_high_value=true
  const pl2 = await api('/api/orders/place', 'POST', { confirmation_id: pv.data.confirmation_id, confirm_high_value: true, delivery_address: 'MG Road, Bengaluru' }, tk);
  log('place-with-hv-flag status=' + pl2.status + ' order_id=' + (pl2.data && pl2.data.order_id));

  // 2. G3 SSE: subscribe and read first data event
  if (pl2.data && pl2.data.order_id) {
    const oid = pl2.data.order_id;
    const sse = await fetch(BASE + '/api/orders/' + oid + '/stream', {
      headers: { Authorization: `Bearer ${tk}` }
    });
    log('G3 SSE status=' + sse.status + ' ct=' + sse.headers.get('content-type'));
    // Read up to ~300 bytes
    const reader = sse.body.getReader();
    const { value } = await Promise.race([
      reader.read(),
      new Promise(resolve => setTimeout(() => resolve({ value: new Uint8Array(), done: true }), 2000))
    ]);
    const text = value ? new TextDecoder().decode(value) : '';
    log('G3 SSE first chunk=' + JSON.stringify(text.slice(0, 200)));
    reader.cancel().catch(() => {});
  }

  // 3. closed-restaurant via MCP place_order attempt
  // use R013 dish D0301, eval token Bengaluru veg
  const tk2 = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 2000 });
  const closedAdd = await api('/api/cart/items', 'POST', { dish_id: 'D0301', quantity: 1 }, tk2);
  log('closed-rest-add status=' + closedAdd.status + ' guardrail=' + (closedAdd.data && closedAdd.data.guardrail));

  // 4. verify model names in env
  const { createRequire: cr2 } = require('module');
  const env = require('fs').readFileSync('c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie/backend/.env', 'utf8');
  const model = env.match(/GEMINI_MODEL=(.+)/)?.[1]?.trim();
  const fb = env.match(/GEMINI_FALLBACK_MODEL=(.+)/)?.[1]?.trim();
  const key = env.match(/GEMINI_API_KEY=(.+)/)?.[1]?.trim();
  log('env GEMINI_MODEL=' + model);
  log('env GEMINI_FALLBACK_MODEL=' + fb);
  log('env GEMINI_API_KEY is placeholder=' + (key === 'your-key-here' ? 'YES' : 'NO, appears real, length=' + (key||'').length));

  // 5. eval script: count intents it covers
  const intents = require('c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie/backend/data/intents.json');
  log('intents total=' + intents.length + ' (evals/run_evals.js iterates all, min 25 per brief)');

  // 6. check RESULTS.md / results.json presence
  const fs = require('fs');
  log('evals/RESULTS.md exists=' + fs.existsSync('c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie/evals/RESULTS.md'));
  log('evals/results.json exists=' + fs.existsSync('c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie/evals/results.json'));

  // 7. git committed files check
  const { execSync } = require('child_process');
  const tracked = execSync('git -C c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie ls-files').toString();
  log('git tracked backend/.env=' + tracked.includes('backend/.env'));
  log('git tracked backend/twiggy.db=' + tracked.includes('twiggy.db'));
  log('git tracked genie-web/dist=' + tracked.includes('genie-web/dist'));
  const firstCommit = execSync('git -C c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie log --reverse --format="%cI" | head').toString().trim().split('\n')[0];
  log('first commit date=' + firstCommit.slice(0,25));

  // 8. scan .env for real secrets in git history
  const gitEnv = execSync('git -C c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie show HEAD:backend/.env.example 2>&1 || true').toString();
  log('git HEAD:backend/.env.example=' + gitEnv.slice(0,120).replace(/\n/g, '|'));

  // 9. ARCHITECTURE.md summary
  const arch = fs.readFileSync('c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie/ARCHITECTURE.md', 'utf8');
  log('ARCHITECTURE.md length=' + arch.length + ' has diagram=' + arch.includes('┌') + ' has data-model=' + /data.?model|table|schema/i.test(arch) + ' has tradeoff=' + /trade.?off|decision/i.test(arch));

  require('fs').writeFileSync('c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie/.agents/tasks/compliance-audit/lt2-out.json', JSON.stringify(L, null, 1));
})().catch(e => { process.stdout.write('FATAL ' + (e && e.stack || e) + '\n'); require('fs').writeFileSync('c:/Users/gupta/Downloads/twiggy-genie-final/twiggy-genie/.agents/tasks/compliance-audit/lt2-out.json', JSON.stringify(L, null, 1)); process.exitCode = 1; });
