'use strict';

const http = require('http');
const { createPool, createPoolAsync } = require('../app/src/db');
const { PostgresStore } = require('../app/src/postgres-store');
const { handleApiRequest } = require('../app/src/api');

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function unauthorized(res) {
  res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: false, error: 'auth', reason: 'backend_secret' }));
}

function createServer(options) {
  options = options || {};
  const pool = options.pool || createPool(options.databaseUrl);
  const store = options.store || new PostgresStore(pool, { ownerEmail: options.ownerEmail || process.env.OWNER_EMAIL });
  const secret = options.backendSecret != null ? options.backendSecret : process.env.DATA_API_SECRET;
  const internalAuth = options.internalAuth != null ? options.internalAuth : process.env.INTERNAL_AUTH === '1';

  const server = http.createServer(async (req, res) => {
    const pathOnly = String(req.url || '').split('?')[0];
    // Cloud Run GFE reserves some paths ending in "z" (including /healthz).
    if (req.method === 'GET' && (pathOnly === '/health' || pathOnly === '/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'method' }));
      return;
    }
    try {
      if (internalAuth) {
        const got = String(req.headers['x-ofek-backend-secret'] || '');
        if (!secret || got !== secret) return unauthorized(res);
      }
      const raw = await readBody(req);
      let body;
      try { body = JSON.parse(raw || '{}'); } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'bad_request' }));
        return;
      }
      const result = await handleApiRequest(body, store, {
        internalAuth,
        getClientId: () => process.env.GOOGLE_CLIENT_ID,
        getSecret: () => process.env.SESSION_SECRET,
        msConfigured: () => false,
        sharepoint: options.sharepoint
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'server', message: String(err && err.message || err) }));
    }
  });
  server.pool = pool;
  server.store = store;
  return server;
}

async function start() {
  const port = Number(process.env.PORT || 8080);
  const pool = await createPoolAsync();
  const server = createServer({
    pool,
    internalAuth: process.env.INTERNAL_AUTH !== '0'
  });
  server.listen(port, () => {
    console.log('ofek-meds data API listening on ' + port);
  });
}

if (require.main === module) {
  start().catch((err) => {
    console.error(String(err && err.message || err));
    process.exit(1);
  });
}

module.exports = { createServer, start };
