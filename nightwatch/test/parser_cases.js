'use strict';
// Parser checks: text → expected compiled rule (from Rule Language §1.7 + convention-following variants)
const assert = require('assert');
const { parseRuleText } = require('../src/parser');
const L = (fact, op, value) => ({ fact, op, value });
const cases = [
 { text: "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
   when: { all: [L('f.mins_since_sim_swap','lte',60), L('counterparty.is_new','eq',true), { any: [L('event.amount','gte',50000), L('f.out_count_10m','gte',1)] }] }, then: { decision:'DECLINE', reason:'ACCOUNT_TAKEOVER', freeze:true }, stop:true },
 { text: "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
   when: { all: [L('f.mins_since_sim_swap','lte',60), L('counterparty.is_new','eq',true), { any: [L('event.amount','gte',50000), L('f.out_count_10m','gte',1)] }] }, then: { decision:'DECLINE', reason:'ACCOUNT_TAKEOVER', freeze:true }, stop:true },
 { text: "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.",
   when: { all: [L('f.failed_logins_45m','gte',2), L('f.mins_since_sim_swap','lte',60)] }, then: { decision:'HOLD', reason:'ACCOUNT_TAKEOVER', freeze:false }, stop:false },
 { text: 'If the memo contains any of these, ignoring case: "invest", "bonus" or "lottery", and the customer is aged 60 or more, hold it as a social engineering scam and keep checking the rest.',
   when: { all: [L('event.memo','contains_any',['invest','bonus','lottery']), L('event.customer.age_band','eq','60+')] }, then: { decision:'HOLD', reason:'SOCIAL_ENGINEERING_SCAM', freeze:false }, stop:false },
 { text: 'Hold it as card testing and keep checking the rest when the number of earlier card payments on the same card in the 10 minutes before this one of 100 Taka or less is 3 or more, and the merchant\'s country is none of these: "BD".',
   when: { all: [L('f.small_card_10m','gte',3), L('event.merchant.country','not_in',['BD'])] }, then: { decision:'HOLD', reason:'CARD_TESTING', freeze:false }, stop:false },
 { text: "If the customer was last active 365 days ago or more and the amount is more than 80 percent of their average monthly outgoing amount, decline it as a dormant reactivation and don't check any further rules.",
   when: { all: [L('event.customer.last_active_days','gte',365), L('txn.amount_pct_of_monthly_avg','gt',80)] }, then: { decision:'DECLINE', reason:'DORMANT_REACTIVATION', freeze:false }, stop:true },
 { text: "If the number of different accounts that sent transfers to the same payee account in the 15 minutes before this event, including this one, is 3 or more, decline it as mule activity, freeze the account, and keep checking the rest.",
   when: { all: [L('f.senders_15m','gte',3)] }, then: { decision:'DECLINE', reason:'MULE_ACTIVITY', freeze:true }, stop:false },
 { text: "Approve it with no fraud reason and don't check any further rules if it is not the case that either the transfer was sent by RTGS or the amount is less than 1000.",
   when: { not: { any: [L('event.rail','eq','RTGS'), L('event.amount','lt',1000)] } }, then: { decision:'APPROVE', reason:'NONE', freeze:false }, stop:true },
 { text: "If the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one is 100000 Taka or more, hold it as mule activity and keep checking the rest.",
   when: { all: [L('f.out_sum_30m','gte',100000)] }, then: { decision:'HOLD', reason:'MULE_ACTIVITY', freeze:false }, stop:false },
 { text: "If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 45 minutes before this one is 2 or more, hold it as mule activity and keep checking the rest.",
   when: { all: [L('undefined:', 'gte', 2)] }, then: { decision:'HOLD', reason:'MULE_ACTIVITY', freeze:false }, stop:false, undef: true },
 { text: 'If the customer\'s risk score is 80 or more, decline it as an account takeover and don\'t check any further rules.',
   when: { all: [L('unknown:', 'gte', 80)] }, then: { decision:'DECLINE', reason:'ACCOUNT_TAKEOVER', freeze:false }, stop:true, undef: true },
 { text: 'If whether the payee is new equals the number 1, hold it as mule activity and keep checking the rest.',
   when: { all: [L('counterparty.is_new','eq',1)] }, then: { decision:'HOLD', reason:'MULE_ACTIVITY', freeze:false }, stop:false },
 { text: 'If all of these are met: the memo is missing or null, the payee has been confirmed as a fraudster by the analysts, and the hour on a Dhaka clock is 2 or less, then decline it as mule activity and freeze the account, and don\'t check any further rules.',
   when: { all: [L('event.memo','is_missing',null), L('counterparty.confirmed_fraud','eq',true), L('txn.hour','lte',2)] }, then: { decision:'DECLINE', reason:'MULE_ACTIVITY', freeze:true }, stop:true },
 { text: 'If the customer\'s segment is one of elderly or student and the minutes since this customer last added this payee as a beneficiary are 30 or less, hold it as a social engineering scam and keep checking the rest.',
   when: { all: [L('event.customer.segment','in',['ELDERLY','STUDENT']), L('counterparty.mins_since_beneficiary_add','lte',30)] }, then: { decision:'HOLD', reason:'SOCIAL_ENGINEERING_SCAM', freeze:false }, stop:false },
 { text: 'Decline it as mule activity and keep checking the rest if the number of different agents among the MFS cash-outs of the same account in the 90 minutes before this one, counting this one, is 3 or more.',
   when: { all: [L('f.agents_90m','gte',3)] }, then: { decision:'DECLINE', reason:'MULE_ACTIVITY', freeze:false }, stop:false },
 { text: 'If the largest amount among the earlier card payments of the same card in the 30 minutes before this one is less than 500 and the amount is 20000 or more, decline it as card testing and keep checking the rest.',
   when: { all: [L('f.card_max_30m','lt',500), L('event.amount','gte',20000)] }, then: { decision:'DECLINE', reason:'CARD_TESTING', freeze:false }, stop:false },
 { text: 'If the place where it was made is not the customer\'s home city... ', skip: true },
 { text: 'If the balance the customer could still spend is less than the number 5000 and the method of the customer\'s latest password reset is "CALL_CENTER", hold it as an account takeover and keep checking the rest.',
   when: { all: [L('account.balance','lt',5000), L('f.last_reset_method','eq','CALL_CENTER')] }, then: { decision:'HOLD', reason:'ACCOUNT_TAKEOVER', freeze:false }, stop:false },
 { text: 'If the customer\'s failed logins on the same device in the 30 minutes before this one number 3 or more, hold it as an account takeover and keep checking the rest.',
   when: { all: [L('f.dev_fail_30m','gte',3)] }, then: { decision:'HOLD', reason:'ACCOUNT_TAKEOVER', freeze:false }, stop:false },
 { text: 'If any one of these is true: the rail is something other than NPSB, the merchant category is "GROCERY", or the amount is 0 or less, approve it with no fraud reason and keep checking the rest.',
   when: { any: [L('event.rail','neq','NPSB'), L('event.merchant.category','eq','GROCERY'), L('event.amount','lte',0)] }, then: { decision:'APPROVE', reason:'NONE', freeze:false }, stop:false },
];
let pass = 0, fail = 0;
const strip = (n) => JSON.parse(JSON.stringify(n, (k, v) => (k === 'fact' && /^(unknown|undefined):/.test(v) ? v.split(':')[0] + ':' : v)));
for (const c of cases) {
  if (c.skip) continue;
  let got;
  try { got = parseRuleText(c.text); } catch (e) { got = { error: e.message }; }
  const g = got.error ? got : { when: strip(got.when), then: got.then, stop: got.stop };
  let expWhen = c.when;
  if (c.undef) expWhen = strip(c.when);
  try {
    assert.deepStrictEqual(g.when, expWhen); assert.deepStrictEqual(g.then, c.then); assert.strictEqual(g.stop, c.stop);
    pass++;
  } catch (e) {
    fail++;
    console.log('FAIL:', c.text.slice(0, 90));
    console.log('  got :', JSON.stringify(g));
    console.log('  want:', JSON.stringify({ when: expWhen, then: c.then, stop: c.stop }));
    if (got._debug) console.log('  cond:', got._debug.cond);
  }
}
console.log(`${pass} passed, ${fail} failed`);
