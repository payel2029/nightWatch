'use strict';
const path = require('path');
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* no .env: use the real environment */ }
const { Engine } = require('./src/engine');
const db = require('./src/db');
const audit = require('./src/audit');
const { createApp } = require('./src/app');

const PORT = process.env.PORT || 8080;
const app = createApp({
  engine: new Engine(), audit, db,
  fixturesDir: path.join(__dirname, 'fixtures'),
  clientDir: path.join(__dirname, 'client', 'dist'),
});

// Listen first: the engine never depends on MongoDB, so /health and /decide answer while it connects.
const server = app.listen(PORT, () => console.log(`Night Watch listening on ${PORT}`));
server.keepAliveTimeout = 65e3;
db.connect();

const shutdown = () => { server.close(); db.close().finally(() => process.exit(0)); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
