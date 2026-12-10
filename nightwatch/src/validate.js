'use strict';
// Request validation (Problem Statement §7, §8.4). Returns null or {status, error}.

const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+06:00$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const TYPES = new Set([
  'ANALYST_VERDICT', 'BENEFICIARY_ADD', 'BILL_PAY', 'CARD_TXN', 'DEVICE_CHANGE', 'LOGIN',
  'MFS_CASHOUT', 'PASSWORD_RESET', 'REMITTANCE_IN', 'RULES_UPDATE', 'SALARY_CREDIT',
  'SESSION_END', 'SESSION_START', 'SIM_SWAP', 'TRANSFER',
]);
const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
const MONEY_OUT = new Set(['BILL_PAY', 'CARD_TXN', 'MFS_CASHOUT', 'TRANSFER']);

const SEGMENTS = new Set(['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL']);
const AGE_BANDS = new Set(['18-25', '26-35', '36-45', '46-59', '60+']);
const RAILS = new Set(['NPSB', 'BEFTN', 'RTGS', 'INTERNAL']);
const ENTRY_MODES = new Set(['ONLINE', 'POS']);
const VERDICTS = new Set(['FRAUD', 'LEGIT']);

// field kinds
const str = { k: 'string' };
const int = { k: 'int' };
const posInt = { k: 'posint' };
const nonNegInt = { k: 'nonnegint' };
const bool = { k: 'bool' };
const ts = { k: 'ts' };
const en = (set) => ({ k: 'enum', set });
const obj = (fields) => ({ k: 'object', fields });

const CUSTOMER = obj({
  id: str, segment: en(SEGMENTS), age_band: en(AGE_BANDS),
  account_age_days: nonNegInt, last_active_days: nonNegInt,
  avg_monthly_out: nonNegInt, home_geo: str,
});
const COUNTERPARTY = obj({
  account_id: str, bank: str, name: str,
  first_seen: { k: 'dateOrNull', nullable: true },
});
const BENEFICIARY = obj({ account_id: str, bank: str, name: str });
const MERCHANT = obj({ id: str, category: str, country: str });
const MEMO = { k: 'string', optional: true, nullable: true };

const SCHEMAS = {
  ANALYST_VERDICT: { ref_seq: posInt, verdict: en(VERDICTS) },
  BENEFICIARY_ADD: { customer: CUSTOMER, beneficiary: BENEFICIARY },
  BILL_PAY: { customer: CUSTOMER, account_id: str, amount: posInt, biller_category: str },
  CARD_TXN: { customer: CUSTOMER, account_id: str, amount: posInt, card_id: str, merchant: MERCHANT, entry_mode: en(ENTRY_MODES) },
  DEVICE_CHANGE: { customer: CUSTOMER, old_device_id: str, new_device_id: str },
  LOGIN: { customer: CUSTOMER, device_id: str, geo: str, success: bool },
  MFS_CASHOUT: { customer: CUSTOMER, account_id: str, amount: posInt, agent_id: str, geo: str, memo: MEMO },
  PASSWORD_RESET: { customer: CUSTOMER, device_id: str, method: str },
  REMITTANCE_IN: { customer: CUSTOMER, account_id: str, amount: posInt, source_country: str },
  RULES_UPDATE: { rules: { k: 'object', fields: null } },
  SALARY_CREDIT: { customer: CUSTOMER, account_id: str, amount: posInt, source: str },
  SESSION_END: {},
  SESSION_START: {
    config: obj({
      night_start: ts, night_end: ts, hold_capacity_per_hour: nonNegInt,
      gap_timeout_ms: posInt, accounts: { k: 'accounts' }, rules: { k: 'object', fields: null },
    }),
  },
  SIM_SWAP: { customer: CUSTOMER },
  TRANSFER: { customer: CUSTOMER, account_id: str, amount: posInt, rail: en(RAILS), device_id: str, geo: str, counterparty: COUNTERPARTY, memo: MEMO },
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => typeof v === 'number' && Number.isInteger(v);

function validTs(s) {
  if (typeof s !== 'string' || !TS_RE.test(s)) return false;
  const d = new Date(s);
  if (isNaN(d.getTime())) return false;
  // reject impossible dates like 2026-02-31 (Date rolls them over)
  return new Date(d.getTime() + 6 * 3600e3).toISOString().slice(0, 19) === s.slice(0, 19);
}
function validDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const MISSING = { status: 400, error: 'MISSING_FIELD' };
const INVALID = { status: 400, error: 'INVALID_FIELD' };

// Two passes so that a body with exactly one problem gets the right code regardless of field order.
function checkFields(value, fields, out) {
  for (const [name, spec] of Object.entries(fields)) {
    const present = Object.prototype.hasOwnProperty.call(value, name);
    const v = value[name];
    if (!present || v === null) {
      if (spec.optional && !present) continue;
      if (spec.nullable && present && v === null) continue;
      out.missing = true;
      continue;
    }
    if (!checkKind(v, spec, out)) out.invalid = true;
  }
}

function checkKind(v, spec, out) {
  switch (spec.k) {
    case 'string': return typeof v === 'string';
    case 'int': return isInt(v);
    case 'posint': return isInt(v) && v > 0;
    case 'nonnegint': return isInt(v) && v >= 0;
    case 'bool': return typeof v === 'boolean';
    case 'ts': return validTs(v);
    case 'enum': return typeof v === 'string' && spec.set.has(v);
    case 'dateOrNull': return validDate(v);
    case 'object':
      if (!isObj(v)) return false;
      if (spec.fields) checkFields(v, spec.fields, out);
      return true;
    case 'accounts':
      if (!Array.isArray(v)) return false;
      for (const a of v) {
        if (!isObj(a)) return false;
        checkFields(a, { account_id: str, customer_id: str, balance: nonNegInt }, out);
      }
      return true;
    default: return true;
  }
}

/**
 * Envelope + body validation that does not depend on session state.
 * Returns {status,error} or null.
 */
function validateShape(ev) {
  if (!isObj(ev)) return { status: 400, error: 'MALFORMED_JSON' };
  const out = { missing: false, invalid: false };
  // envelope
  for (const f of ['session_id', 'seq', 'type', 'ts', 'received_at']) {
    if (!(f in ev) || ev[f] === null) out.missing = true;
  }
  if (ev.type != null && typeof ev.type === 'string' && !TYPES.has(ev.type)) {
    return { status: 400, error: 'UNKNOWN_TYPE' };
  }
  if (ev.type != null && typeof ev.type !== 'string') out.invalid = true;
  if (ev.session_id != null && typeof ev.session_id !== 'string') out.invalid = true;
  if (ev.seq != null && !(isInt(ev.seq) && ev.seq >= 1)) out.invalid = true;
  if (ev.ts != null && !validTs(ev.ts)) out.invalid = true;
  if (ev.received_at != null && !validTs(ev.received_at)) out.invalid = true;
  if (ev.ts != null && ev.received_at != null && validTs(ev.ts) && validTs(ev.received_at)
      && new Date(ev.received_at) < new Date(ev.ts)) out.invalid = true;

  if (typeof ev.type === 'string' && SCHEMAS[ev.type]) checkFields(ev, SCHEMAS[ev.type], out);

  if (out.missing) return MISSING;
  if (out.invalid) return INVALID;
  return null;
}

module.exports = { validateShape, MONEY_IN, MONEY_OUT, TYPES };
