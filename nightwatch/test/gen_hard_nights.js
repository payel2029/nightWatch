'use strict';
// Writes three harder Night files to fixtures/ (Night_Watch_Hard_1..3.json). Run: node test/gen_hard_nights.js
// Expected bodies are worked out BY HAND from the rules and the decision pipeline, not captured from the engine,
// so a replay that fails means either an engine bug or a mistake in the reasoning noted next to that event.
// `facts` and `explanation` are left out of expected bodies, so replay.js does not compare them.
const fs = require('fs');
const path = require('path');

const T = (day, hm) => `2026-12-${day}T${hm}:00+06:00`;
const cust = (id, o = {}) => ({ id, segment: 'SALARIED', age_band: '26-35', avg_monthly_out: 40000, home_geo: 'Dhaka', account_age_days: 900, last_active_days: 1, ...o });
const ACK = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };
const money = (decision, reason_codes, matched_rules, balance_after, actions = []) => ({ decision, reason_codes, matched_rules, actions, balance_after });
const errBody = (status, error) => ({ status, body: { error } });

function night(name, sid, day, list) {
  let deliveries = list.map(([ev, wave, exp, block]) => {
    const d = { event: { session_id: sid, received_at: ev.received_at || ev.ts, ...ev }, wave };
    if (block !== undefined) d.block = block;
    return { ...d, ...(exp.status ? exp : { status: 200, body: exp }) };
  });
  return { night: name, path: 'main', note: 'Expected answers derived by hand from the rules; see test/gen_hard_nights.js', deliveries };
}
const cp = (account_id, first_seen = null, bank = 'Other Bank', name = 'Payee') => ({ account_id, bank, name, first_seen });
const xfer = (seq, hm, day, c, acct, amount, payee, extra = {}) => ({ seq, ts: T(day, hm), type: 'TRANSFER', customer: c, account_id: acct, amount, rail: 'NPSB', device_id: 'D-' + c.id, geo: 'Dhaka', counterparty: payee, memo: null, ...extra });
const start = (day, cap, gap, accounts, rules) => ({ seq: 1, ts: T(day, '22:30'), type: 'SESSION_START', config: {
  night_start: T(day, '22:30'), night_end: `2026-12-${Number(day) + 1}T04:00:00+06:00`, hold_capacity_per_hour: cap, gap_timeout_ms: gap, accounts, rules } });

// ===================================================================== Night 1: mule ring, capacity, verdicts, rule updates
{
  const D = '14';
  const C1 = cust('C-1'), C2 = cust('C-2'), C3 = cust('C-3'), C4 = cust('C-4');
  const R_FRAUD = { id: 'R-FRAUD-PAYEE', priority: 5, enabled: true, text: "If the payee has been confirmed as a fraudster by the analysts, decline it as mule activity, freeze the account, and don't check any further rules." };
  const R_MULE = { id: 'R-MULE-01', priority: 10, enabled: true, text: 'If the number of different accounts that sent transfers to the same payee account in the 15 minutes before this event, including this one, is 3 or more, decline it as mule activity, freeze the account, and keep checking the rest.' };
  const R_SUM = { id: 'R-SUM-30', priority: 20, enabled: true, text: 'If the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one is 100000 Taka or more, hold it as mule activity and keep checking the rest.' };
  const R_BIG = { id: 'R-BIG', priority: 30, enabled: true, text: 'If the amount is more than 40000, hold it as a social engineering scam and keep checking the rest.' };
  const rules1 = { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [R_FRAUD, R_MULE, R_SUM, R_BIG] };
  const rules2 = { version: 'R-2', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [R_FRAUD, R_MULE, R_SUM, { ...R_BIG, enabled: false }] };
  const accounts = [
    { account_id: 'A-1', customer_id: 'C-1', balance: 100000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 100000 },
    { account_id: 'A-3', customer_id: 'C-3', balance: 100000 }, { account_id: 'A-4', customer_id: 'C-4', balance: 200000 },
  ];
  const MULE = cp('X-MULE'), SAFE = cp('X-SAFE', '2025-01-01');
  const e4 = xfer(4, '22:41', D, C3, 'A-3', 7000, MULE);
  const n = night('HARD-1 mule ring, hold capacity, verdicts, rule update', 'H1', D, [
    [start(D, 1, 1500, accounts, rules1), 'seq', ACK],
    // 3 arrives before 2; engine must still process 2 first
    [xfer(3, '22:38', D, C2, 'A-2', 6000, MULE), 'ooo', money('APPROVE', ['NONE'], [], 94000), 0],   // senders to X-MULE = {A-1,A-2} = 2
    [xfer(2, '22:35', D, C1, 'A-1', 5000, MULE), 'ooo', money('APPROVE', ['NONE'], [], 95000), 0],   // senders = {A-1} = 1
    [e4, 'seq', money('DECLINE', ['MULE_ACTIVITY'], ['R-MULE-01'], 100000, [{ type: 'FREEZE', account_id: 'A-3' }])], // 3rd sender in 15 min
    [xfer(5, '22:44', D, C3, 'A-3', 100, cp('X-OTHER', '2024-01-01')), 'seq', money('DECLINE', ['ACCOUNT_FROZEN'], [], 100000)],
    [{ seq: 6, ts: T(D, '22:45'), type: 'REMITTANCE_IN', customer: C3, account_id: 'A-3', amount: 2000, source_country: 'SA' }, 'seq', money('APPROVE', ['NONE'], [], 102000)], // money in ignores freeze
    // duplicate of seq 4 (later received_at) -> stored answer; changed payload -> PAYLOAD_MISMATCH
    [{ ...e4, received_at: T(D, '22:46') }, 'seq', money('DECLINE', ['MULE_ACTIVITY'], ['R-MULE-01'], 100000, [{ type: 'FREEZE', account_id: 'A-3' }])],
    [{ ...e4, amount: 7001 }, 'seq', errBody(409, 'PAYLOAD_MISMATCH')],
    [xfer(7, '22:50', D, C4, 'A-4', 45000, SAFE), 'seq', money('HOLD', ['SOCIAL_ENGINEERING_SCAM'], ['R-BIG'], 155000)],          // hour 22: 1st hold
    [xfer(8, '22:55', D, C4, 'A-4', 56000, SAFE), 'seq', money('APPROVE', ['HOLD_CAPACITY_EXCEEDED'], ['R-BIG'], 99000)],          // hour 22 capacity (1) used up
    [xfer(9, '23:05', D, C1, 'A-1', 500000, cp('X-BIG', '2024-01-01')), 'seq', money('DECLINE', ['INSUFFICIENT_FUNDS'], [], 95000)],
    [{ seq: 10, ts: T(D, '23:06'), type: 'ANALYST_VERDICT', ref_seq: 7, verdict: 'LEGIT' }, 'seq', ACK],                           // external payee: hold just captured
    // A-4 sent 45000 (22:50) + 56000 (22:55) in the 30 min before 23:08 = 101000 -> R-SUM; hour 23 has fresh capacity
    [xfer(11, '23:08', D, C4, 'A-4', 10000, SAFE), 'seq', money('HOLD', ['MULE_ACTIVITY'], ['R-SUM-30'], 89000)],
    [{ seq: 12, ts: T(D, '23:10'), type: 'ANALYST_VERDICT', ref_seq: 11, verdict: 'FRAUD' }, 'seq', ACK],                          // releases 10000 to A-4, marks X-SAFE
    [xfer(13, '23:12', D, C1, 'A-1', 1000, SAFE), 'seq', money('DECLINE', ['MULE_ACTIVITY'], ['R-FRAUD-PAYEE'], 95000, [{ type: 'FREEZE', account_id: 'A-1' }])],
    [{ seq: 14, ts: T(D, '23:15'), type: 'RULES_UPDATE', rules: rules2 }, 'seq', ACK],
    [xfer(15, '23:20', D, C2, 'A-2', 50000, cp('X-NEW')), 'seq', money('APPROVE', ['NONE'], [], 44000)],                           // R-BIG disabled now
    [xfer(16, '23:22', D, C4, 'A-4', 1000, cp('X-ANY', '2024-06-01')), 'seq', money('APPROVE', ['NONE'], [], 98000)],              // 99000 after the FRAUD release; last 30 min = 56000 (22:55) + 10000 (23:08) = 66000 < 100000; 22:50 has dropped out
    [{ seq: 17, ts: T(D, '23:30'), type: 'SESSION_END' }, 'seq', ACK],
  ]);
  fs.writeFileSync(path.join(__dirname, '..', 'fixtures', 'Night_Watch_Hard_1.json'), JSON.stringify(n, null, 1));
}

// ===================================================================== Night 2: card testing, dormant accounts, elderly scams
{
  const D = '15';
  const C11 = cust('C-11'), C12 = cust('C-12', { segment: 'GENERAL', last_active_days: 400, avg_monthly_out: 10000 });
  const C13 = cust('C-13', { segment: 'ELDERLY', age_band: '60+' });
  const rules = { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
    { id: 'R-DORM', priority: 5, enabled: true, text: "If the customer was last active 365 days ago or more and the amount is more than 80 percent of their average monthly outgoing amount, decline it as a dormant reactivation and don't check any further rules." },
    { id: 'R-CT-SMALL', priority: 10, enabled: true, text: 'Hold it as card testing and keep checking the rest when the number of earlier card payments on the same card in the 10 minutes before this one of 100 Taka or less is 3 or more, and the merchant\'s country is none of these: "BD".' },
    { id: 'R-CT-JUMP', priority: 15, enabled: true, text: 'If the largest amount among the earlier card payments of the same card in the 30 minutes before this one is less than 500 and the amount is 20000 or more, decline it as card testing and keep checking the rest.' },
    { id: 'R-SE-MEMO', priority: 20, enabled: true, text: 'If the memo contains any of these, ignoring case: "invest", "bonus" or "lottery", and the customer is aged 60 or more, hold it as a social engineering scam and keep checking the rest.' },
    { id: 'R-SE-BEN', priority: 25, enabled: true, text: 'If the customer\'s segment is one of elderly or student and the minutes since this customer last added this payee as a beneficiary are 30 or less, hold it as a social engineering scam and keep checking the rest.' },
  ] };
  const accounts = [
    { account_id: 'B-1', customer_id: 'C-11', balance: 100000 }, { account_id: 'B-2', customer_id: 'C-12', balance: 50000 },
    { account_id: 'B-3', customer_id: 'C-13', balance: 300000 },
  ];
  const card = (seq, hm, amount, country, mode = 'ONLINE') => ({ seq, ts: T(D, hm), type: 'CARD_TXN', customer: C11, account_id: 'B-1', amount, card_id: 'K-1', merchant: { id: 'M-' + seq, category: 'ONLINE_GAMES', country }, entry_mode: mode });
  const n = night('HARD-2 card testing, dormant reactivation, elderly scams', 'H2', D, [
    [start(D, 5, 1500, accounts, rules), 'seq', ACK],
    [card(2, '23:00', 50, 'US'), 'seq', money('APPROVE', ['NONE'], [], 99950)],
    [card(4, '23:02', 70, 'US'), 'ooo', money('APPROVE', ['NONE'], [], 99820), 0],     // 2 earlier small payments
    [card(3, '23:01', 60, 'US'), 'ooo', money('APPROVE', ['NONE'], [], 99890), 0],     // 1 earlier small payment
    [card(5, '23:03', 80, 'US'), 'seq', money('HOLD', ['CARD_TESTING'], ['R-CT-SMALL'], 99740)],              // 3 earlier small payments, foreign merchant
    [card(6, '23:04', 25000, 'BD', 'POS'), 'seq', money('DECLINE', ['CARD_TESTING'], ['R-CT-JUMP'], 99740)],  // BD merchant skips R-CT-SMALL; max earlier 80 < 500
    [xfer(7, '23:10', D, C12, 'B-2', 9000, cp('X-1', '2024-05-01')), 'seq', money('DECLINE', ['DORMANT_REACTIVATION'], ['R-DORM'], 50000)], // 90% of 10000
    [xfer(8, '23:11', D, C12, 'B-2', 8000, cp('X-1', '2024-05-01'), { memo: 'rent' }), 'seq', money('APPROVE', ['NONE'], [], 42000)],      // exactly 80% is not "more than 80"
    [{ seq: 9, ts: T(D, '23:20'), type: 'BENEFICIARY_ADD', customer: C13, beneficiary: { account_id: 'X-7', bank: 'Other Bank', name: 'New friend' } }, 'seq', ACK],
    [xfer(10, '23:30', D, C13, 'B-3', 20000, cp('X-7'), { memo: 'monthly help' }), 'seq', money('HOLD', ['SOCIAL_ENGINEERING_SCAM'], ['R-SE-BEN'], 280000)],  // 10 min after adding X-7
    [xfer(11, '23:55', D, C13, 'B-3', 15000, cp('X-7'), { memo: 'Lottery WIN fee' }), 'seq', money('HOLD', ['SOCIAL_ENGINEERING_SCAM'], ['R-SE-MEMO'], 265000)], // 35 min: R-SE-BEN off; memo matches ignoring case
    [xfer(12, '23:56', D, C13, 'B-3', 5000, cp('X-8', '2023-01-01')), 'seq', money('APPROVE', ['NONE'], [], 260000)],                                       // null memo matches nothing
    [{ seq: 13, ts: T(D, '23:58'), type: 'SALARY_CREDIT', customer: C12, account_id: 'B-2', amount: 1000, source: 'ACME' }, 'seq', money('APPROVE', ['NONE'], [], 43000)],
    [{ seq: 14, ts: T(D, '23:59'), type: 'SESSION_END' }, 'seq', ACK],
  ]);
  fs.writeFileSync(path.join(__dirname, '..', 'fixtures', 'Night_Watch_Hard_2.json'), JSON.stringify(n, null, 1));
}

// ===================================================================== Night 3: account takeover, delivery chaos, bad requests
{
  const D = '16';
  const C21 = cust('C-21'), C22 = cust('C-22');
  const rules = { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [
    { id: 'R-ATO-02', priority: 10, enabled: true, text: "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules." },
    { id: 'R-ATO-03', priority: 20, enabled: true, text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.' },
  ] };
  const accounts = [{ account_id: 'D-1', customer_id: 'C-21', balance: 120000 }, { account_id: 'D-2', customer_id: 'C-22', balance: 30000 }];
  const login = (seq, hm, c, success) => ({ seq, ts: T(D, hm), type: 'LOGIN', customer: c, device_id: 'D-evil', geo: 'Dhaka', success });
  const e6 = xfer(6, '22:55', D, C21, 'D-1', 2000, cp('X-NEW2'));
  const e13 = xfer(13, '23:20', D, C22, 'D-2', 100, cp('X-OK', '2024-01-01'));
  const n = night('HARD-3 account takeover, delivery chaos, bad requests', 'H3', D, [
    [start(D, 3, 800, accounts, rules), 'seq', ACK],
    [login(3, '22:41', C21, false), 'ooo', ACK, 0],
    [login(2, '22:40', C21, false), 'ooo', ACK, 0],
    [{ seq: 4, ts: T(D, '22:45'), type: 'SIM_SWAP', customer: C21 }, 'seq', ACK],
    // 7, 6, 5 arrive in reverse; must be decided in seq order
    [{ seq: 7, ts: T(D, '22:56'), type: 'MFS_CASHOUT', customer: C21, account_id: 'D-1', amount: 1000, agent_id: 'AG-1', geo: 'Dhaka', memo: null }, 'ooo', money('DECLINE', ['ACCOUNT_FROZEN'], [], 110000), 1],
    [e6, 'ooo', money('DECLINE', ['ACCOUNT_TAKEOVER'], ['R-ATO-02'], 110000, [{ type: 'FREEZE', account_id: 'D-1' }]), 1], // 1 outgoing payment (seq 5) in last 10 min; stops
    [xfer(5, '22:50', D, C21, 'D-1', 10000, cp('X-NEW')), 'ooo', money('HOLD', ['ACCOUNT_TAKEOVER'], ['R-ATO-03'], 110000), 1], // 2 failed logins + SIM swap 5 min ago
    [{ ...e6, received_at: T(D, '22:58') }, 'seq', money('DECLINE', ['ACCOUNT_TAKEOVER'], ['R-ATO-02'], 110000, [{ type: 'FREEZE', account_id: 'D-1' }])],
    [{ ...e6, amount: 2001 }, 'seq', errBody(409, 'PAYLOAD_MISMATCH')],
    [{ seq: 8, ts: T(D, '22:57'), type: 'ANALYST_VERDICT', ref_seq: 5, verdict: 'FRAUD' }, 'seq', ACK],          // releases 10000 back to D-1
    [xfer(9, '23:00', D, C22, 'D-2', 3000, cp('X-NEW', '2025-03-01')), 'seq', money('APPROVE', ['NONE'], [], 27000)], // no SIM swap for C-22
    [{ seq: 10, ts: T(D, '23:05'), type: 'SALARY_CREDIT', customer: C21, account_id: 'D-1', amount: 5000, source: 'ACME' }, 'seq', money('APPROVE', ['NONE'], [], 125000)],
    // seq 11 never arrives in time: 12 waits gap_timeout_ms (800) then 11 is given up; late 11 is STALE_SEQ
    [login(12, '23:10', C22, true), 'seq', ACK],
    [login(11, '23:09', C22, true), 'seq', errBody(409, 'STALE_SEQ')],
    // bad requests are rejected without using up seq 13
    [{ ...e13, amount: -5 }, 'seq', errBody(400, 'INVALID_FIELD')],
    [{ ...e13, rail: null }, 'seq', errBody(400, 'MISSING_FIELD')],
    [{ ...e13, type: 'WIRE' }, 'seq', errBody(400, 'UNKNOWN_TYPE')],
    [{ ...e13, account_id: 'D-99' }, 'seq', errBody(400, 'UNKNOWN_ACCOUNT')],
    [{ ...e13, ts: '2026-12-16T23:20:00Z' }, 'seq', errBody(400, 'INVALID_FIELD')],
    [e13, 'seq', money('APPROVE', ['NONE'], [], 26900)],
    [{ seq: 14, ts: T(D, '23:30'), type: 'SESSION_END' }, 'seq', ACK],
  ]);
  fs.writeFileSync(path.join(__dirname, '..', 'fixtures', 'Night_Watch_Hard_3.json'), JSON.stringify(n, null, 1));
}
console.log('wrote fixtures/Night_Watch_Hard_1.json, _2.json, _3.json');
