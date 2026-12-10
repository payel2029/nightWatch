'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Engine } = require('./src/engine');

const engine = new Engine();
const PORT = process.env.PORT || 8080;
const MAX_BODY = 2 * 1024 * 1024;

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

const PAGE = path.join(__dirname, 'public', 'index.html');
const SAMPLE = path.join(__dirname, 'fixtures', 'Night_Watch_Night_0.json');

function sendFile(res, file, type) {
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'NOT_FOUND' });
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (req.method === 'GET' && (url === '/health' || url === '/health/')) return send(res, 200, { status: 'ok' });
  if (req.method === 'GET' && (url === '/' || url === '/index.html')) return sendFile(res, PAGE, 'text/html; charset=utf-8');
  if (req.method === 'GET' && url === '/sample') return sendFile(res, SAMPLE, 'application/json');
  if (req.method !== 'POST' || (url !== '/decide' && url !== '/decide/')) return send(res, 404, { error: 'NOT_FOUND' });

  const chunks = [];
  let size = 0;
  req.on('data', (c) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); });
  req.on('end', async () => {
    let ev;
    try { ev = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'MALFORMED_JSON' }); }
    try {
      const out = await engine.handle(ev);
      send(res, out.status, out.body);
    } catch (e) {
      console.error(e);
      send(res, 200, { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });
    }
  });
});
server.keepAliveTimeout = 65e3;
server.listen(PORT, () => console.log(`Night Watch listening on ${PORT}`));
