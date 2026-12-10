'use strict';
/**
 * Ruleset compile + evaluate (Rule Language §1).
 * compiled rule: { id, priority, enabled, when, then: {decision, reason, freeze}, stop }
 */
const { CompilationError } = require('./errors');
const { parseRuleText } = require('./parser');
const llm = require('./llm');
const { isGradedFact } = require('./features');

const SEVERITY = { APPROVE: 0, HOLD: 1, DECLINE: 2 };
const textCache = new Map(); // rule text -> Promise<{when, then, stop}>

// ---------------------------------------------------------------- compile
async function compileText(text) {
  if (textCache.has(text)) return textCache.get(text);
  const p = (async () => {
    let hand = null, handErr = null;
    try { hand = parseRuleText(text); } catch (e) { handErr = e; }
    const mode = llm.mode();
    const wantLLM = llm.available() && (mode === 'llm-first' || !hand || !hand.confident);
    if (wantLLM) {
      try {
        const r = await llm.compileRule(text);
        if (r) return r;
      } catch (e) { console.warn('LLM compile failed:', e.message); }
    }
    if (hand) return { when: hand.when, then: hand.then, stop: hand.stop };
    throw handErr || new CompilationError('could not compile');
  })();
  textCache.set(text, p);
  p.catch(() => textCache.delete(text));
  return p;
}

async function compileRuleset(rs) {
  if (!rs || typeof rs !== 'object' || !Array.isArray(rs.rules)) throw new CompilationError('bad ruleset');
  const rules = await Promise.all(rs.rules.map(async (r) => {
    const enabled = r.enabled !== false;
    // A rule we cannot read never matches, and the rest of the ruleset still runs. A 422 is "never the expected
    // answer" (RL §1.8) and would throw away every other rule, so it is kept for rulesets that are not usable at all.
    let c;
    try { c = await compileText(r.text); } catch (e) {
      if (enabled) console.warn(`rule ${r.id} could not be compiled (${e.message}); it will never match`);
      c = { when: { any: [] }, then: { decision: 'APPROVE', reason: 'NONE', freeze: false }, stop: false };
    }
    return { id: String(r.id), priority: Number(r.priority) || 0, enabled, ...c };
  }));
  rules.sort((a, b) => a.priority - b.priority || codepointCompare(a.id, b.id));
  return { version: rs.version, default: normDefault(rs.default), rules };
}

// RL §1.2: ties are broken by id in ascending codepoint order (JS `<` compares UTF-16 units instead)
function codepointCompare(a, b) {
  const A = [...a], B = [...b];
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    const d = A[i].codePointAt(0) - B[i].codePointAt(0);
    if (d) return d;
  }
  return A.length - B.length;
}

function emptyRuleset(rs) {
  return { version: rs && rs.version, default: normDefault(rs && rs.default), rules: [] };
}

function normDefault(d) {
  const dec = d && typeof d.decision === 'string' && SEVERITY[d.decision] !== undefined ? d.decision : 'APPROVE';
  const reason = d && typeof d.reason === 'string' ? d.reason : 'NONE';
  return { decision: dec, reason };
}

// ---------------------------------------------------------------- evaluate
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const nfcLower = (s) => s.normalize('NFC').toLowerCase();
const sameTypeEq = (a, b) => typeof a === typeof b && a === b && a !== null;

function leaf(c, getFact) {
  const v = getFact(c.fact);
  if (c.op === 'is_missing') return v === null || v === undefined;
  if (v === null || v === undefined) return false;
  const x = c.value;
  switch (c.op) {
    case 'eq': return x !== null && typeof v === typeof x && v === x;
    case 'neq': return x !== null && typeof v === typeof x && v !== x;
    case 'gt': return isNum(v) && isNum(x) && v > x;
    case 'gte': return isNum(v) && isNum(x) && v >= x;
    case 'lt': return isNum(v) && isNum(x) && v < x;
    case 'lte': return isNum(v) && isNum(x) && v <= x;
    case 'in': return Array.isArray(x) && x.some((e) => sameTypeEq(e, v));
    case 'not_in': return Array.isArray(x) && !x.some((e) => sameTypeEq(e, v));
    case 'contains_any': {
      if (typeof v !== 'string' || !Array.isArray(x)) return false;
      const hay = nfcLower(v);
      return x.some((e) => typeof e === 'string' && hay.includes(nfcLower(e)));
    }
    default: return false;
  }
}

function holds(c, getFact) {
  if (!c || typeof c !== 'object') return false;
  if (Array.isArray(c.all)) return c.all.every((x) => holds(x, getFact));
  if (Array.isArray(c.any)) return c.any.some((x) => holds(x, getFact));
  if (c.not) return !holds(c.not, getFact);
  if (typeof c.fact === 'string') return leaf(c, getFact);
  return false;
}

function factsOf(c, out) {
  if (!c || typeof c !== 'object') return out;
  if (Array.isArray(c.all)) c.all.forEach((x) => factsOf(x, out));
  else if (Array.isArray(c.any)) c.any.forEach((x) => factsOf(x, out));
  else if (c.not) factsOf(c.not, out);
  else if (typeof c.fact === 'string' && isGradedFact(c.fact) && !out.includes(c.fact)) out.push(c.fact);
  return out;
}

function evaluate(compiled, getFact) {
  const enabled = compiled.rules.filter((r) => r.enabled);
  const facts = {};
  for (const r of enabled) for (const f of factsOf(r.when, [])) if (!(f in facts)) facts[f] = getFact(f);

  const matched = [];
  for (const r of enabled) {
    if (!holds(r.when, getFact)) continue;
    matched.push(r);
    if (r.stop) break;
  }

  let decision = compiled.default.decision;
  let reason_codes = [compiled.default.reason];
  if (matched.length) {
    // ASSUMPTION: the most severe matched decision wins; reasons of matched rules in evaluation order.
    decision = matched.reduce((d, r) => (SEVERITY[r.then.decision] > SEVERITY[d] ? r.then.decision : d), 'APPROVE');
    const codes = [];
    for (const r of matched) if (r.then.reason !== 'NONE' && !codes.includes(r.then.reason)) codes.push(r.then.reason);
    reason_codes = codes.length ? codes : ['NONE'];
  }
  const freeze = decision === 'DECLINE' && matched.some((r) => r.then.decision === 'DECLINE' && r.then.freeze);
  return { decision, reason_codes, matched_rules: matched.map((r) => r.id), freeze, facts };
}

module.exports = { compileRuleset, emptyRuleset, evaluate, holds, CompilationError };
