'use strict';
// Decision log behind the web dashboard: MongoDB when connected, otherwise an in-memory ring buffer.
// record() is fire-and-forget, so logging can never slow down or fail a /decide answer.
const db = require('./db');
const Decision = require('./models/Decision');

const MEMORY_LIMIT = 5000;
const memory = [];
let memId = 0;

const LIST_FIELDS = 'sessionId seq type ts httpStatus outcome reasonCodes matchedRules actions balanceAfter latencyMs createdAt';

function toDoc(ev, res, latencyMs) {
  const isObj = ev !== null && typeof ev === 'object' && !Array.isArray(ev);
  const body = res.body || {};
  return {
    sessionId: isObj && typeof ev.session_id === 'string' ? ev.session_id : null,
    seq: isObj && Number.isInteger(ev.seq) ? ev.seq : null,
    type: isObj && typeof ev.type === 'string' ? ev.type : null,
    ts: isObj && typeof ev.ts === 'string' ? ev.ts : null,
    httpStatus: res.status,
    outcome: body.decision || body.error || 'UNKNOWN',
    reasonCodes: Array.isArray(body.reason_codes) ? body.reason_codes : [],
    matchedRules: Array.isArray(body.matched_rules) ? body.matched_rules : [],
    actions: Array.isArray(body.actions) ? body.actions.map((a) => `${a.type}${a.account_id ? ' ' + a.account_id : ''}`) : [],
    balanceAfter: typeof body.balance_after === 'number' ? body.balance_after : null,
    latencyMs: Math.round(latencyMs * 100) / 100,
    eventJson: ev === undefined ? null : JSON.stringify(ev),
    responseJson: JSON.stringify(body),
    createdAt: new Date(),
  };
}

function record(ev, res, latencyMs) {
  let doc;
  try { doc = toDoc(ev, res, latencyMs); } catch { return; }
  if (db.isConnected()) {
    Decision.create(doc).catch((e) => { console.warn('decision log write failed:', e.message); keep(doc); });
  } else keep(doc);
}
function keep(doc) {
  memory.push({ _id: String(++memId), ...doc });
  if (memory.length > MEMORY_LIMIT) memory.splice(0, memory.length - MEMORY_LIMIT);
}

const listRow = (d) => ({
  id: String(d._id), sessionId: d.sessionId, seq: d.seq, type: d.type, ts: d.ts, httpStatus: d.httpStatus,
  outcome: d.outcome, reasonCodes: d.reasonCodes, matchedRules: d.matchedRules, actions: d.actions,
  balanceAfter: d.balanceAfter, latencyMs: d.latencyMs, createdAt: d.createdAt,
});
const parse = (s) => { try { return s == null ? null : JSON.parse(s); } catch { return s; } };
const detailRow = (d) => ({ ...listRow(d), event: parse(d.eventJson), response: parse(d.responseJson) });

function summarize(rows) {
  const n = { events: 0, approves: 0, holds: 0, declines: 0, errors: 0, first: null, last: null, ended: false };
  for (const d of rows) {
    n.events++;
    if (d.outcome === 'APPROVE') n.approves++;
    else if (d.outcome === 'HOLD') n.holds++;
    else if (d.outcome === 'DECLINE') n.declines++;
    if (d.httpStatus >= 400) n.errors++;
    if (d.type === 'SESSION_END' && d.httpStatus === 200) n.ended = true;
    if (!n.first || d.createdAt < n.first) n.first = d.createdAt;
    if (!n.last || d.createdAt > n.last) n.last = d.createdAt;
  }
  return n;
}

const isCount = (field, value) => ({ $sum: { $cond: [{ $eq: [field, value] }, 1, 0] } });

async function nights(limit = 200) {
  if (db.isConnected()) {
    const rows = await Decision.aggregate([
      { $group: {
        _id: '$sessionId', events: { $sum: 1 }, first: { $min: '$createdAt' }, last: { $max: '$createdAt' },
        approves: isCount('$outcome', 'APPROVE'), holds: isCount('$outcome', 'HOLD'), declines: isCount('$outcome', 'DECLINE'),
        errors: { $sum: { $cond: [{ $gte: ['$httpStatus', 400] }, 1, 0] } },
        ended: { $max: { $and: [{ $eq: ['$type', 'SESSION_END'] }, { $eq: ['$httpStatus', 200] }] } },
      } },
      { $sort: { last: -1 } }, { $limit: limit },
    ]);
    return rows.map(({ _id, ...r }) => ({ sessionId: _id, ...r }));
  }
  const by = new Map();
  for (const d of memory) {
    if (!by.has(d.sessionId)) by.set(d.sessionId, []);
    by.get(d.sessionId).push(d);
  }
  return [...by].map(([sessionId, rows]) => ({ sessionId, ...summarize(rows) }))
    .sort((a, b) => b.last - a.last).slice(0, limit);
}

async function nightDecisions(sessionId, limit = 2000) {
  const sid = sessionId === '(none)' ? null : sessionId;
  if (db.isConnected()) {
    const rows = await Decision.find({ sessionId: sid }).sort({ seq: 1, createdAt: 1, _id: 1 }).limit(limit).lean();
    return rows.map(detailRow);
  }
  // seq order (stable sort keeps arrival order for retries of the same seq)
  return memory.filter((d) => d.sessionId === sid).sort((a, b) => (a.seq ?? -1) - (b.seq ?? -1)).slice(0, limit).map(detailRow);
}

async function stats() {
  if (db.isConnected()) {
    const [byOutcome, totals, recent, nightIds] = await Promise.all([
      Decision.aggregate([{ $group: { _id: '$outcome', count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      Decision.aggregate([{ $group: { _id: null, total: { $sum: 1 }, avgLatency: { $avg: '$latencyMs' } } }]),
      Decision.find({}, LIST_FIELDS).sort({ createdAt: -1, _id: -1 }).limit(25).lean(),
      Decision.distinct('sessionId'),
    ]);
    const t = totals[0] || { total: 0, avgLatency: 0 };
    return {
      total: t.total, avgLatencyMs: Math.round((t.avgLatency || 0) * 100) / 100, nights: nightIds.filter((x) => x !== null).length,
      byOutcome: Object.fromEntries(byOutcome.map((r) => [r._id, r.count])), recent: recent.map(listRow),
    };
  }
  const byOutcome = {};
  let lat = 0;
  for (const d of memory) { byOutcome[d.outcome] = (byOutcome[d.outcome] || 0) + 1; lat += d.latencyMs; }
  return {
    total: memory.length, avgLatencyMs: memory.length ? Math.round((lat / memory.length) * 100) / 100 : 0,
    nights: new Set(memory.map((d) => d.sessionId).filter((x) => x !== null)).size,
    byOutcome, recent: memory.slice(-25).reverse().map(listRow),
  };
}

module.exports = { record, nights, nightDecisions, stats };
