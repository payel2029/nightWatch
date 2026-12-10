'use strict';
const { validateShape, MONEY_IN, MONEY_OUT } = require('./validate');
const { compileRuleset, emptyRuleset, evaluate } = require('./rules');
const { makeGetFact } = require('./features');

const ACK = () => ({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });
const err = (status, error) => ({ status, body: { error } });
const ok = (body) => ({ status: 200, body });

const SESSION_TTL_MS = 6 * 3600e3; // drop a night's state this long after its last event

function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}
// "Same payload": compare everything except received_at (delivery metadata, may differ per copy).
function fingerprint(ev) {
  const { received_at, ...rest } = ev;
  return stable(rest);
}
const hourKey = (ts) => ts.slice(0, 13); // ts is always +06:00 → Dhaka-clock hour

class Session {
  constructor(ev) {
    const cfg = ev.config;
    this.id = ev.session_id;
    this.config = cfg;
    this.gapMs = cfg.gap_timeout_ms || 1500;
    this.nextSeq = 1;
    this.stored = new Map();   // seq -> {fp, status, body}
    this.pending = new Map();  // seq -> {fp, ev, waiters: []}
    this.skipped = new Set();
    this.gapTimer = null;
    this.balances = new Map();
    for (const a of cfg.accounts) this.balances.set(a.account_id, a.balance);
    this.frozen = new Set();
    this.holds = new Map();         // seq -> {account_id, amount, to, open}
    this.capacityUsed = new Map();  // hour -> count
    this.confirmedFraud = new Set();
    this.history = [];              // [{ev, res}] in seq order
    this.ruleset = null;
    this.touch();
  }
  touch() { this.lastSeen = Date.now(); }
}

class Engine {
  constructor() {
    this.sessions = new Map();
    setInterval(() => {
      const now = Date.now();
      for (const [id, s] of this.sessions) if (now - s.lastSeen > SESSION_TTL_MS) { clearTimeout(s.gapTimer); this.sessions.delete(id); }
    }, 60e3).unref();
  }

  /** Entry point. Returns Promise<{status, body}>. */
  async handle(ev) {
    const bad = validateShape(ev);
    if (bad) return err(bad.status, bad.error);

    let s = this.sessions.get(ev.session_id);
    if (!s) {
      if (ev.type !== 'SESSION_START') return err(400, 'UNKNOWN_SESSION');
      if (ev.seq !== 1) return err(400, 'INVALID_FIELD');
      s = new Session(ev);
      this.sessions.set(ev.session_id, s);
    }
    s.touch();

    if (MONEY_IN.has(ev.type) || MONEY_OUT.has(ev.type)) {
      if (!s.balances.has(ev.account_id)) return err(400, 'UNKNOWN_ACCOUNT');
      if (ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' && !s.balances.has(ev.counterparty.account_id)) {
        return err(400, 'UNKNOWN_ACCOUNT');
      }
    }

    const fp = fingerprint(ev);
    const done = s.stored.get(ev.seq);
    if (done) return done.fp === fp ? { status: done.status, body: done.body } : err(409, 'PAYLOAD_MISMATCH');

    const waiting = s.pending.get(ev.seq);
    if (waiting) {
      if (waiting.fp !== fp) return err(409, 'PAYLOAD_MISMATCH');
      return new Promise((resolve) => waiting.waiters.push(resolve));
    }

    if (ev.seq < s.nextSeq || s.skipped.has(ev.seq)) return err(409, 'STALE_SEQ');

    let item;
    const p = new Promise((resolve) => { item = { fp, ev, waiters: [resolve], ready: true }; });
    s.pending.set(ev.seq, item);
    if (ev.type === 'SESSION_START' || ev.type === 'RULES_UPDATE') {
      // compile off the ordering path; the slot is present, so the gap timer never gives it up
      item.ready = false;
      const rs = ev.type === 'SESSION_START' ? ev.config.rules : ev.rules;
      compileRuleset(rs).then((c) => { item.compiled = c; }, (e) => { item.compileError = e; })
        .finally(() => { item.ready = true; this.drain(s); });
    }
    this.drain(s);
    return p;
  }

  /** Process every buffered event whose turn has come; arm the gap timer if blocked. */
  drain(s) {
    let advanced = false;
    while (s.pending.has(s.nextSeq) && s.pending.get(s.nextSeq).ready) {
      const item = s.pending.get(s.nextSeq);
      s.pending.delete(s.nextSeq);
      let res;
      try { res = this.process(s, item.ev, item); } catch (e) {
        console.error('process error', s.id, item.ev.seq, e);
        res = ok(ACK());
      }
      s.stored.set(item.ev.seq, { fp: item.fp, status: res.status, body: res.body });
      for (const w of item.waiters) w(res);
      s.nextSeq++;
      advanced = true;
    }
    if (advanced && s.gapTimer) { clearTimeout(s.gapTimer); s.gapTimer = null; }
    if (s.pending.size && !s.gapTimer && !s.pending.has(s.nextSeq)) {
      s.gapTimer = setTimeout(() => {
        s.gapTimer = null;
        if (s.pending.has(s.nextSeq) || !s.pending.size) return this.drain(s);
        // Give up every missing slot before the lowest waiting event at once: a lost event's late copy
        // comes 4 s or more after its slot is given up, so waiting gap_ms again per slot only risks the 8 s limit.
        const lowest = Math.min(...s.pending.keys());
        for (let q = s.nextSeq; q < lowest; q++) s.skipped.add(q);
        s.nextSeq = lowest;
        this.drain(s);
      }, s.gapMs);
    }
  }

  // ---------------------------------------------------------------- processing (in seq order)
  process(s, ev, item) {
    switch (ev.type) {
      case 'SESSION_START':
      case 'RULES_UPDATE': return this.loadRules(s, ev, item);
      case 'ANALYST_VERDICT': this.verdict(s, ev); return this.record(s, ev, ok(ACK()));
      default:
        if (MONEY_IN.has(ev.type) || MONEY_OUT.has(ev.type)) return this.money(s, ev);
        return this.record(s, ev, ok(ACK()));
    }
  }

  record(s, ev, res) {
    s.history.push({ ev, res: res.body });
    return res;
  }

  loadRules(s, ev, item) {
    if (item.compiled) {
      s.ruleset = item.compiled;
      return this.record(s, ev, ok(ACK()));
    }
    console.warn('compile failed', s.id, ev.seq, item.compileError && item.compileError.message);
    // RL §1.8: failed SESSION_START → no rules, default only; failed RULES_UPDATE → previous ruleset stays
    if (ev.type === 'SESSION_START') s.ruleset = emptyRuleset(ev.config.rules);
    return this.record(s, ev, err(422, 'COMPILATION_FAILED'));
  }

  verdict(s, ev) {
    const target = s.stored.has(ev.ref_seq) ? s.history.find((h) => h.ev.seq === ev.ref_seq) : null;
    const hold = s.holds.get(ev.ref_seq);
    if (hold && hold.open) {
      hold.open = false;
      if (ev.verdict === 'FRAUD') {
        s.balances.set(hold.account_id, s.balances.get(hold.account_id) + hold.amount); // release
      } else if (hold.to) {
        s.balances.set(hold.to, s.balances.get(hold.to) + hold.amount); // capture + credit internal payee
      }
    }
    if (ev.verdict === 'FRAUD' && target && target.ev.type === 'TRANSFER') {
      s.confirmedFraud.add(target.ev.counterparty.account_id);
    }
  }

  money(s, ev) {
    const acct = ev.account_id;
    const bal = () => s.balances.get(acct);
    const base = { matched_rules: [], actions: [] };

    // 1. money in
    if (MONEY_IN.has(ev.type)) {
      s.balances.set(acct, bal() + ev.amount);
      return this.record(s, ev, ok({
        decision: 'APPROVE', reason_codes: ['NONE'], ...base, balance_after: bal(),
        explanation: `${ev.type} of ${ev.amount} Taka credited to ${acct}. Money coming in is always credited.`,
      }));
    }
    // 2. frozen
    if (s.frozen.has(acct)) {
      return this.record(s, ev, ok({
        decision: 'DECLINE', reason_codes: ['ACCOUNT_FROZEN'], ...base, balance_after: bal(),
        explanation: `${acct} was frozen earlier tonight, so every money-out event from it is declined.`,
      }));
    }
    // 3. funds
    if (bal() < ev.amount) {
      return this.record(s, ev, ok({
        decision: 'DECLINE', reason_codes: ['INSUFFICIENT_FUNDS'], ...base, balance_after: bal(),
        explanation: `Available balance ${bal()} Taka is lower than the requested ${ev.amount} Taka.`,
      }));
    }
    // 4. rules
    const getFact = makeGetFact({ ev, session: s, history: s.history });
    const r = s.ruleset
      ? evaluate(s.ruleset, getFact)
      : { decision: 'APPROVE', reason_codes: ['NONE'], matched_rules: [], freeze: false, facts: {} };
    let decision = r.decision;
    let reason_codes = r.reason_codes;

    // 5. hold capacity
    const hour = hourKey(ev.ts);
    let capNote = '';
    if (decision === 'HOLD') {
      const used = s.capacityUsed.get(hour) || 0;
      if (used >= s.config.hold_capacity_per_hour) {
        decision = 'APPROVE';
        reason_codes = ['HOLD_CAPACITY_EXCEEDED'];
        capNote = ` The rules said HOLD, but analyst capacity for hour ${hour.slice(11)}:00 is used up, so it was approved.`;
      } else s.capacityUsed.set(hour, used + 1);
    }
    // 6. freeze
    const actions = [];
    if (decision === 'DECLINE' && r.freeze) {
      actions.push({ type: 'FREEZE', account_id: acct });
      s.frozen.add(acct);
    }
    // 7. apply
    const to = ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' ? ev.counterparty.account_id : null;
    if (decision === 'APPROVE') {
      s.balances.set(acct, bal() - ev.amount);
      if (to) s.balances.set(to, s.balances.get(to) + ev.amount);
    } else if (decision === 'HOLD') {
      s.balances.set(acct, bal() - ev.amount);
      s.holds.set(ev.seq, { account_id: acct, amount: ev.amount, to, open: true });
    }

    const factStr = Object.entries(r.facts).map(([k, v]) => `${k}=${v}`).join(', ');
    let explanation = r.matched_rules.length
      ? `${r.decision} by ${r.matched_rules.join(', ')} (${r.reason_codes.join(', ')})`
      : `${r.decision}: no rule matched (default)`;
    if (factStr) explanation += `; facts: ${factStr}`;
    explanation += '.';
    if (capNote) explanation += capNote;
    if (actions.length) explanation += ` Account ${acct} frozen.`;
    return this.record(s, ev, ok({
      decision, reason_codes, matched_rules: r.matched_rules, actions,
      balance_after: bal(), facts: r.facts, explanation,
    }));
  }
}

module.exports = { Engine };
