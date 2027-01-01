'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');
const { resetAndSeed, appPool, storeFor, ADMIN_URL } = require('../helpers');
const { createServer } = require('../../cloud-run/server');

function runSmoke(env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'smoke-deployed-api.js')], {
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

describe('deployed-api smoke script against local server', () => {
  let pool;
  let server;
  let base;
  const secret = 'smoke-local-secret';

  before(async () => {
    await resetAndSeed();
    pool = appPool();
    server = createServer({
      pool,
      store: storeFor(pool),
      backendSecret: secret,
      internalAuth: true
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (pool) await pool.end();
  });

  it('passes permissions and unlisted-user checks', async () => {
    const r = await runSmoke(Object.assign({}, process.env, {
      DATA_API_URL: base,
      DATA_API_SECRET: secret,
      ADMIN_DATABASE_URL: ADMIN_URL,
      APP_DB_USER: 'ofek_app'
    }));
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /PASS listed user sees only own houses/);
    assert.match(r.stdout, /PASS unlisted user sees nothing/);
    assert.match(r.stdout, /PASS audit log immutable for app role/);
    assert.match(r.stdout, /"ok":true/);
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200);
  });
});
