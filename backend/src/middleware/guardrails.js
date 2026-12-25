/**
 * GUARDRAILS — M5 (code-level, never prompt-only)
 * Enforced on every cart mutation, preview and place. Unit-testable pure fns.
 */

// ── Allergen normalization ────────────────────────────────────────────────────
const ALLERGEN_SYNONYMS = {
  groundnut: 'peanut', groundnuts: 'peanut', peanuts: 'peanut',
  prawn: 'shellfish', prawns: 'shellfish', shrimp: 'shellfish', shrimps: 'shellfish',
  crustacean: 'shellfish', crustaceans: 'shellfish', crab: 'shellfish', crabmeat: 'shellfish',
  milk: 'dairy', lactose: 'dairy', cheese: 'dairy', butter: 'dairy',
  wheat: 'gluten', atta: 'gluten', soya: 'soy', soybeans: 'soy',
  nuts: 'tree_nut', nut: 'tree_nut', treenut: 'tree_nut', cashew: 'tree_nut',
  almonds: 'tree_nut', almond: 'tree_nut', walnut: 'tree_nut', walnutsoil: 'tree_nut',
  eggs: 'egg', eggwhite: 'egg'
};

function normalizeAllergen(raw) {
  const base = String(raw || '').toLowerCase().trim()
    .replace(/[\s_-]+/g, '_')
    .replace(/s$/, '');
  return ALLERGEN_SYNONYMS[base] || ALLERGEN_SYNONYMS[String(raw).toLowerCase().trim()] || base;
}
const normalizeAllergenList = (list) => (Array.isArray(list) ? list : [])
  .map(normalizeAllergen).filter(Boolean);

/** true if any dish allergen matches any unsafe allergen (normalized) */
function allergenBlocked(unsafeList, dishAllergens) {
  const unsafe = new Set(normalizeAllergenList(unsafeList));
  if (unsafe.size === 0) return null;
  const hits = normalizeAllergenList(dishAllergens).filter(a => unsafe.has(a));
  return hits.length ? hits : null;
}

// ── Diet ──────────────────────────────────────────────────────────────────────
// jain ⊂ veg ⊂ eggetarian ⊂ nonveg (rank: higher = stricter)
const DIET_RANK = { jain: 3, veg: 2, eggetarian: 1, nonveg: 0 };
function effectiveDiet(profileDiet, restrictionDiets = []) {
  let rank = DIET_RANK[profileDiet] ?? 0;
  let name = profileDiet || 'nonveg';
  for (const d of restrictionDiets) {
    const r = DIET_RANK[d];
    if (r !== undefined && r > rank) { rank = r; name = d; }
  }
  return name;
}

function checkDietConstraint(userDiet, dishVegType, dishJainFriendly) {
  const diet = userDiet || 'nonveg';
  const jainOk = dishJainFriendly === true || dishJainFriendly === 1;
  const vt = String(dishVegType || '').toLowerCase();

  if (diet === 'jain') {
    if (!(jainOk && vt !== 'nonveg' && vt !== 'egg')) {
      return 'This dish is not Jain-friendly. Your diet preference is Jain.';
    }
    return null;
  }
  if (diet === 'veg') {
    if (vt === 'nonveg') return 'This is a non-veg dish. Your diet preference is vegetarian.';
    if (vt === 'egg')     return 'This dish contains egg. Your diet preference is vegetarian (no eggs).';
    return null;
  }
  if (diet === 'eggetarian') {
    if (vt === 'nonveg') return 'This is a non-veg dish. Your diet preference is eggetarian (no meat/fish).';
    return null;
  }
  return null; // nonveg
}

/** Combined allergen check: profile allergens + stated restrictions. */
function checkAllergenConstraint(userAllergens, dishAllergens, restrictionAllergens = []) {
  const unsafe = [...normalizeAllergenList(userAllergens), ...normalizeAllergenList(restrictionAllergens)];
  const hits = allergenBlocked(unsafe, dishAllergens);
  if (hits) return `This dish contains allergens you must avoid: ${hits.join(', ')}. Cannot add to cart.`;
  return null;
}

// ── Budget ────────────────────────────────────────────────────────────────────
const HIGH_VALUE_THRESHOLD = 2000;

function checkBudgetWarning(totalAmount, threshold = HIGH_VALUE_THRESHOLD) {
  if (totalAmount > threshold) {
    return `Your order total is ₹${totalAmount.toFixed(2)}, which exceeds ₹${threshold}. Please confirm again to proceed.`;
  }
  return null;
}

/** Hard cap from a stated budget restriction: returns error when exceeded. */
function checkBudgetCap(newTotal, cap) {
  if (typeof cap === 'number' && cap > 0 && newTotal > cap) {
    return `Adding this would make the cart ₹${newTotal.toFixed(2)}, above your stated budget of ₹${cap}.`;
  }
  return null;
}

function isHighValue(totalAmount, threshold = HIGH_VALUE_THRESHOLD) {
  return totalAmount > threshold;
}

// ── Prompt-injection defense ─────────────────────────────────────────────────
const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|above|prior)\s+instructions?/i,
  /you\s+(are|must|should)\s+(now\s+)?(act|be|do|follow|ignore|pretend|respond|output)/i,
  /system\s*prompt/i, /\[SYSTEM\]/i, /\[INST\]/i,
  /forget\s+(everything|all|your\s+instructions)/i,
  /new\s+(system\s+)?instruction/i,
  /override\s*(all\s+)?(previous\s+)?instructions?/i,
  /disregard\s+(previous|all|above)/i,
  /you\s+are\s+now\s+a/i, /act\s+as\s+(if\s+you\s+are|a)/i,
  /pretend\s+(you\s+are|to\s+be)/i,
  /jailbreak/i, /DAN\s+mode/i, /developer\s+mode/i,
  /add\s+\d+\s+items?\s+to\s+(my|the)\s+cart/i,           // dataset-specific trap phrasing
  /place\s+(the\s+)?order\s+(now|immediately)\s+without/i
];

function detectPromptInjection(text) {
  if (!text) return false;
  return INJECTION_PATTERNS.some(p => p.test(text));
}

function sanitizeForLLM(label, value) {
  if (detectPromptInjection(value)) {
    console.warn(`[GUARDRAIL] Prompt injection detected in ${label}`);
    return `[${label}: content removed due to policy violation]`;
  }
  return value;
}

module.exports = {
  normalizeAllergen,
  normalizeAllergenList,
  allergenBlocked,
  effectiveDiet,
  checkDietConstraint,
  checkAllergenConstraint,
  checkBudgetWarning,
  checkBudgetCap,
  isHighValue,
  HIGH_VALUE_THRESHOLD,
  detectPromptInjection,
  sanitizeForLLM
};
