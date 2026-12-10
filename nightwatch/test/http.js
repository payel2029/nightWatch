'use strict';
// HTTP contract test for the Express layer (no MongoDB: decisions are logged in memory). Run: node test/http.js
const assert = require('assert');
const path = require('path');
const { Engine } = require('../src/engine');
const db = require('../src/db');
const audit = require('../src/audit');
const { createApp } = require('../src/app');

const fixturesDir = path.join(__dirname, '..', 'fixtures');
const ts = '2026-12-10T22:30:00+06:00';
const startEv = (sid) => ({ session_id: sid, seq: 1, ts, received_at: ts, type: 'SESSION_START', config: {
  night_start: ts, night_end: '2026-12-11T04:00:00+06:00', hold_capacity_per_hour: 1, gap_timeout_ms: 300,
  accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 100 }],
  rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [] } } });

function listen(app) {
  return new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
}

(async () => {
  const server = await listen(createApp({ engine: new Engine(), audit, db, fixturesDir, clientDir: path.join(__dirname, 'no-such-dir') }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, { method, body, headers });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, body: json, type: r.headers.get('content-type') || '' };
  };

  let r = await call('GET', '/health');
  assert.equal(r.status, 200); assert.deepEqual(r.body, { status: 'ok' }); assert.match(r.type, /application\/json/);
  assert.deepEqual((await call('GET', '/health/')).body, { status: 'ok' });

  // body parsed whatever the content type, as with the plain http server
  r = await call('POST', '/decide', JSON.stringify(startEv('H-1')), { 'content-type': 'text/plain' });
  assert.equal(r.status, 200); assert.equal(r.body.decision, 'ACK');
  r = await call('POST', '/decide', JSON.stringify(startEv('H-2')));
  assert.equal(r.status, 200); assert.equal(r.body.decision, 'ACK');
  r = await call('POST', '/decide', JSON.stringify(startEv('H-3')), { 'content-type': 'application/json; charset=utf-8' });
  assert.equal(r.body.decision, 'ACK');

  // malformed / oversized bodies
  assert.deepEqual(await call('POST', '/decide', '{not json', { 'content-type': 'application/json' }), { status: 400, body: { error: 'MALFORMED_JSON' }, type: 'application/json; charset=utf-8' });
  assert.equal((await call('POST', '/decide', '')).body.error, 'MALFORMED_JSON');
  assert.equal((await call('POST', '/decide', '"x'.padEnd(3 * 1024 * 1024, 'x'), { 'content-type': 'application/json' })).body.error, 'MALFORMED_JSON');
  assert.equal((await call('POST', '/decide', '[1,2]')).body.error, 'MALFORMED_JSON');

  // routing
  assert.deepEqual(await call('GET', '/decide').then((x) => [x.status, x.body]), [404, { error: 'NOT_FOUND' }]);
  assert.deepEqual(await call('POST', '/other', '{}').then((x) => [x.status, x.body]), [404, { error: 'NOT_FOUND' }]);
  assert.deepEqual(await call('GET', '/').then((x) => [x.status, x.body]), [404, { error: 'NOT_FOUND' }]); // no React build here
  assert.equal((await call('GET', '/api/nope')).status, 404);

  // dashboard API
  r = await call('GET', '/api/status');
  assert.equal(r.body.db.storage, 'memory'); assert.equal(r.body.liveNights, 3);
  await new Promise((res) => setTimeout(res, 20));
  r = await call('GET', '/api/stats');
  assert.ok(r.body.total >= 7, 'every /decide call is logged'); assert.equal(r.body.byOutcome.ACK, 3); assert.equal(r.body.nights, 3);
  r = await call('GET', '/api/nights');
  assert.ok(r.body.some((n) => n.sessionId === 'H-1' && n.events === 1));
  r = await call('GET', '/api/nights/H-1');
  assert.equal(r.body[0].type, 'SESSION_START'); assert.equal(r.body[0].event.session_id, 'H-1'); assert.equal(r.body[0].response.decision, 'ACK');
  r = await call('GET', '/api/fixtures');
  assert.ok(r.body.some((f) => f.name === 'Night_Watch_Night_0.json' && f.deliveries === 7));
  assert.equal((await call('GET', '/api/fixtures/Night_Watch_Night_0.json')).body.night, 'P-03');
  assert.equal((await call('GET', '/api/fixtures/..%2Fpackage.json')).status, 404);
  server.close();

  // optional dashboard token
  process.env.NW_DASHBOARD_TOKEN = 'secret';
  const locked = await listen(createApp({ engine: new Engine(), audit, db, fixturesDir }));
  const lb = `http://127.0.0.1:${locked.address().port}`;
  assert.equal((await fetch(lb + '/api/stats')).status, 401);
  assert.equal((await fetch(lb + '/api/stats', { headers: { 'x-dashboard-token': 'secret' } })).status, 200);
  assert.equal((await fetch(lb + '/api/status')).status, 200);
  assert.equal((await fetch(lb + '/health')).status, 200); // graded routes never need the token
  locked.close();

  console.log('HTTP CONTRACT TESTS PASSED');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
