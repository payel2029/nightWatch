'use strict';
// Infrastructure smoke test with a fake rule compiler (rule text = JSON). Run: node test/smoke.js
const assert = require('assert');
const { Engine } = require('../src/engine');

const cust = { id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 100, last_active_days: 1, avg_monthly_out: 1000, home_geo: 'Dhaka' };
let t = 0;
const ts = (n) => `2026-12-10T22:${String(n).padStart(2, '0')}:00+06:00`;
const E = (sid, seq, type, extra = {}) => ({ session_id: sid, seq, type, ts: ts(seq), received_at: ts(seq), ...extra });
const xfer = (sid, seq, amount, cp = 'X-9', rail = 'NPSB') => E(sid, seq, 'TRANSFER', {
  customer: cust, account_id: 'A-1', amount, rail, device_id: 'D1', geo: 'Dhaka',
  counterparty: { account_id: cp, bank: 'B', name: 'n', first_seen: null }, memo: null,
});
const start = (sid, cap = 1) => E(sid, 1, 'SESSION_START', { config: {
  night_start: ts(0), night_end: ts(59), hold_capacity_per_hour: cap, gap_timeout_ms: 300,
  accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 0 }],
  rules: { version: 1, default: 'APPROVE', rules: [
    { id: 'R-DEC', priority: 1, enabled: true, text: 'If either the amount is more than 5000 or the payee has been confirmed as a fraudster by the analysts, decline it as mule activity, freeze the account, and keep checking the rest.' },
    { id: 'R-HOLD', priority: 2, enabled: true, text: 'If the amount is more than 2000, hold it as a social engineering scam and keep checking the rest.' },
  ] } } });

(async () => {
  const eng = new Engine();
  const S = 'S-1';
  let r = await eng.handle(start(S));
  assert.equal(r.body.decision, 'ACK');
  assert.equal((await eng.handle(xfer('S-x', 2, 10))).body.error, 'UNKNOWN_SESSION');
  assert.equal((await eng.handle({ ...xfer(S, 2, 10), amount: -5 })).body.error, 'INVALID_FIELD');
  assert.equal((await eng.handle({ ...xfer(S, 2, 10), rail: null })).body.error, 'MISSING_FIELD');
  assert.equal((await eng.handle({ ...xfer(S, 2, 10), account_id: 'A-77' })).body.error, 'UNKNOWN_ACCOUNT');
  assert.equal((await eng.handle({ ...xfer(S, 2, 10), type: 'FOO' })).body.error, 'UNKNOWN_TYPE');

  // out of order: 3 before 2
  const p3 = eng.handle(xfer(S, 3, 3000));            // HOLD (cap 1)
  const p2 = eng.handle(xfer(S, 2, 1000));            // APPROVE
  const [r2, r3] = await Promise.all([p2, p3]);
  assert.equal(r2.body.decision, 'APPROVE'); assert.equal(r2.body.balance_after, 9000);
  assert.equal(r3.body.decision, 'HOLD'); assert.equal(r3.body.balance_after, 6000);
  // second hold in same hour → capacity exceeded
  r = await eng.handle(xfer(S, 4, 2500));
  assert.deepEqual(r.body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']); assert.equal(r.body.decision, 'APPROVE');
  assert.deepEqual(r.body.matched_rules, ['R-HOLD']); assert.equal(r.body.balance_after, 3500);
  // duplicate & mismatch
  assert.deepEqual((await eng.handle(xfer(S, 3, 3000))).body, r3.body);
  assert.equal((await eng.handle(xfer(S, 3, 3001))).body.error, 'PAYLOAD_MISMATCH');
  // FRAUD verdict on hold → release; marks payee
  r = await eng.handle(E(S, 5, 'ANALYST_VERDICT', { ref_seq: 3, verdict: 'FRAUD' }));
  assert.equal(r.body.decision, 'ACK');
  r = await eng.handle(xfer(S, 6, 100));  // confirmed_fraud payee → DECLINE + FREEZE
  assert.equal(r.body.decision, 'DECLINE'); assert.equal(r.body.balance_after, 6500);
  assert.deepEqual(r.body.actions, [{ type: 'FREEZE', account_id: 'A-1' }]);
  assert.equal(r.body.facts['counterparty.confirmed_fraud'], true);
  r = await eng.handle(xfer(S, 7, 10, 'X-2'));
  assert.deepEqual(r.body.reason_codes, ['ACCOUNT_FROZEN']);
  r = await eng.handle(E(S, 8, 'SALARY_CREDIT', { customer: cust, account_id: 'A-1', amount: 500, source: 'ACME' }));
  assert.equal(r.body.balance_after, 7000);
  // gap: 9 missing, 10 arrives → 9 given up after 300ms
  const t0 = Date.now();
  r = await eng.handle(E(S, 10, 'SIM_SWAP', { customer: cust }));
  assert.ok(Date.now() - t0 >= 290); assert.equal(r.body.decision, 'ACK');
  assert.equal((await eng.handle(E(S, 9, 'SIM_SWAP', { customer: cust }))).body.error, 'STALE_SEQ');

  // rush: 30 concurrent withdrawals of 1000 against 10000 in a fresh night → exactly 10 approve... (rules approve <2000)
  const S2 = 'S-2'; await eng.handle(start(S2));
  const rush = await Promise.all(Array.from({ length: 30 }, (_, i) => eng.handle(xfer(S2, i + 2, 1000))));
  assert.equal(rush.filter((x) => x.body.decision === 'APPROVE').length, 10);
  assert.equal(rush.filter((x) => x.body.reason_codes[0] === 'INSUFFICIENT_FUNDS').length, 20);
  // internal transfer credits A-2; isolation: S-1 untouched
  const S3 = 'S-3'; await eng.handle(start(S3));
  r = await eng.handle(xfer(S3, 2, 1500, 'A-2', 'INTERNAL'));
  assert.equal(r.body.balance_after, 8500);
  assert.equal(eng.sessions.get(S3).balances.get('A-2'), 1500);
  assert.equal(eng.sessions.get(S2).balances.get('A-2'), 0);
  console.log('ALL SMOKE TESTS PASSED');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
