'use strict';
const assert = require('assert');
const { parseRuleText } = require('../src/parser');
const L = (fact, op, value) => ({ fact, op, value });
const H = (r, stop = false) => ({ decision: 'HOLD', reason: r, freeze: false });
const cases = [
 ['If both the customer\'s latest successful login was 5 minutes ago or less and the transfer is going to a payee they have never paid before, hold it as an account takeover and keep checking the rest.',
   { all: [L('f.mins_since_login','lte',5), L('counterparty.is_new','eq',true)] }, H('ACCOUNT_TAKEOVER'), false],
 ['Hold it for the analysts as mule activity. Do this when the sum of the amounts of earlier transfers or logins by the same customer in the 60 minutes before this one is more than 200000 Taka. Keep checking the rest.',
   { all: [L('f.cust_amt_60m','gt',200000)] }, H('MULE_ACTIVITY'), false],
 ['If the number of earlier transfers or MFS cash-outs from the same device of at least 10000 Taka in the 60 minutes before this one is 2 or more, hold it as an account takeover and keep checking the rest.',
   { all: [L('f.dev_big_60m','gte',2)] }, H('ACCOUNT_TAKEOVER'), false],
 ['If the number of different accounts that sent transfers to the same payee account in the 60 minutes before this one, not counting this one, is 4 or more, hold it as mule activity and keep checking the rest.',
   { all: [L('f.payers_60m','gte',4)] }, H('MULE_ACTIVITY'), false],
 ['If the number of different accounts that sent transfers to the same payee account in the 60 minutes before this one, this one included, is 4 or more, hold it as mule activity and keep checking the rest.',
   { all: [L('f.senders_to_cp_60m','gte',4)] }, H('MULE_ACTIVITY'), false],
 ['If the memo of the latest earlier transfer or MFS cash-out from the same account contains any of these, ignoring case: "gift", "প্রাইজ", hold it as a social engineering scam and keep checking the rest.',
   { all: [L('f.last_out_memo','contains_any',['gift','প্রাইজ'])] }, H('SOCIAL_ENGINEERING_SCAM'), false],
 ['If the memo of the latest earlier transfer from the same account is "Cash", hold it as a social engineering scam and keep checking the rest.',
   { all: [L('f.last_memo','eq','Cash')] }, H('SOCIAL_ENGINEERING_SCAM'), false],
 ['If the new device of the customer\'s latest device change is something other than the device used for this transfer, hold it as an account takeover and keep checking the rest.', null, null, null], // device vs field: not expressible (values are literals) — skip
 ['If it was made away from the customer\'s home city and it is an MFS cash-out, hold it as mule activity and keep checking the rest.',
   { all: [L('txn.geo_is_home','eq',false), L('event.type','eq','MFS_CASHOUT')] }, H('MULE_ACTIVITY'), false],
 ['If whether the event was made in the customer\'s home city is false, hold it as mule activity and keep checking the rest.',
   { all: [L('txn.geo_is_home','eq',false)] }, H('MULE_ACTIVITY'), false],
 ['If the customer first paid this payee 2 days ago or less, approve it with no fraud reason and keep checking the rest.',
   { all: [L('counterparty.first_seen_days','lte',2)] }, { decision:'APPROVE', reason:'NONE', freeze:false }, false],
 ['If the event type is one of a transfer or an MFS cash-out and the amount is -5 or more, hold it as mule activity and keep checking the rest.',
   { all: [L('event.type','in',['MFS_CASHOUT','TRANSFER']), L('event.amount','gte',-5)] }, H('MULE_ACTIVITY'), false],
 ['Decline it as mule activity, freeze the account and don\'t check any further rules when all of these are met: the account is less than 30 days old; any one of these: the payee\'s bank is "Eastern Bank", the payee\'s name contains any of these, ignoring case: "traders"; and the transfer was sent by NPSB.',
   { all: [L('event.customer.account_age_days','lt',30), { any: [L('event.counterparty.bank','eq','Eastern Bank'), L('event.counterparty.name','contains_any',['traders'])] }, L('event.rail','eq','NPSB')] }, { decision:'DECLINE', reason:'MULE_ACTIVITY', freeze:true }, true],
 ['If all of an empty list of conditions are met, which is always true, approve it with no fraud reason and keep checking the rest.',
   { all: [] }, { decision:'APPROVE', reason:'NONE', freeze:false }, false],
 ['If the merchant category is one of an empty list of values, which is never true, decline it as card testing and keep checking the rest.',
   { all: [L('event.merchant.category','in',[])] }, { decision:'DECLINE', reason:'CARD_TESTING', freeze:false }, false],
 ['If the number of earlier card payments with the same card in the 5 minutes before this one is 4 or more, decline it as card testing and keep checking the rest.',
   { all: [L('f.card_cnt_5m','gte',4)] }, { decision:'DECLINE', reason:'CARD_TESTING', freeze:false }, false],
 ['If the number of different devices the customer logged in from in the 60 minutes before this one is 3 or more, hold it as an account takeover and keep checking the rest.',
   { all: [L('f.devices_60m','gte',3)] }, H('ACCOUNT_TAKEOVER'), false],
 ['If the number of different customers who logged in or made transfers on the same device in the 60 minutes before this one is 2 or more, hold it as an account takeover and keep checking the rest.',
   { all: [L('f.dev_people_60m','gte',2)] }, H('ACCOUNT_TAKEOVER'), false],
 ['If the total amount of earlier transfers from the same account to payees it had never paid before in the 90 minutes before this one is 50000 or more, hold it as a social engineering scam and keep checking the rest.',
   { all: [L('f.out_new_sum_90m','gte',50000)] }, H('SOCIAL_ENGINEERING_SCAM'), false],
 ['If the total of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this event, including this one, is 60000 or more, hold it as mule activity and keep checking the rest.',
   { all: [L('f.out_sum_30m_inc','gte',60000)] }, H('MULE_ACTIVITY'), false],
 ['If the minutes since the latest outgoing payment (transfer, MFS cash-out, card payment or bill payment) from the same account are 1 or less, hold it as mule activity and keep checking the rest.',
   { all: [L('f.mins_since_out','lte',1)] }, H('MULE_ACTIVITY'), false],
 ['If the customer\'s password was last reset 30 minutes ago or less and the customer\'s last failed login was 10 minutes ago or less, decline it as an account takeover and don\'t check any further rules.',
   { all: [L('f.mins_since_reset','lte',30), L('f.mins_since_fail','lte',10)] }, { decision:'DECLINE', reason:'ACCOUNT_TAKEOVER', freeze:false }, true],
 ['If it is not the case that the merchant\'s country is "BD", and the card was used online, hold it as card testing and keep checking the rest.',
   { all: [{ not: L('event.merchant.country','eq','BD') }, L('event.entry_mode','eq','ONLINE')] }, H('CARD_TESTING'), false],
 ['If the customer\'s home city is "Rajshahi" and the place this event was made is "Dhaka", hold it as an account takeover and keep checking the rest.',
   { all: [L('event.customer.home_geo','eq','Rajshahi'), L('event.geo','eq','Dhaka')] }, H('ACCOUNT_TAKEOVER'), false],
 ['If the number of earlier MFS cash-outs by the same customer in the 60 minutes before this one is 3 or more, hold it as mule activity and keep checking the rest.',
   { all: [L('f.cash_count_60m','gte',3)] }, H('MULE_ACTIVITY'), false],
 ['If the number of earlier MFS cash-outs from the same account in the 10 minutes before this one is 3 or more, hold it as mule activity and keep checking the rest.',
   { all: [L('f.cashouts_10m','gte',3)] }, H('MULE_ACTIVITY'), false],
 ['If the number of earlier bill payments from the same account in the 20 minutes before this one is 5 or more, hold it as mule activity and keep checking the rest.',
   { all: [L('f.bills_20m','gte',5)] }, H('MULE_ACTIVITY'), false],
 ['If the largest amount among the earlier transfers from the same account in the 60 minutes before this one is 5000 or less and the amount is 40000 or more, hold it as an account takeover and keep checking the rest.',
   { all: [L('f.tr_max_60m','lte',5000), L('event.amount','gte',40000)] }, H('ACCOUNT_TAKEOVER'), false],
 ['If the customer has failed to log in 3 or more times in the 25 minutes before this one, hold it as an account takeover and keep checking the rest.',
   { all: [L('f.failed_25m','gte',3)] }, H('ACCOUNT_TAKEOVER'), false],
 ['If the number of different agents among the MFS cash-outs of the same account in the 90 minutes before this one is 2 or more, hold it as mule activity and keep checking the rest.',
   { all: [L('f.agents_90m','gte',2)] }, H('MULE_ACTIVITY'), false],
 ['If the password reset method of the customer\'s latest password reset is "CALL_CENTER" and the hour is 1 or more, hold it as an account takeover and keep checking the rest.',
   { all: [L('f.last_reset_method','eq','CALL_CENTER'), L('txn.hour','gte',1)] }, H('ACCOUNT_TAKEOVER'), false],
 ['If the customer is a student and the transfer was sent over BEFTN, hold it as mule activity and keep checking the rest.',
   { all: [L('event.customer.segment','eq','STUDENT'), L('event.rail','eq','BEFTN')] }, H('MULE_ACTIVITY'), false],
];
let pass = 0, fail = 0;
for (const [text, when, then, stop] of cases) {
  if (!when) continue;
  let g; try { g = parseRuleText(text); } catch (e) { g = { error: e.message }; }
  try { assert.deepStrictEqual(g.when, when); assert.deepStrictEqual(g.then, then); assert.strictEqual(g.stop, stop); pass++; }
  catch (e) { fail++; console.log('FAIL:', text.slice(0, 100)); console.log('  got :', JSON.stringify({ when: g.when, then: g.then, stop: g.stop, err: g.error })); console.log('  want:', JSON.stringify(when)); if (g._debug) console.log('  cond:', g._debug.cond); }
}
console.log(`${pass} passed, ${fail} failed`);
