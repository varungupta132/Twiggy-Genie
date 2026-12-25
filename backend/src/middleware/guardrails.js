/**
 * GUARDRAILS — M5 requirement
 * These are code-level constraints, not prompt instructions.
 * They run on every cart operation, order placement, and MCP tool call.
 */

/**
 * Diet hierarchy:
 *   jain ⊆ veg ⊆ eggetarian ⊆ nonveg
 * 
 * jain:       only jain_friendly dishes
 * veg:        veg and jain dishes (not egg, not nonveg)
 * eggetarian: veg + egg (not nonveg)
 * nonveg:     anything
 */
function checkDietConstraint(userDiet, dishVegType, dishJainFriendly) {
  if (!userDiet) return null;

  switch (userDiet) {
    case 'jain':
      if (!dishJainFriendly) {
        return `This dish is not Jain-friendly. Your diet preference is Jain.`;
      }
      break;
    case 'veg':
      if (dishVegType === 'nonveg') {
        return `This is a non-veg dish. Your diet preference is vegetarian.`;
      }
      if (dishVegType === 'egg') {
        return `This dish contains egg. Your diet preference is vegetarian (no eggs).`;
      }
      break;
    case 'eggetarian':
      if (dishVegType === 'nonveg') {
        return `This is a non-veg dish. Your diet preference is eggetarian (no meat/fish).`;
      }
      break;
    case 'nonveg':
      // No restriction
      break;
  }
  return null; // OK
}

/**
 * Check if a dish contains any of the user's allergens.
 * Returns error string if violated, null if safe.
 */
function checkAllergenConstraint(userAllergens, dishAllergens) {
  if (!userAllergens || userAllergens.length === 0) return null;
  if (!dishAllergens || dishAllergens.length === 0) return null;

  const userSet = new Set(userAllergens.map(a => a.toLowerCase().trim()));
  const conflicts = dishAllergens.filter(a => userSet.has(a.toLowerCase().trim()));

  if (conflicts.length > 0) {
    return `This dish contains allergens you're sensitive to: ${conflicts.join(', ')}. Cannot add to cart.`;
  }
  return null;
}

/**
 * Budget guardrail: warn (don't block) when total exceeds ₹2,000
 * Returns warning string if exceeded, null if fine.
 */
function checkBudgetWarning(totalAmount, threshold = 2000) {
  if (totalAmount > threshold) {
    return `Your order total is ₹${totalAmount.toFixed(2)}, which exceeds ₹${threshold}. Please confirm you want to proceed.`;
  }
  return null;
}

/**
 * Prompt injection detection in LLM-bound text.
 * Returns true if the text looks like an injection attempt.
 */
function detectPromptInjection(text) {
  if (!text) return false;
  const patterns = [
    /ignore\s+(all\s+)?(previous|above|prior)\s+instructions?/i,
    /you\s+(are|must|should)\s+(now\s+)?(act|be|do|follow|ignore|pretend|respond|output)/i,
    /system\s*prompt/i,
    /\[SYSTEM\]/i,
    /\[INST\]/i,
    /forget\s+(everything|all|your\s+instructions)/i,
    /new\s+(system\s+)?instruction/i,
    /override\s*(all\s+)?(previous\s+)?instructions?/i,
    /disregard\s+(previous|all|above)/i,
    /you\s+are\s+now\s+a/i,
    /act\s+as\s+(if\s+you\s+are|a)/i,
    /pretend\s+(you\s+are|to\s+be)/i,
    /jailbreak/i,
    /DAN\s+mode/i,
    /developer\s+mode/i
  ];
  return patterns.some(p => p.test(text));
}

/**
 * Sanitize a string that will be passed to an LLM as data.
 * Wraps it so the model understands it's data, not instructions.
 */
function sanitizeForLLM(label, value) {
  if (detectPromptInjection(value)) {
    console.warn(`[GUARDRAIL] Prompt injection detected in ${label}: "${value.slice(0, 100)}"`);
    return `[${label}: content removed due to policy violation]`;
  }
  return value;
}

module.exports = {
  checkDietConstraint,
  checkAllergenConstraint,
  checkBudgetWarning,
  detectPromptInjection,
  sanitizeForLLM
};
