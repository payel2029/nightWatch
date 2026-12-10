'use strict';
// Checks of specific clauses of the Problem Statement (PS) and Rule Language (RL). Run: node test/spec_checks.js
const assert = require('assert');
const { Engine } = require('../src/engine');
const { makeGetFact } = require('../src/features');

const cust = { id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 100, last_active_days: 1, avg_monthly_out: 1000, home_geo: 'Dhaka' };
const ts = (m) => `2026-12-10T23:${String(m).padStart(2, '0')}:00+06:00`;
const E = (sid, seq, type, extra = {}) => ({ session_id: sid, seq, type, ts: ts(seq), received_at: ts(seq), ...extra });
const xfer = (sid, seq, amount, cp = 'X-9', rail = 'NPSB') => E(sid, seq, 'TRANSFER', {
  customer: cust, account_id: 'A-1', amount, rail, device_id: 'D1', geo: 'Dhaka',
  counterparty: { account_id: cp, bank: 'B', name: 'n', first_seen: null }, memo: null });
const start = (sid, rules, cap = 5) => E(sid, 1, 'SESSION_START', { config: {
  night_start: ts(0), night_end: ts(59), hold_capacity_per_hour: cap, gap_timeout_ms: 300,
  accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 10000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 0 }],
  rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules } } });

(async () => {
  const eng = new Engine();

  // RL §1.5 / §1.6 item 5: only keyword-table event fields can be read; extra fields count as missing
  {
    const ev = { ...xfer('X', 2, 500), seq: 2, extra_risk: 99, customer: { ...cust, risk_score: 90 } };
    const get = makeGetFact({ ev, session: { balances: new Map([['A-1', 10000]]), confirmedFraud: new Set() }, history: [] });
    assert.equal(get('event.amount'), 500);
    assert.equal(get('event.customer.segment'), 'SALARIED');
    assert.equal(get('event.extra_risk'), null);
    assert.equal(get('event.customer.risk_score'), null);
    assert.equal(get('event.seq'), null);
    assert.equal(get('event.customer'), null); // objects are not values
  }

  // RL §1.8 / PS §8.4: a rule the parser cannot read must not throw the whole ruleset away (no 422)
  {
    const S = 'S-unreadable';
    const r = await eng.handle(start(S, [
      { id: 'R-BAD', priority: 1, enabled: true, text: 'Something nobody can read at all.' },
      { id: 'R-OK', priority: 2, enabled: true, text: 'If the amount is more than 5000, hold it as mule activity and keep checking the rest.' },
    ]));
    assert.equal(r.status, 200); assert.equal(r.body.decision, 'ACK');
    const d = await eng.handle(xfer(S, 2, 6000));
    assert.equal(d.body.decision, 'HOLD'); assert.deepEqual(d.body.matched_rules, ['R-OK']);
  }

  // RL §1.2: equal priorities are ordered by id in ascending codepoint order
  {
    const S = 'S-tie';
    const text = "If the amount is more than 0, hold it as mule activity and don't check any further rules.";
    await eng.handle(start(S, [
      { id: 'R-\u{1F600}', priority: 1, enabled: true, text }, // U+1F600: UTF-16 sorts it before U+FF21
      { id: 'R-Ａ', priority: 1, enabled: true, text },
    ]));
    const d = await eng.handle(xfer(S, 2, 10));
    assert.deepEqual(d.body.matched_rules, ['R-Ａ']);
  }

  // PS §6.2 / §12: several lost events in a row are given up together (one gap timeout, not one per slot)
  {
    const S = 'S-gap';
    await eng.handle(start(S, []));
    const t0 = Date.now();
    const r5 = await eng.handle(xfer(S, 5, 10)); // 2, 3 and 4 never arrive
    const waited = Date.now() - t0;
    assert.equal(r5.body.decision, 'APPROVE');
    assert.ok(waited >= 280 && waited < 550, `waited ${waited} ms`);
    for (const q of [2, 3, 4]) assert.equal((await eng.handle(xfer(S, q, 10))).body.error, 'STALE_SEQ');
  }

  // PS §10.1 / §10.4: a held INTERNAL transfer credits the receiver only on LEGIT; capacity is used once
  {
    const S = 'S-internal';
    await eng.handle(start(S, [{ id: 'R-H', priority: 1, enabled: true, text: 'If the amount is more than 1000, hold it as mule activity and keep checking the rest.' }], 1));
    let d = await eng.handle(xfer(S, 2, 3000, 'A-2', 'INTERNAL'));
    assert.equal(d.body.decision, 'HOLD'); assert.equal(d.body.balance_after, 7000);
    assert.equal(eng.sessions.get(S).balances.get('A-2'), 0);             // not credited while held
    await eng.handle(E(S, 3, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'LEGIT' }));
    assert.equal(eng.sessions.get(S).balances.get('A-2'), 3000);          // captured and credited
    assert.equal(eng.sessions.get(S).balances.get('A-1'), 7000);          // final debit, no refund
    await eng.handle(E(S, 4, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
    assert.equal(eng.sessions.get(S).balances.get('A-1'), 7000);          // already resolved: no money effect
    d = await eng.handle(xfer(S, 5, 2000, 'X-1'));                          // same hour, capacity 1 already used
    assert.deepEqual(d.body.reason_codes, ['HOLD_CAPACITY_EXCEEDED']); assert.deepEqual(d.body.matched_rules, ['R-H']);
    // the FRAUD verdict on the INTERNAL transfer still marks its payee as a confirmed fraudster
    d = await eng.handle(xfer(S, 6, 10, 'A-2', 'INTERNAL'));
    assert.equal(d.body.decision, 'APPROVE');                              // no rule reads it, so no fact echoed
    assert.equal(eng.sessions.get(S).confirmedFraud.has('A-2'), true);
  }

  // PS §8.2: facts echo built-ins/features of enabled rules only, never event.*, null when missing
  {
    const S = 'S-facts';
    await eng.handle(start(S, [
      { id: 'R-1', priority: 1, enabled: true, text: "If the customer's SIM was swapped 60 minutes ago or less and the amount is more than 1, hold it as an account takeover and keep checking the rest." },
      { id: 'R-2', priority: 2, enabled: false, text: 'If the number of earlier bill payments of the same account in the 20 minutes before this one is 4 or more, hold it as mule activity and keep checking the rest.' },
    ]));
    const d = await eng.handle(xfer(S, 2, 10));
    assert.deepEqual(d.body.facts, { 'f.mins_since_sim_swap': null });
  }

  console.log('SPEC CHECKS PASSED');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
