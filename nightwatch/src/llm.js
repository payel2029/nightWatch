'use strict';
/**
 * Optional AI translator for rule texts (the statement allows "a local model or an AI API").
 * Env:
 *   ANTHROPIC_API_KEY             → Anthropic Messages API   (NW_LLM_MODEL default claude-haiku-5-5)
 *   OPENAI_API_KEY [+ OPENAI_BASE_URL] → any OpenAI-compatible chat API (OpenAI, Groq, Gemini-compat, OpenRouter…)
 *   NW_LLM_MODE      hybrid (default: only rules the hand parser is unsure about) | llm-first | off
 *   NW_LLM_TIMEOUT_MS  default 5500 (compile counts toward the 8 s request limit)
 */
const { FEATURE_BY_NAME, BUILTINS } = require('./features');

const MODE = () => (process.env.NW_LLM_MODE || 'hybrid').toLowerCase();
const available = () => MODE() !== 'off' && !!(process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY);
const TIMEOUT = () => Number(process.env.NW_LLM_TIMEOUT_MS || 5500);

const SYSTEM = `You translate one spoken bank fraud rule into an exact JSON rule. Output ONLY JSON:
{"when": condition, "then": {"decision": "APPROVE|HOLD|DECLINE", "reason": "ACCOUNT_TAKEOVER|MULE_ACTIVITY|SOCIAL_ENGINEERING_SCAM|CARD_TESTING|DORMANT_REACTIVATION|NONE", "freeze": bool}, "stop": bool}
condition = {"fact": keyword, "op": op, "value": v} | {"all":[...]} | {"any":[...]} | {"not": condition}
ops: eq neq (same JSON type) | gt gte lt lte (integer) | in not_in (array) | contains_any (array of strings, case-insensitive substring) | is_missing (value null)
Speech conventions: "X or more"/"at least X"=gte; "X or less"/"no more than X"=lte; "more than X"=gt; "less than X"=lt. "is not equal to"/"is something other than"=neq. "it is not the case that ..."=not over that group. "is missing or null"=is_missing. "is one of"=in, "is none of"=not_in, "contains any of these, ignoring case"=contains_any. "both/either/all of these/any one of these/N things" = all/any groups. Quoted text values are exact strings (keep case). "the number 1" is the integer 1; "the string \\"7000\\"" is a string. Plain enum words map to their published value: rails NPSB BEFTN RTGS INTERNAL; segments STUDENT SALARIED BUSINESS ELDERLY EXPAT_FAMILY GENERAL; age bands "18-25","26-35","36-45","46-59","60+" ("aged 60 or more" means eq "60+"); entry modes ONLINE POS; event types TRANSFER MFS_CASHOUT CARD_TXN BILL_PAY LOGIN SIM_SWAP DEVICE_CHANGE PASSWORD_RESET BENEFICIARY_ADD SALARY_CREDIT REMITTANCE_IN.
Outcome words: approve/hold/decline it; "as an account takeover"…; "with no fraud reason"=NONE; "freeze the account"=freeze true (otherwise false); "don't check any further rules"=stop true; "keep checking the rest"=stop false.
Use ONLY keywords below. Pick the single keyword whose definition fits exactly (event kinds, key, filter, window, whether the current event counts). If the rule mentions something with no exact keyword (another window, a risk score), use the fact name "undefined" for that leaf. Do not add conditions that are not said. "a transfer to a payee they have never paid before" is just counterparty.is_new eq true.
KEYWORDS:
event.<path>: any field of the current event: event.type, event.amount, event.account_id, event.customer.{id,segment,age_band,account_age_days,last_active_days,avg_monthly_out,home_geo}, event.geo, event.device_id, event.rail, event.memo, event.counterparty.{account_id,bank,name,first_seen}, event.agent_id, event.card_id, event.merchant.{id,category,country}, event.entry_mode, event.biller_category, event.source, event.source_country, event.success, event.old_device_id, event.new_device_id, event.method, event.beneficiary.{account_id,bank,name}, event.ref_seq, event.verdict
account.balance: what the customer could still spend just before this event
txn.hour: hour on a Dhaka clock 0-23
txn.geo_is_home: geo equals the customer's home_geo (boolean)
txn.amount_pct_of_monthly_avg: floor(amount*100/max(1,avg_monthly_out))
counterparty.is_new: transfer to a payee never paid before (boolean)
counterparty.first_seen_days: days since the customer first paid this payee
counterparty.confirmed_fraud: analysts confirmed this payee as a fraudster (boolean)
counterparty.mins_since_beneficiary_add: minutes since this customer added this payee as a beneficiary
FEATURES (window = "in the N minutes before this event"; "inc" = the current event also counts, otherwise it does not; OUT = transfers, MFS cash-outs, card payments or bill payments):
`;

function featureList() {
  const kindName = { transfer: 'transfers', cashout: 'MFS cash-outs', card: 'card payments', bill: 'bill payments', login: 'logins', sim: 'SIM swaps', devchange: 'device changes', reset: 'password resets' };
  return Object.values(FEATURE_BY_NAME).map((d) => {
    const kinds = d.kinds.join('+') === 'bill+card+cashout+transfer' ? 'OUT' : d.kinds.map((k) => kindName[k]).join(' or ');
    const filt = { fail: ' that failed', success: ' that succeeded', big: ' of amount >= 10000', small: ' of amount <= 100', newpayee: ' to payees never paid before (first_seen null)' }[d.filter] || '';
    const what = d.measure === 'count' ? 'count of' : d.measure === 'sum' ? 'sum of amounts of' : d.measure === 'max' ? 'largest amount among'
      : d.measure === 'since' ? 'whole minutes since the latest' : d.measure.startsWith('last:') ? `${d.measure.slice(5)} of the latest`
      : `number of different ${d.measure.slice(9)}s among`;
    const win = d.win ? `, ${d.win} min window${d.inc ? ', inc' : ''}` : '';
    return `${d.name}: ${what} earlier ${kinds}${filt} of the same ${d.key}${win}`;
  }).join('\n');
}
let SYSTEM_FULL = null;
const systemPrompt = () => (SYSTEM_FULL ||= SYSTEM + featureList());

async function callModel(text) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT());
  try {
    if (process.env.ANTHROPIC_API_KEY) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: process.env.NW_LLM_MODEL || 'claude-haiku-5-5', max_tokens: 1200, temperature: 0, system: systemPrompt(), messages: [{ role: 'user', content: text }] }),
      });
      if (!r.ok) throw new Error('anthropic ' + r.status + ' ' + (await r.text()).slice(0, 200));
      const j = await r.json();
      return j.content.map((c) => c.text || '').join('');
    }
    const base = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
    const r = await fetch(base + '/chat/completions', {
      method: 'POST', signal: ctrl.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
      body: JSON.stringify({ model: process.env.NW_LLM_MODEL || 'gpt-4o-mini', temperature: 0, messages: [{ role: 'system', content: systemPrompt() }, { role: 'user', content: text }] }),
    });
    if (!r.ok) throw new Error('openai ' + r.status + ' ' + (await r.text()).slice(0, 200));
    const j = await r.json();
    return j.choices[0].message.content;
  } finally { clearTimeout(timer); }
}

const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing']);
const known = (f) => f.startsWith('event.') || !!BUILTINS[f] || !!FEATURE_BY_NAME[f];
function checkCond(c, depth = 0) {
  if (!c || typeof c !== 'object' || depth > 8) throw new Error('bad condition');
  if (Array.isArray(c.all)) return { all: c.all.map((x) => checkCond(x, depth + 1)) };
  if (Array.isArray(c.any)) return { any: c.any.map((x) => checkCond(x, depth + 1)) };
  if (c.not) return { not: checkCond(c.not, depth + 1) };
  if (typeof c.fact !== 'string' || !OPS.has(c.op)) throw new Error('bad leaf');
  return { fact: known(c.fact) ? c.fact : 'undefined:' + c.fact, op: c.op, value: c.value === undefined ? null : c.value };
}

async function compileRule(text) {
  const raw = await callModel(text);
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('no JSON in model output');
  const j = JSON.parse(m[0]);
  const when = checkCond(j.when);
  const t = j.then || {};
  if (!['APPROVE', 'HOLD', 'DECLINE'].includes(t.decision)) throw new Error('bad decision');
  const reasons = ['ACCOUNT_TAKEOVER', 'MULE_ACTIVITY', 'SOCIAL_ENGINEERING_SCAM', 'CARD_TESTING', 'DORMANT_REACTIVATION', 'NONE'];
  return {
    when,
    then: { decision: t.decision, reason: reasons.includes(t.reason) ? t.reason : 'NONE', freeze: t.decision === 'DECLINE' && t.freeze === true },
    stop: j.stop === true,
  };
}

module.exports = { available, mode: MODE, compileRule, systemPrompt };
