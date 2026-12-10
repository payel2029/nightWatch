'use strict';
// New wordings written from Rule Language §1.7 and the keyword table (not taken from the parser's own cases).
const { parseRuleText } = require('../src/parser');
const L = (fact, op, value) => ({ fact, op, value });
const all = (...c) => ({ all: c });
const any = (...c) => ({ any: c });
const T = (decision, reason, freeze = false) => ({ decision, reason, freeze });
const cases = [
  ['A card_max_120m inc', 'Hold it for the analysts as card testing and keep checking the rest if the largest amount among the earlier card payments of the same card in the 120 minutes before this one, counting this one, is 50000 or more.',
    all(L('f.card_max_120m', 'gte', 50000)), T('HOLD', 'CARD_TESTING'), false],
  ['B agents_90m', 'If the number of different agents among the MFS cash-outs of the same account in the 90 minutes before this one, including this one, is at least 3, decline it as mule activity and don\'t check any further rules.',
    all(L('f.agents_90m', 'gte', 3)), T('DECLINE', 'MULE_ACTIVITY'), true],
  ['C out_new_sum_90m', 'If the total amount of the earlier transfers from the same account to payees this customer had never paid before, in the 90 minutes before this one, is more than 100000, hold it as an account takeover and keep checking the rest.',
    all(L('f.out_new_sum_90m', 'gt', 100000)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['D payers_60m exc', 'Decline it as mule activity, freeze the account, and keep checking the rest when the number of different accounts that sent transfers to the same payee account in the 60 minutes before this event, not counting this one, is 4 or more.',
    all(L('f.payers_60m', 'gte', 4)), T('DECLINE', 'MULE_ACTIVITY', true), false],
  ['E senders_to_cp_60m inc', 'Decline it as mule activity, freeze the account, and keep checking the rest when the number of different accounts that sent transfers to the same payee account in the 60 minutes before this event, including this one, is 4 or more.',
    all(L('f.senders_to_cp_60m', 'gte', 4)), T('DECLINE', 'MULE_ACTIVITY', true), false],
  ['F dev_big_60m', 'If the number of earlier transfers or MFS cash-outs of at least 10000 Taka from the same device in the 60 minutes before this one is 2 or more, hold it as mule activity and keep checking the rest.',
    all(L('f.dev_big_60m', 'gte', 2)), T('HOLD', 'MULE_ACTIVITY'), false],
  ['G cust_amt_60m', 'If the total amount of the earlier transfers or logins of the same customer in the 60 minutes before this one is 200000 or more, hold it as an account takeover and keep checking the rest.',
    all(L('f.cust_amt_60m', 'gte', 200000)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['H last_out_memo contains', 'If the memo of the latest earlier transfer or MFS cash-out of the same account contains any of these, ignoring case: "gift", "à¦ªà§à¦°à¦¸à§à¦•à¦¾à¦°", hold it as a social engineering scam and keep checking the rest.',
    all(L('f.last_out_memo', 'contains_any', ['gift', 'à¦ªà§à¦°à¦¸à§à¦•à¦¾à¦°'])), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['I reset method + sim', 'If the method of the customer\'s latest password reset is "CALL_CENTER" and the customer\'s SIM was swapped 30 minutes ago or less, decline it as an account takeover, freeze the account, and don\'t check any further rules.',
    all(L('f.last_reset_method', 'eq', 'CALL_CENTER'), L('f.mins_since_sim_swap', 'lte', 30)), T('DECLINE', 'ACCOUNT_TAKEOVER', true), true],
  ['J typed string', 'If the amount is equal to the string "7000", approve it with no fraud reason and keep checking the rest.',
    all(L('event.amount', 'eq', '7000')), T('APPROVE', 'NONE'), false],
  ['L not both', 'Approve it with no fraud reason and don\'t check any further rules if it is not the case that both the transfer was sent by RTGS and the amount is less than 1000.',
    { not: all(L('event.rail', 'eq', 'RTGS'), L('event.amount', 'lt', 1000)) }, T('APPROVE', 'NONE'), true],
  ['M is_missing', 'If the memo is missing or null and the amount is more than 20000, hold it as a social engineering scam and keep checking the rest.',
    all(L('event.memo', 'is_missing', null), L('event.amount', 'gt', 20000)), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['N none of one + enum', 'If the merchant\'s country is none of these: "BD", and the card was used online, hold it as card testing and keep checking the rest.',
    all(L('event.merchant.country', 'not_in', ['BD']), L('event.entry_mode', 'eq', 'ONLINE')), T('HOLD', 'CARD_TESTING'), false],
  ['O empty list', 'If the merchant\'s category is one of an empty list of values, which is never true, decline it as card testing and keep checking the rest.',
    all(L('event.merchant.category', 'in', [])), T('DECLINE', 'CARD_TESTING'), false],
  ['P empty group', 'If all of an empty list of conditions are met, which is always true, approve it with no fraud reason and keep checking the rest.',
    all(), T('APPROVE', 'NONE'), false],
  ['Q age + rail', 'If the customer is aged 60 or more and the transfer was sent by NPSB, hold it as a social engineering scam and keep checking the rest.',
    all(L('event.customer.age_band', 'eq', '60+'), L('event.rail', 'eq', 'NPSB')), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['R hour range', 'If the hour on a Dhaka clock is at least 1 and the hour on a Dhaka clock is 4 or less, hold it as an account takeover and keep checking the rest.',
    all(L('txn.hour', 'gte', 1), L('txn.hour', 'lte', 4)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['T first_seen_days', 'If the customer first paid this payee 3 days ago or less, hold it as mule activity and keep checking the rest.',
    all(L('counterparty.first_seen_days', 'lte', 3)), T('HOLD', 'MULE_ACTIVITY'), false],
  ['U mins_since_out', 'If the minutes since the latest earlier outgoing payment (a transfer, MFS cash-out, card payment or bill payment) of the same account are 2 or less, hold it as mule activity and keep checking the rest.',
    all(L('f.mins_since_out', 'lte', 2)), T('HOLD', 'MULE_ACTIVITY'), false],
  ['V new_device', 'If the new device of the customer\'s latest device change is "D-9", decline it as an account takeover and keep checking the rest.',
    all(L('f.new_device', 'eq', 'D-9')), T('DECLINE', 'ACCOUNT_TAKEOVER'), false],
  ['W devices_60m', 'If the number of different devices among the earlier logins of the same customer in the 60 minutes before this one is 3 or more, hold it as an account takeover and keep checking the rest.',
    all(L('f.devices_60m', 'gte', 3)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['X dev_people_60m', 'If the number of different customers among the earlier logins or transfers of the same device in the 60 minutes before this one is 2 or more, hold it as an account takeover and keep checking the rest.',
    all(L('f.dev_people_60m', 'gte', 2)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['Y undefined window', 'If the customer has failed to log in 3 or more times in the 40 minutes before this event, decline it as an account takeover and keep checking the rest.',
    'UNDEFINED', T('DECLINE', 'ACCOUNT_TAKEOVER'), false],
  ['Z out_sum_30m_inc', 'If the total amount of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one, including this one, is 80000 or more, hold it as mule activity and keep checking the rest.',
    all(L('f.out_sum_30m_inc', 'gte', 80000)), T('HOLD', 'MULE_ACTIVITY'), false],
  ['AA cash_count_60m', 'If the number of earlier MFS cash-outs of the same customer in the 60 minutes before this one is 3 or more, hold it as mule activity and keep checking the rest.',
    all(L('f.cash_count_60m', 'gte', 3)), T('HOLD', 'MULE_ACTIVITY'), false],
  ['AB mins_since_login', 'If the customer\'s latest successful login was 5 minutes ago or less and the amount is at least 30000, hold it as an account takeover and keep checking the rest.',
    all(L('f.mins_since_login', 'lte', 5), L('event.amount', 'gte', 30000)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['AC two sentences', 'Decline it as a dormant reactivation and don\'t check any further rules. This applies when the customer was last active 400 days ago or more.',
    all(L('event.customer.last_active_days', 'gte', 400)), T('DECLINE', 'DORMANT_REACTIVATION'), true],
  ['AG bills_20m', 'If the number of earlier bill payments of the same account in the 20 minutes before this one is 4 or more, hold it as mule activity and keep checking the rest.',
    all(L('f.bills_20m', 'gte', 4)), T('HOLD', 'MULE_ACTIVITY'), false],
  ['AH card_cnt_5m', 'If the number of earlier card payments of the same card in the 5 minutes before this one is 2 or more, hold it as card testing and keep checking the rest.',
    all(L('f.card_cnt_5m', 'gte', 2)), T('HOLD', 'CARD_TESTING'), false],
  ['AI negative', 'If the amount is more than -5, approve it with no fraud reason and keep checking the rest.',
    all(L('event.amount', 'gt', -5)), T('APPROVE', 'NONE'), false],
  ['AJ either both', 'If either both the transfer was sent by RTGS and the amount is 500000 or more, or the payee has been confirmed as a fraudster by the analysts, decline it as mule activity and don\'t check any further rules.',
    any(all(L('event.rail', 'eq', 'RTGS'), L('event.amount', 'gte', 500000)), L('counterparty.confirmed_fraud', 'eq', true)), T('DECLINE', 'MULE_ACTIVITY'), true],
  ['AK cp_senders_30m', 'If the number of different accounts that sent transfers to the same payee account in the 30 minutes before this event, including this one, is 5 or more, decline it as mule activity and keep checking the rest.',
    all(L('f.cp_senders_30m', 'gte', 5)), T('DECLINE', 'MULE_ACTIVITY'), false],
  ['AL tr_max_60m', 'If the largest amount among the earlier transfers of the same account in the 60 minutes before this one is less than 1000 and the amount is 40000 or more, hold it as an account takeover and keep checking the rest.',
    all(L('f.tr_max_60m', 'lt', 1000), L('event.amount', 'gte', 40000)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['AM cash_max_45m', 'If the largest amount among the earlier MFS cash-outs of the same account in the 45 minutes before this one is 20000 or more, hold it as mule activity and keep checking the rest.',
    all(L('f.cash_max_45m', 'gte', 20000)), T('HOLD', 'MULE_ACTIVITY'), false],
  ['AN segment neq', 'If the customer\'s segment is something other than business and the amount is at least 100000, hold it as mule activity and keep checking the rest.',
    all(L('event.customer.segment', 'neq', 'BUSINESS'), L('event.amount', 'gte', 100000)), T('HOLD', 'MULE_ACTIVITY'), false],
  ['AP balance', 'If what the customer could still spend from the account just before this event is less than 5000, hold it as a social engineering scam and keep checking the rest.',
    all(L('account.balance', 'lt', 5000)), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['AQ any one of these', 'Hold it as an account takeover and keep checking the rest when any one of these is true: the customer\'s SIM was swapped 10 minutes ago or less, the customer\'s latest device change was 10 minutes ago or less, or the customer\'s latest password reset was 10 minutes ago or less.',
    any(L('f.mins_since_sim_swap', 'lte', 10), L('f.mins_since_device_change', 'lte', 10), L('f.mins_since_reset', 'lte', 10)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
  ['AR pct', 'If the amount is 300 percent or more of the customer\'s average monthly outgoing amount, hold it as a social engineering scam and keep checking the rest.',
    all(L('txn.amount_pct_of_monthly_avg', 'gte', 300)), T('HOLD', 'SOCIAL_ENGINEERING_SCAM'), false],
  ['AT comma window', 'If the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account, in the 10 minutes before this one, is 3 or more, hold it as mule activity and keep checking the rest.',
    all(L('f.out_count_10m', 'gte', 3)), T('HOLD', 'MULE_ACTIVITY'), false],
  ['AU comma window before and', 'If the customer has failed to log in 2 or more times, in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.',
    all(L('f.failed_logins_45m', 'gte', 2), L('f.mins_since_sim_swap', 'lte', 60)), T('HOLD', 'ACCOUNT_TAKEOVER'), false],
];
let pass = 0, fail = 0;
for (const [name, text, when, then, stop] of cases) {
  if (!when) continue;
  let r;
  try { r = parseRuleText(text); } catch (e) { console.log(`FAIL ${name}: threw ${e.message}`); fail++; continue; }
  const gotWhen = JSON.stringify(r.when);
  const okWhen = when === 'UNDEFINED' ? /"fact":"(?:undefined|unknown):/.test(gotWhen) && !/failed_logins/.test(gotWhen) : gotWhen === JSON.stringify(when);
  const okThen = JSON.stringify(r.then) === JSON.stringify(then) && r.stop === stop;
  if (okWhen && okThen) { pass++; continue; }
  fail++;
  console.log(`FAIL ${name} (confident=${r.confident})\n  got  when=${gotWhen} then=${JSON.stringify(r.then)} stop=${r.stop}\n  want when=${JSON.stringify(when)} then=${JSON.stringify(then)} stop=${stop}`);
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
