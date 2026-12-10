'use strict';
const assert = require('assert');
const { makeGetFact } = require('../src/features');
const ts = (m) => `2026-12-10T23:${String(m).padStart(2, '0')}:00+06:00`;
const C = (id) => ({ id, segment: 'GENERAL', age_band: '26-35', account_age_days: 9, last_active_days: 1, avg_monthly_out: 0, home_geo: 'Dhaka' });
let seq = 0;
const tr = (m, acct, cp, amount, extra = {}) => ({ seq: ++seq, type: 'TRANSFER', ts: ts(m), customer: C('C-' + acct), account_id: 'A-' + acct, amount, rail: 'NPSB', device_id: 'D1', geo: 'Dhaka', counterparty: { account_id: cp, bank: 'b', name: 'n', first_seen: null }, ...extra });
const login = (m, cust, ok, dev = 'D1') => ({ seq: ++seq, type: 'LOGIN', ts: ts(m), customer: C(cust), device_id: dev, geo: 'Dhaka', success: ok });
const cash = (m, acct, agent, amount) => ({ seq: ++seq, type: 'MFS_CASHOUT', ts: ts(m), customer: C('C-' + acct), account_id: 'A-' + acct, amount, agent_id: agent, geo: 'Dhaka' });
const card = (m, acct, cardId, amount) => ({ seq: ++seq, type: 'CARD_TXN', ts: ts(m), customer: C('C-' + acct), account_id: 'A-' + acct, amount, card_id: cardId, merchant: { id: 'M', category: 'G', country: 'BD' }, entry_mode: 'ONLINE' });

const hist = [
  login(0, 'C-1', false), login(10, 'C-1', false), login(15, 'C-1', true, 'D2'),
  tr(20, 1, 'X-9', 5000), tr(21, 2, 'X-9', 7000), tr(22, 3, 'X-9', 100),
  cash(25, 1, 'AG1', 1000), cash(26, 1, 'AG2', 2000),
  card(30, 1, 'K1', 50), card(31, 1, 'K1', 80), card(32, 1, 'K1', 500),
  { seq: ++seq, type: 'SIM_SWAP', ts: ts(33), customer: C('C-1') },
  { seq: ++seq, type: 'BENEFICIARY_ADD', ts: ts(34), customer: C('C-1'), beneficiary: { account_id: 'X-9', bank: 'b', name: 'n' } },
].map((ev) => ({ ev, res: null }));
const session = { balances: new Map([['A-1', 4321]]), confirmedFraud: new Set(['X-9']) };
const G = (ev) => makeGetFact({ ev, session, history: hist });

let g = G(tr(40, 1, 'X-9', 9000));
assert.equal(g('f.failed_logins_45m'), 2);       // 23:00 is exactly 40 min before (inside)
assert.equal(g('f.failed_logins_30m'), 1);       // window [23:10, 23:40] both ends
assert.equal(g('f.mins_since_fail'), 30);
assert.equal(g('f.mins_since_login'), 25);
assert.equal(g('f.devices_60m'), 2);
assert.equal(g('f.senders_15m'), 1);             // earlier ones are 18-20 min old → only the current one
assert.equal(g('f.payers_60m'), 3);              // A-1, A-2, A-3 earlier
assert.equal(g('f.senders_to_cp_60m'), 3);       // inc, A-1 already counted
assert.equal(g('f.out_count_20m'), 6);           // transfer@20 (edge, included) + 2 cash + 3 card
assert.equal(g('f.out_sum_30m_inc'), 5000 + 3000 + 630 + 9000);
assert.equal(g('f.agents_90m'), 2);
assert.equal(g('f.cash_max_45m'), 2000);
assert.equal(g('f.card_30m'), null);             // transfer has no card_id → missing
assert.equal(g('f.mins_since_sim_swap'), 7);
assert.equal(g('counterparty.mins_since_beneficiary_add'), 6);
assert.equal(g('counterparty.confirmed_fraud'), true);
assert.equal(g('counterparty.is_new'), true);
assert.equal(g('account.balance'), 4321);
assert.equal(g('txn.hour'), 23);
assert.equal(g('txn.geo_is_home'), true);
assert.equal(g('txn.amount_pct_of_monthly_avg'), 900000);
assert.equal(g('f.tr_max_60m'), 5000);
assert.equal(g('f.last_memo'), null);
assert.equal(g('f.risk_score'), null);
g = G(card(40, 1, 'K1', 9));
assert.equal(g('f.small_card_10m'), 2);          // 50 and 80 (<=100); 500 excluded
assert.equal(g('f.card_max_120m'), 500);
assert.equal(g('f.card_max_30m'), 500);
assert.equal(g('counterparty.is_new'), null);
assert.equal(g('txn.geo_is_home'), null);        // card payments carry no geo
assert.equal(g('f.dev_people_60m'), null);       // no device_id on card payments
console.log('features ok');
