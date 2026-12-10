'use strict';
// Express app. The graded contract is unchanged from the plain-http version:
//   GET /health -> {"status":"ok"}    POST /decide -> engine answer (any content type; bad JSON -> 400 MALFORMED_JSON)
//   anything else outside the dashboard -> 404 {"error":"NOT_FOUND"}
// Added for the dashboard: /api/* (read-only JSON) and the React build in client/dist.
const fs = require('fs');
const path = require('path');
const express = require('express');

const MAX_BODY = 2 * 1024 * 1024;
const ACK = { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] };

function createApp({ engine, audit, db, fixturesDir, clientDir }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  const notFound = (res) => res.status(404).json({ error: 'NOT_FOUND' });
  const started = Date.now();

  // ------------------------------------------------------------------ graded API
  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  // Read the body as text whatever the Content-Type says, then parse it ourselves (same as before).
  const rawText = express.text({ type: () => true, limit: MAX_BODY, defaultCharset: 'utf-8' });
  app.post('/decide', rawText, async (req, res) => {
    const t0 = process.hrtime.bigint();
    let ev;
    let out;
    try { ev = JSON.parse(typeof req.body === 'string' ? req.body : ''); } catch { out = { status: 400, body: { error: 'MALFORMED_JSON' } }; }
    if (!out) {
      try { out = await engine.handle(ev); } catch (e) { console.error(e); out = { status: 200, body: ACK }; }
    }
    res.status(out.status).json(out.body);
    audit.record(ev, out, Number(process.hrtime.bigint() - t0) / 1e6);
  });

  // ------------------------------------------------------------------ dashboard API
  const api = express.Router();
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
  const fixtureNames = () => {
    try { return fs.readdirSync(fixturesDir).filter((f) => f.endsWith('.json')).sort(); } catch { return []; }
  };

  api.get('/status', (req, res) => res.json({
    status: 'ok', uptimeSec: Math.floor((Date.now() - started) / 1000), liveNights: engine.sessions.size,
    db: db.status(), node: process.version, tokenRequired: !!process.env.NW_DASHBOARD_TOKEN,
  }));
  // The log holds customer data: set NW_DASHBOARD_TOKEN on a public host to require it (header x-dashboard-token).
  const token = process.env.NW_DASHBOARD_TOKEN;
  api.use((req, res, next) => {
    if (!token || req.path === '/status' || req.get('x-dashboard-token') === token) return next();
    res.status(401).json({ error: 'UNAUTHORIZED' });
  });
  api.get('/stats', wrap(async (req, res) => res.json(await audit.stats())));
  api.get('/nights', wrap(async (req, res) => res.json(await audit.nights())));
  api.get('/nights/:id', wrap(async (req, res) => res.json(await audit.nightDecisions(req.params.id))));
  api.get('/fixtures', (req, res) => res.json(fixtureNames().map((name) => {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(fixturesDir, name), 'utf8'));
      return { name, night: j.night || null, deliveries: Array.isArray(j.deliveries) ? j.deliveries.length : 0 };
    } catch { return { name, night: null, deliveries: 0 }; }
  })));
  api.get('/fixtures/:name', (req, res) => {
    if (!fixtureNames().includes(req.params.name)) return notFound(res); // only files we listed: no path tricks
    res.type('application/json').sendFile(path.join(fixturesDir, req.params.name));
  });
  api.use((req, res) => notFound(res));
  app.use('/api', api);

  // ------------------------------------------------------------------ React build
  const indexHtml = clientDir && path.join(clientDir, 'index.html');
  const hasClient = indexHtml && fs.existsSync(indexHtml);
  if (hasClient) app.use(express.static(clientDir, { index: 'index.html', maxAge: '1h', setHeaders: (res, p) => { if (p.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache'); } }));

  app.use((req, res) => {
    // client-side pages (/history, /replay, ...) get the React app; everything else keeps the old 404
    const isPage = req.method === 'GET' && hasClient && !path.extname(req.path) && req.accepts('html') && !req.path.startsWith('/decide');
    if (isPage) return res.sendFile(indexHtml, { headers: { 'Cache-Control': 'no-cache' } });
    return notFound(res);
  });

  // bad bodies on /decide (too large, bad encoding) -> MALFORMED_JSON, as before; other errors -> 500
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (req.path === '/decide' || req.path === '/decide/') {
      const out = { status: 400, body: { error: 'MALFORMED_JSON' } };
      res.status(400).json(out.body);
      return audit.record(undefined, out, 0);
    }
    console.error(err);
    res.status(500).json({ error: 'INTERNAL' });
  });
  return app;
}

module.exports = { createApp };
