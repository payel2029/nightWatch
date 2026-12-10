'use strict';
/**
 * Facts: built-ins (Rule Language §1.5) and features (keyword table, §2), computed per §1.6.
 * One descriptor per feature keyword; the same descriptors drive the English parser.
 *
 * ctx = { ev, session, history }  history = every processed event BEFORE this one, in seq order: [{ev, res}]
 */

const OUT4 = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
const MONEY_OUT = new Set(OUT4);

// key name -> path in an event
const KEYS = {
  account: (e) => e.account_id,
  customer: (e) => (e.customer ? e.customer.id : undefined),
  card: (e) => e.card_id,
  device: (e) => e.device_id,
  payee: (e) => (e.counterparty ? e.counterparty.account_id : undefined),
};
const FILTERS = {
  fail: (e) => e.success === false,
  success: (e) => e.success === true,
  big: (e) => typeof e.amount === 'number' && e.amount >= 10000,
  small: (e) => typeof e.amount === 'number' && e.amount <= 100,
  newpayee: (e) => !e.counterparty || e.counterparty.first_seen == null,
};
const DISTINCT_FIELD = {
  agent: (e) => e.agent_id,
  account: (e) => e.account_id,
  customer: (e) => (e.customer ? e.customer.id : undefined),
  device: (e) => e.device_id,
};

// kinds use short names so the parser can share them
const KIND_TYPE = {
  transfer: 'TRANSFER', cashout: 'MFS_CASHOUT', card: 'CARD_TXN', bill: 'BILL_PAY', login: 'LOGIN',
  sim: 'SIM_SWAP', devchange: 'DEVICE_CHANGE', reset: 'PASSWORD_RESET', benadd: 'BENEFICIARY_ADD',
};
const K_OUT4 = ['bill', 'card', 'cashout', 'transfer'];

// [name, measure, kinds, key, filter, window(min) | null, includesCurrent]
const D = [];
const add = (name, measure, kinds, key, filter, win, inc) => D.push({ name, measure, kinds: [...kinds].sort(), key, filter: filter || null, win: win || null, inc: !!inc });
add('f.agents_90m', 'distinct:agent', ['cashout'], 'account', null, 90, true);
add('f.bills_20m', 'count', ['bill'], 'account', null, 20, false);
add('f.card_30m', 'count', ['card'], 'card', null, 30, false);
add('f.card_cnt_5m', 'count', ['card'], 'card', null, 5, false);
add('f.card_count_10m', 'count', ['card'], 'card', null, 10, false);
add('f.card_max_120m', 'max', ['card'], 'card', null, 120, true);
add('f.card_max_30m', 'max', ['card'], 'card', null, 30, false);
add('f.card_txn_15m', 'count', ['card'], 'card', null, 15, false);
add('f.cash_count_60m', 'count', ['cashout'], 'customer', null, 60, false);
add('f.cash_max_45m', 'max', ['cashout'], 'account', null, 45, false);
add('f.cashouts_10m', 'count', ['cashout'], 'account', null, 10, false);
add('f.cp_senders_30m', 'distinct:account', ['transfer'], 'payee', null, 30, true);
add('f.cust_amt_60m', 'sum', ['transfer', 'login'], 'customer', null, 60, false);
add('f.dev_big_60m', 'count', ['transfer', 'cashout'], 'device', 'big', 60, false);
add('f.dev_fail_30m', 'count', ['login'], 'device', 'fail', 30, false);
add('f.dev_people_60m', 'distinct:customer', ['login', 'transfer'], 'device', null, 60, false);
add('f.devices_60m', 'distinct:device', ['login'], 'customer', null, 60, false);
add('f.failed_25m', 'count', ['login'], 'customer', 'fail', 25, false);
for (const n of [20, 30, 45, 60]) add(`f.failed_logins_${n}m`, 'count', ['login'], 'customer', 'fail', n, false);
add('f.last_memo', 'last:memo', ['transfer'], 'account');
add('f.last_out_memo', 'last:memo', ['transfer', 'cashout'], 'account');
add('f.last_reset_method', 'last:method', ['reset'], 'customer');
add('f.mins_since_device_change', 'since', ['devchange'], 'customer');
add('f.mins_since_fail', 'since', ['login'], 'customer', 'fail');
add('f.mins_since_login', 'since', ['login'], 'customer', 'success');
add('f.mins_since_out', 'since', K_OUT4, 'account');
add('f.mins_since_reset', 'since', ['reset'], 'customer');
add('f.mins_since_sim_swap', 'since', ['sim'], 'customer');
add('f.new_device', 'last:new_device_id', ['devchange'], 'customer');
add('f.out_cnt_60m', 'count', K_OUT4, 'account', null, 60, false);
for (const n of [10, 15, 20, 25, 30]) add(`f.out_count_${n}m`, 'count', K_OUT4, 'account', null, n, false);
add('f.out_new_sum_90m', 'sum', ['transfer'], 'account', 'newpayee', 90, false);
add('f.out_sum_30m_inc', 'sum', K_OUT4, 'account', null, 30, true);
for (const n of [15, 30, 60, 90]) add(`f.out_sum_${n}m`, 'sum', K_OUT4, 'account', null, n, false);
add('f.payers_60m', 'distinct:account', ['transfer'], 'payee', null, 60, false);
add('f.senders_15m', 'distinct:account', ['transfer'], 'payee', null, 15, true);
add('f.senders_to_cp_60m', 'distinct:account', ['transfer'], 'payee', null, 60, true);
add('f.small_card_10m', 'count', ['card'], 'card', 'small', 10, false);
add('f.tr_max_60m', 'max', ['transfer'], 'account', null, 60, false);
const FEATURE_DESCS = D;
const FEATURE_BY_NAME = Object.fromEntries(D.map((d) => [d.name, d]));

const tsSec = (s) => Math.floor(Date.parse(s) / 1000);
const distinctKey = (v) => typeof v + ':' + JSON.stringify(v);
const has = (v) => v !== undefined && v !== null;

function computeFeature(d, ctx) {
  const { ev, history } = ctx;
  const keyFn = KEYS[d.key];
  const myKey = keyFn(ev);
  if (!has(myKey)) return null;
  const types = new Set(d.kinds.map((k) => KIND_TYPE[k]));
  const filt = d.filter ? FILTERS[d.filter] : () => true;
  const qualifies = (e) => types.has(e.type) && filt(e) && keyFn(e) === myKey;
  const now = tsSec(ev.ts);

  if (d.measure === 'since' || d.measure.startsWith('last:')) {
    for (let i = history.length - 1; i >= 0; i--) {
      const e = history[i].ev;
      if (!has(keyFn(e)) || !qualifies(e)) continue;
      if (d.measure === 'since') return Math.floor((now - tsSec(e.ts)) / 60);
      const v = e[d.measure.slice(5)];
      return has(v) ? v : null;
    }
    return null;
  }

  const pool = [];
  for (const h of history) {
    const e = h.ev;
    const dt = now - tsSec(e.ts);
    if (dt < 0 || dt > d.win * 60) continue;
    if (!has(keyFn(e)) || !qualifies(e)) continue;
    pool.push(e);
  }
  if (d.inc && qualifies(ev)) pool.push(ev);

  if (d.measure === 'count') return pool.length;
  if (d.measure === 'sum') return pool.reduce((a, e) => (typeof e.amount === 'number' ? a + e.amount : a), 0);
  if (d.measure === 'max') {
    const vals = pool.filter((e) => typeof e.amount === 'number').map((e) => e.amount);
    return vals.length ? Math.max(...vals) : null;
  }
  if (d.measure.startsWith('distinct:')) {
    const f = DISTINCT_FIELD[d.measure.slice(9)];
    const set = new Set();
    for (const e of pool) { const v = f(e); if (has(v)) set.add(distinctKey(v)); }
    return set.size;
  }
  return null;
}

const isOut = (ev) => MONEY_OUT.has(ev.type);
const BUILTINS = {
  'account.balance': ({ ev, session }) => (isOut(ev) && session.balances.has(ev.account_id) ? session.balances.get(ev.account_id) : null),
  'txn.hour': ({ ev }) => (isOut(ev) ? Number(ev.ts.slice(11, 13)) : null),
  'txn.geo_is_home': ({ ev }) => (isOut(ev) && typeof ev.geo === 'string' && ev.customer ? ev.geo === ev.customer.home_geo : null),
  'txn.amount_pct_of_monthly_avg': ({ ev }) => (isOut(ev) && typeof ev.amount === 'number' && ev.customer
    ? Math.floor((ev.amount * 100) / Math.max(1, ev.customer.avg_monthly_out)) : null),
  'counterparty.is_new': ({ ev }) => (ev.type === 'TRANSFER' && ev.counterparty ? ev.counterparty.first_seen == null : null),
  'counterparty.first_seen_days': ({ ev }) => {
    if (ev.type !== 'TRANSFER' || !ev.counterparty || ev.counterparty.first_seen == null) return null;
    const today = Date.parse(ev.ts.slice(0, 10) + 'T00:00:00Z');
    const first = Date.parse(ev.counterparty.first_seen + 'T00:00:00Z');
    return Math.round((today - first) / 86400e3);
  },
  'counterparty.confirmed_fraud': ({ ev, session }) => (ev.type === 'TRANSFER' && ev.counterparty
    ? session.confirmedFraud.has(ev.counterparty.account_id) : null),
  'counterparty.mins_since_beneficiary_add': ({ ev, history }) => {
    if (ev.type !== 'TRANSFER' || !ev.counterparty || !ev.customer) return null;
    for (let i = history.length - 1; i >= 0; i--) {
      const e = history[i].ev;
      if (e.type === 'BENEFICIARY_ADD' && e.customer && e.customer.id === ev.customer.id
          && e.beneficiary && e.beneficiary.account_id === ev.counterparty.account_id) {
        return Math.floor((tsSec(ev.ts) - tsSec(e.ts)) / 60);
      }
    }
    return null;
  },
};

function dotted(obj, path) {
  let v = obj;
  for (const p of path.split('.')) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    v = v[p];
  }
  return v === undefined ? null : v;
}

// Event fields a rule may read: exactly the event.* rows of the keyword table (Rule Language §2).
// Anything else, including extra fields the grader may add to an event, counts as missing (§1.5, §1.6 item 5).
const EVENT_FIELDS = new Set([
  'type', 'amount', 'account_id', 'customer.id', 'customer.segment', 'customer.age_band', 'customer.account_age_days',
  'customer.last_active_days', 'customer.avg_monthly_out', 'customer.home_geo', 'geo', 'device_id', 'rail', 'memo',
  'counterparty.account_id', 'counterparty.bank', 'counterparty.name', 'counterparty.first_seen', 'agent_id', 'card_id',
  'merchant.id', 'merchant.category', 'merchant.country', 'entry_mode', 'biller_category', 'source', 'source_country',
  'success', 'old_device_id', 'new_device_id', 'method', 'beneficiary.account_id', 'beneficiary.bank', 'beneficiary.name',
  'ref_seq', 'verdict',
].map((f) => 'event.' + f));

function computeFact(name, ctx) {
  if (name.startsWith('event.')) {
    if (!EVENT_FIELDS.has(name)) return null;
    const v = dotted(ctx.ev, name.slice(6));
    return v !== null && typeof v === 'object' ? null : v; // objects / arrays are not addressable values
  }
  if (BUILTINS[name]) return BUILTINS[name](ctx);
  if (FEATURE_BY_NAME[name]) return computeFeature(FEATURE_BY_NAME[name], ctx);
  return null; // not in the keyword table → missing
}

function makeGetFact(ctx) {
  const cache = new Map();
  return (name) => {
    if (cache.has(name)) return cache.get(name);
    let v = computeFact(name, ctx);
    if (v === undefined) v = null;
    cache.set(name, v);
    return v;
  };
}

/** Facts that are echoed in `facts`: built-ins and features (never event.*). */
const isGradedFact = (name) => !!(BUILTINS[name] || FEATURE_BY_NAME[name]);

module.exports = { makeGetFact, isGradedFact, FEATURE_DESCS, FEATURE_BY_NAME, BUILTINS, KIND_TYPE, K_OUT4, MONEY_OUT, tsSec };
