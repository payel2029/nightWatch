'use strict';
// Regression cases for parses that used to come out wrong while marked confident,
// plus checks that rules the parser can't fully link are NOT marked confident (so the LLM sees them).
const assert = require('assert');
const { parseRuleText } = require('../src/parser');
const L = (fact, op, value) => ({ fact, op, value });
const H = (r) => ({ decision: 'HOLD', reason: r, freeze: false });
const D = (r, freeze = false) => ({ decision: 'DECLINE', reason: r, freeze });

const cases = [
  // a count after "for" used to be taken as the amount filter
  ['If the card has been used for 3 or more card payments of no more than 100 Taka each in the 10 minutes before this one, not counting this one, decline it as card testing and don\'t check any further rules.',
    { all: [L('f.small_card_10m', 'gte', 3)] }, D('CARD_TESTING'), true],
  // two conditions used to be swallowed into one undefined fact
  ['If the customer\'s latest password reset was done by "CALL_CENTER" and their SIM was swapped 30 minutes ago or less, decline it as an account takeover and don\'t check any further rules.',
    { all: [L('f.last_reset_method', 'eq', 'CALL_CENTER'), L('f.mins_since_sim_swap', 'lte', 30)] }, D('ACCOUNT_TAKEOVER'), true],
  // a shared subject used to drop the first comparison
  ['If the hour on a Dhaka clock when this happened is at least 1 and less than 5, hold it as an account takeover and keep checking the rest.',
    { all: [L('txn.hour', 'gte', 1), L('txn.hour', 'lt', 5)] }, H('ACCOUNT_TAKEOVER'), false],
  // amount filter must still be found when the count comes first
  ['If the account has sent 2 or more transfers or MFS cash-outs of at least 10000 Taka from the same device in the 60 minutes before this one, hold it as an account takeover and keep checking the rest.',
    { all: [L('f.dev_big_60m', 'gte', 2)] }, H('ACCOUNT_TAKEOVER'), false],
  // a sum compared with a Taka value is the main comparison, not a filter
  ['If the total amount the account sent in transfers, MFS cash-outs, card payments or bill payments in the 30 minutes before this one is more than 90000 Taka, hold it as mule activity and keep checking the rest.',
    { all: [L('f.out_sum_30m', 'gt', 90000)] }, H('MULE_ACTIVITY'), false],
  // "hold" as a verb in a group header must not be read as the HOLD outcome
  ['If all of these hold: the amount is at least 5000 Taka, and the largest amount among the card payments made with the same card in the 30 minutes before this one, not counting this one, is less than 200 Taka, decline it as card testing and don\'t check any further rules.',
    { all: [L('event.amount', 'gte', 5000), L('f.card_max_30m', 'lt', 200)] }, D('CARD_TESTING'), true],
  ['Hold it as card testing and keep checking the rest when both of these hold: the largest amount among the card payments made with the same card in the 30 minutes before this one, not counting this one, is less than 200 Taka, and the amount is at least 5000 Taka.',
    { all: [L('f.card_max_30m', 'lt', 200), L('event.amount', 'gte', 5000)] }, H('CARD_TESTING'), false],
  // an undefined window stays a single missing fact, and that is a confident parse
  ['If the customer has failed to log in 2 or more times in the 15 minutes before this event, hold it for the analysts as an account takeover, and keep checking the rest.',
    'UNDEF', H('ACCOUNT_TAKEOVER'), false],
];

// texts with a part the parser cannot link must not be marked confident
const notConfident = [
  'If the risk score of this transfer is more than 80, decline it as an account takeover and don\'t check any further rules.',
  'If the merchant\'s country is something other than "BD" and the card was used "ONLINE", hold it as card testing and keep checking the rest.',
];

let pass = 0, fail = 0;
for (const [text, when, then, stop] of cases) {
  let g; try { g = parseRuleText(text); } catch (e) { g = { error: e.message }; }
  try {
    if (when === 'UNDEF') {
      assert.strictEqual(g.when.all.length, 1);
      assert.ok(g.when.all[0].fact.startsWith('undefined:'), 'expected one undefined fact');
    } else {
      // nested all-groups mean the same thing; compare flattened
      assert.deepStrictEqual(flatten(g.when), when);
    }
    assert.deepStrictEqual(g.then, then);
    assert.strictEqual(g.stop, stop);
    assert.strictEqual(g.confident, true, 'should be confident');
    pass++;
  } catch (e) {
    fail++;
    console.log('FAIL:', text.slice(0, 100)); console.log('  ', e.message);
    console.log('  got :', JSON.stringify({ when: g.when, then: g.then, stop: g.stop, conf: g.confident, err: g.error }));
  }
}
for (const text of notConfident) {
  const g = parseRuleText(text);
  if (g.confident === false) pass++;
  else { fail++; console.log('FAIL (should not be confident):', text.slice(0, 100)); console.log('  got:', JSON.stringify(g.when)); }
}

function flatten(c) {
  if (c.all) return { all: c.all.flatMap((x) => { const f = flatten(x); return f.all ? f.all : [f]; }) };
  if (c.any) return { any: c.any.map(flatten) };
  if (c.not) return { not: flatten(c.not) };
  return c;
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
