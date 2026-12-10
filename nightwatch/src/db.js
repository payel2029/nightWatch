'use strict';
// Optional MongoDB connection. The rule engine never waits for it: /health and /decide work with or without it.
//   MONGODB_URI=mongodb://...      use that database
//   --memdb or NW_MONGO_MEMORY=1   start a throwaway local MongoDB (dev only, needs the mongodb-memory-server dev dependency)
//   neither                        decisions are kept in memory only
const mongoose = require('mongoose');

mongoose.set('bufferCommands', false); // fail fast when disconnected instead of queueing writes
mongoose.set('strictQuery', true);

const RETRY_MS = 15000;
const STATES = ['disconnected', 'connected', 'connecting', 'disconnecting'];
let mode = 'off';        // off | uri | memory
let lastError = null;
let memServer = null;

const isConnected = () => mongoose.connection.readyState === 1;

async function tryConnect(uri) {
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 3000 });
    lastError = null;
    console.log(`MongoDB connected (${mode === 'memory' ? 'in-memory dev server' : 'MONGODB_URI'})`);
  } catch (e) {
    lastError = e.message;
    console.warn(`MongoDB unavailable (${e.message}); logging decisions in memory, retrying in ${RETRY_MS / 1000}s`);
    setTimeout(() => tryConnect(uri), RETRY_MS).unref();
  }
}

async function connect() {
  const wantMemory = process.argv.includes('--memdb') || process.env.NW_MONGO_MEMORY === '1';
  let uri = process.env.MONGODB_URI;
  if (!uri && wantMemory) {
    try {
      const { MongoMemoryServer } = require('mongodb-memory-server');
      console.log('Starting in-memory MongoDB (the first run downloads a MongoDB binary)...');
      // first launch can be slow (antivirus scans the freshly downloaded binary)
      memServer = await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } });
      uri = memServer.getUri('nightwatch');
      mode = 'memory';
    } catch (e) {
      lastError = `in-memory MongoDB failed: ${e.message}`;
      console.warn(lastError);
      return;
    }
  } else if (uri) mode = 'uri';
  if (!uri) { console.log('MONGODB_URI not set; logging decisions in memory'); return; }
  mongoose.connection.on('disconnected', () => console.warn('MongoDB disconnected'));
  mongoose.connection.on('reconnected', () => console.log('MongoDB reconnected'));
  await tryConnect(uri);
}

function status() {
  return {
    storage: isConnected() ? 'mongodb' : 'memory',
    mode,
    state: STATES[mongoose.connection.readyState] || 'unknown',
    database: isConnected() ? mongoose.connection.name : null,
    error: isConnected() ? null : lastError,
  };
}

async function close() {
  await mongoose.disconnect().catch(() => {});
  if (memServer) await memServer.stop().catch(() => {});
}

module.exports = { connect, status, isConnected, close };
