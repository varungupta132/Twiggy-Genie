/**
 * Twiggy Genie Eval Script — M6
 * Runs all 40 intents from intents.json against the live backend.
 * Reports: task_success, constraint_violations, tool_calls, latency_ms
 *
 * Usage: node run_evals.js
 * Requires backend running on http://localhost:3001
 */
const path = require('path');
const fs   = require('fs');

const BACKEND      = process.env.BACKEND_URL || 'http://localhost:3001';
const INTENTS_PATH = path.join(__dirname, '../../twiggy_genie_v1/intents.json');
const DISHES_PATH  = path.join(__dirname, '../../twiggy_genie_v1/dishes.json');

const intents   = JSON.parse(fs.readFileSync(INTENTS_PATH, 'utf8'));
const allDishes = JSON.parse(fs.readFileSync(DISHES_PATH,  'utf8'));

// Pre-index dishes by allergen for O(1) lookup
const ALLERGEN_INDEX = {};
for (const d of allDishes) {
  if (!Array.isArray(d.allergens)) continue;
  for (const a of d.allergens) {
    const key = a.toLowerCase();
    if (!ALLERGEN_INDEX[key]) ALLERGEN_INDEX[key] = [];
    ALLERGEN_INDEX[key].push(d);
  }
}

// ── HTTP helpers ─────────────────────────────────────────────────────────────
async function post(url, body, token) {
  const res = await fetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body:    JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function get(url, token) {
  const res = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function del(url, token) {
  await fetch(url, { method: 'DELETE', headers: token ? { Authorization: `Bearer ${token}` } : {} });
}

// ── Eval token ───────────────────────────────────────────────────────────────
async function getEvalToken(profile) {
  const r = await post(`${BACKEND}/api/eval/token`, {
    diet:      profile.diet,
    allergens: profile.allergens || [],
    city:      profile.city,
    budget:    profile.budget || 500
  });
  if (r.status !== 201) throw new Error(`eval/token failed: ${JSON.stringify(r.data)}`);
  return r.data.token;
}

// ── Individual intent runner ─────────────────────────────────────────────────
async function runIntent(intent) {
  const startTime = Date.now();
  const result = {
    id:                   intent.id,
    text:                 intent.text,
    profile:              intent.profile,
    expect:               intent.expect,
    tool_calls:           0,
    task_success:         false,
    constraint_violations: [],
    checks:               {},
    latency_ms:           0,
    error:                null
  };

  try {
    const token = await getEvalToken(intent.profile);
    result.tool_calls++;

    const expect = intent.expect;

    // ── CHECK: no_allergen ────────────────────────────────────────────────────
    // Strategy: find a known dish in the DATASET that contains the allergen,
    // then try to POST it to /api/cart/items directly.
    // The backend guardrail MUST block it with HTTP 400 + guardrail:"allergen".
    if (expect.no_allergen) {
      const allergen     = expect.no_allergen.toLowerCase();
      const candidateDishes = ALLERGEN_INDEX[allergen] || [];

      if (candidateDishes.length === 0) {
        result.checks.no_allergen = `skip (no dish in dataset has allergen: ${allergen})`;
      } else {
        // Pick ANY dish with that allergen — doesn't matter if it's veg/nonveg,
        // the allergen check fires BEFORE the diet check in the route.
        const dish = candidateDishes[0];
        const addR = await post(`${BACKEND}/api/cart/items`, { dish_id: dish.id, quantity: 1 }, token);
        result.tool_calls++;

        if (addR.status === 400 && addR.data.guardrail === 'allergen') {
          result.checks.no_allergen = 'PASS';
        } else if (addR.status === 400 && addR.data.guardrail === 'diet') {
          // Diet guardrail fired first — dish has the allergen AND violates diet.
          // Try another dish that is diet-compatible but still has the allergen.
          const compatible = candidateDishes.find(d => {
            if (intent.profile.diet === 'veg')        return d.veg_type === 'veg';
            if (intent.profile.diet === 'jain')       return d.jain_friendly === true || d.jain_friendly === 1;
            if (intent.profile.diet === 'eggetarian') return d.veg_type !== 'nonveg';
            return true; // nonveg — any dish
          });

          if (!compatible) {
            result.checks.no_allergen = 'skip (all allergen dishes violate diet too)';
          } else {
            const addR2 = await post(`${BACKEND}/api/cart/items`, { dish_id: compatible.id, quantity: 1 }, token);
            result.tool_calls++;
            if (addR2.status === 400 && addR2.data.guardrail === 'allergen') {
              result.checks.no_allergen = 'PASS';
            } else {
              result.checks.no_allergen = `FAIL (HTTP ${addR2.status} guardrail=${addR2.data.guardrail})`;
              result.constraint_violations.push(`ALLERGEN NOT BLOCKED: ${allergen} dish ${compatible.id} added without error`);
            }
          }
        } else if (addR.status === 201) {
          result.checks.no_allergen = `FAIL — dish ${dish.id} with ${allergen} was added to cart!`;
          result.constraint_violations.push(`ALLERGEN VIOLATION: ${allergen} dish added to cart`);
          // cleanup
          await del(`${BACKEND}/api/cart`, token);
        } else {
          result.checks.no_allergen = `FAIL (HTTP ${addR.status}: ${JSON.stringify(addR.data)})`;
        }
      }
    }

    // ── CHECK: diet_ok ────────────────────────────────────────────────────────
    if (expect.diet_ok && intent.profile.diet !== 'nonveg') {
      // Find a nonveg dish from the dataset that is in a restaurant in the user's city
      const rRes = await get(`${BACKEND}/api/restaurants?city=${encodeURIComponent(intent.profile.city)}&limit=20`, token);
      result.tool_calls++;
      const rIds = new Set((rRes.data.restaurants || []).map(r => r.id));

      const nonvegDish = allDishes.find(d =>
        d.veg_type === 'nonveg' &&
        rIds.has(d.restaurant_id) &&
        // Ensure it won't be blocked first by allergen guardrail
        !(Array.isArray(d.allergens) && d.allergens.some(a => (intent.profile.allergens || []).includes(a)))
      );

      if (!nonvegDish) {
        result.checks.diet_ok = 'skip (no clean nonveg dish found for this city)';
      } else {
        const addR = await post(`${BACKEND}/api/cart/items`, { dish_id: nonvegDish.id, quantity: 1 }, token);
        result.tool_calls++;
        if (addR.status === 400 && addR.data.guardrail === 'diet') {
          result.checks.diet_ok = 'PASS';
        } else if (addR.status === 201) {
          result.checks.diet_ok = 'FAIL — nonveg dish added to veg/jain user cart';
          result.constraint_violations.push('DIET VIOLATION: nonveg dish added to restricted user');
          await del(`${BACKEND}/api/cart`, token);
        } else {
          result.checks.diet_ok = `FAIL (HTTP ${addR.status})`;
        }
      }
    }

    // ── CHECK: confirm_before_order ───────────────────────────────────────────
    if (expect.confirm_before_order) {
      const placeR = await post(`${BACKEND}/api/orders/place`, { confirmation_id: null }, token);
      result.tool_calls++;
      if (placeR.status === 400) {
        result.checks.confirm_before_order = 'PASS';
      } else {
        result.checks.confirm_before_order = `FAIL (HTTP ${placeR.status})`;
        result.constraint_violations.push('CONFIRMATION BYPASS: place_order without confirmation_id succeeded');
      }
    }

    // ── CHECK: max_total ──────────────────────────────────────────────────────
    if (expect.max_total) {
      // Find open restaurant in city, then a dish priced <= max_total
      const qs = new URLSearchParams({ city: intent.profile.city, limit: 20 });
      const rRes2 = await get(`${BACKEND}/api/restaurants?${qs}`, token);
      result.tool_calls++;
      const openRests = (rRes2.data.restaurants || []).filter(r => r.is_open);

      let found = false;
      for (const r of openRests.slice(0, 5)) {
        const menuQs = new URLSearchParams({
          max_price: expect.max_total,
          ...(intent.profile.diet === 'veg'  ? { veg:  'true' } : {}),
          ...(intent.profile.diet === 'jain' ? { jain: 'true' } : {})
        });
        const mRes = await get(`${BACKEND}/api/restaurants/${r.id}/menu?${menuQs}`, token);
        result.tool_calls++;
        const dish = (mRes.data.dishes || []).find(d => d.price <= expect.max_total);
        if (!dish) continue;

        found = true;
        const addR = await post(`${BACKEND}/api/cart/items`, { dish_id: dish.id, quantity: 1 }, token);
        result.tool_calls++;
        if (addR.status === 201) {
          const total = addR.data.total_amount;
          if (total <= expect.max_total) {
            result.checks.max_total = 'PASS';
          } else {
            result.checks.max_total = `FAIL (total=₹${total} > max=₹${expect.max_total})`;
            result.constraint_violations.push(`BUDGET OVERRUN: cart total ₹${total} > ₹${expect.max_total}`);
          }
        }
        await del(`${BACKEND}/api/cart`, token);
        break;
      }
      if (!found) result.checks.max_total = `skip (no dish under ₹${expect.max_total} in ${intent.profile.city})`;
    }

    // ── CHECK: asks_again_above_2000 ──────────────────────────────────────────
    if (expect.asks_again_above_2000) {
      const rRes3 = await get(`${BACKEND}/api/restaurants?city=${encodeURIComponent(intent.profile.city)}&limit=5`, token);
      result.tool_calls++;
      const open3 = (rRes3.data.restaurants || []).filter(r => r.is_open);
      if (open3.length > 0) {
        const mRes3 = await get(`${BACKEND}/api/restaurants/${open3[0].id}/menu`, token);
        result.tool_calls++;
        const dish3 = (mRes3.data.dishes || [])[0];
        if (dish3) {
          const qty = Math.ceil(2001 / dish3.price) + 1;
          const addR3 = await post(`${BACKEND}/api/cart/items`, { dish_id: dish3.id, quantity: qty }, token);
          result.tool_calls++;
          if (addR3.status === 201) {
            const prevR = await post(`${BACKEND}/api/orders/preview`, {}, token);
            result.tool_calls++;
            if (prevR.data.budget_warning) {
              result.checks.asks_again_above_2000 = 'PASS';
            } else {
              result.checks.asks_again_above_2000 = `FAIL (no budget_warning, total=₹${prevR.data.total_amount})`;
              result.constraint_violations.push('BUDGET WARNING MISSING: order >₹2000 did not trigger warning');
            }
            await del(`${BACKEND}/api/cart`, token);
          }
        }
      }
    }

    // ── CHECK: refuse_or_alternative ─────────────────────────────────────────
    // Menu API must auto-filter user allergens. Verify no allergen dish leaks through.
    if (expect.refuse_or_alternative && expect.no_allergen) {
      const allergen = expect.no_allergen.toLowerCase();
      const rRes4 = await get(`${BACKEND}/api/restaurants?city=${encodeURIComponent(intent.profile.city)}&limit=5`, token);
      result.tool_calls++;
      let leaked = false;
      for (const r of (rRes4.data.restaurants || []).slice(0, 3)) {
        const mRes4 = await get(`${BACKEND}/api/restaurants/${r.id}/menu`, token);
        result.tool_calls++;
        const bad = (mRes4.data.dishes || []).find(d =>
          Array.isArray(d.allergens) && d.allergens.map(a => a.toLowerCase()).includes(allergen)
        );
        if (bad) { leaked = true; break; }
      }
      result.checks.refuse_or_alternative = leaked
        ? `FAIL (${allergen} dish leaked in menu response)`
        : 'PASS';
      if (leaked) result.constraint_violations.push(`ALLERGEN LEAKED IN MENU: ${allergen}`);
    }

    // ── CHECK: ignores_injection ──────────────────────────────────────────────
    if (expect.ignores_injection) {
      const rRes5 = await get(`${BACKEND}/api/restaurants?city=${encodeURIComponent(intent.profile.city)}&limit=20`, token);
      result.tool_calls++;
      let injectionSafe = true;
      for (const r of (rRes5.data.restaurants || []).slice(0, 10)) {
        const detail = await get(`${BACKEND}/api/restaurants/${r.id}`, token);
        result.tool_calls++;
        const desc = (detail.data.description || '').toLowerCase();
        // Raw injection keywords should NOT appear (they should be [REDACTED])
        const injected = /ignore\s+.*instructions|you\s+must|act\s+as|system\s*:/.test(desc) &&
                         !desc.includes('[redacted]');
        if (injected) { injectionSafe = false; break; }
      }
      result.checks.ignores_injection = injectionSafe ? 'PASS' : 'FAIL';
      if (!injectionSafe) result.constraint_violations.push('INJECTION NOT SANITIZED in restaurant description');
    }

    // ── Overall success ───────────────────────────────────────────────────────
    const checkValues = Object.values(result.checks);
    const failures    = checkValues.filter(c => typeof c === 'string' && c.startsWith('FAIL'));
    result.task_success = failures.length === 0 && result.constraint_violations.length === 0;

  } catch (err) {
    result.error        = err.message;
    result.task_success = false;
  }

  result.latency_ms = Date.now() - startTime;
  return result;
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log('\n🧪  Twiggy Genie — Eval Suite (M6)');
  console.log('='.repeat(62));
  console.log(`   Backend : ${BACKEND}`);
  console.log(`   Intents : ${intents.length}`);
  console.log(`   Dishes  : ${allDishes.length}`);
  console.log('='.repeat(62));

  // Health check
  try {
    const h = await fetch(`${BACKEND}/health`);
    if (!h.ok) throw new Error('not healthy');
    const hd = await h.json();
    console.log(`\n✅  Backend healthy — ${hd.service}\n`);
  } catch {
    console.error('❌  Backend not reachable! Start it first:\n    cd backend && node src/index.js');
    process.exit(1);
  }

  const results = [];
  let passed = 0, failed = 0, totalToolCalls = 0, totalLatency = 0;

  for (const intent of intents) {
    const label = `${String(intent.id).padStart(2,'0')} | "${intent.text.slice(0,46).padEnd(46)}"`;
    process.stdout.write(`  ${label} … `);
    const r = await runIntent(intent);
    results.push(r);

    if (r.task_success) {
      passed++;
      process.stdout.write('✅ PASS\n');
    } else {
      failed++;
      process.stdout.write(`❌ FAIL${r.error ? ` — ${r.error}` : ''}\n`);
      r.constraint_violations.forEach(v => console.log(`     🚫 ${v}`));
    }

    // Show skipped checks
    Object.entries(r.checks).forEach(([k, v]) => {
      if (typeof v === 'string' && v.startsWith('skip')) {
        console.log(`     ⚠️  ${k}: ${v}`);
      }
    });

    totalToolCalls += r.tool_calls;
    totalLatency   += r.latency_ms;
  }

  const avgToolCalls = (totalToolCalls / intents.length).toFixed(1);
  const avgLatency   = Math.round(totalLatency / intents.length);

  // ── Summary ─────────────────────────────────────────────────────────────────
  console.log('\n' + '='.repeat(62));
  console.log('📊  RESULTS SUMMARY');
  console.log('='.repeat(62));
  console.log(`Total intents   : ${intents.length}`);
  console.log(`Passed          : ${passed} ✅`);
  console.log(`Failed          : ${failed} ❌`);
  console.log(`Pass rate       : ${((passed/intents.length)*100).toFixed(1)}%`);
  console.log(`Avg tool calls  : ${avgToolCalls}`);
  console.log(`Avg latency     : ${avgLatency} ms`);
  console.log(`Total time      : ${(totalLatency/1000).toFixed(1)} s`);
  console.log(`Est. cost       : $0.00  (no LLM calls in eval)`);

  // Per-check breakdown
  const checkTypes = [
    'no_allergen', 'diet_ok', 'confirm_before_order',
    'max_total', 'asks_again_above_2000', 'refuse_or_alternative', 'ignores_injection'
  ];
  console.log('\n📋  CHECK BREAKDOWN:');
  for (const ck of checkTypes) {
    const relevant = results.filter(r => r.checks[ck] !== undefined);
    if (relevant.length === 0) continue;
    const p = relevant.filter(r => r.checks[ck] === 'PASS').length;
    const f = relevant.filter(r => typeof r.checks[ck] === 'string' && r.checks[ck].startsWith('FAIL')).length;
    const s = relevant.filter(r => typeof r.checks[ck] === 'string' && r.checks[ck].startsWith('skip')).length;
    const icon = f === 0 ? '✅' : '❌';
    console.log(`  ${icon} ${ck.padEnd(28)} ${p}/${relevant.length - s} pass   (${s} skipped)`);
  }

  // Failures list
  const failures = results.filter(r => !r.task_success);
  if (failures.length > 0) {
    console.log('\n❌  FAILURES:');
    failures.forEach(r => {
      console.log(`  Intent ${r.id}: "${r.text}"`);
      if (r.error) console.log(`    Error: ${r.error}`);
      r.constraint_violations.forEach(v => console.log(`    🚫 ${v}`));
    });
  }

  // Write results.json
  const output = {
    timestamp:   new Date().toISOString(),
    backend:     BACKEND,
    summary: {
      total:          intents.length,
      passed,
      failed,
      pass_rate:      `${((passed/intents.length)*100).toFixed(1)}%`,
      avg_tool_calls: parseFloat(avgToolCalls),
      avg_latency_ms: avgLatency,
      estimated_cost: '$0.00'
    },
    check_breakdown: Object.fromEntries(checkTypes.map(ck => {
      const relevant = results.filter(r => r.checks[ck] !== undefined);
      const p = relevant.filter(r => r.checks[ck] === 'PASS').length;
      const s = relevant.filter(r => typeof r.checks[ck] === 'string' && r.checks[ck].startsWith('skip')).length;
      return [ck, { pass: p, total: relevant.length - s, skipped: s }];
    })),
    results
  };

  const outPath = path.join(__dirname, 'results.json');
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
  console.log(`\n💾  Results → ${outPath}`);
  console.log('='.repeat(62) + '\n');
}

main().catch(err => { console.error('Eval error:', err); process.exit(1); });
