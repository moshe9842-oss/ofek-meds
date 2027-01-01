'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { resetAndSeed, appPool, storeFor } = require('../helpers');
const { createServer } = require('../../cloud-run/server');
const auth = require('../../app/src/auth');

describe('data API', () => {
  let pool;
  let server;
  let base;
  const secret = 'test-backend-secret';
  const sessionDeps = { getSecret: () => 'test-session-secret' };

  before(async () => {
    await resetAndSeed();
    pool = appPool();
    process.env.SESSION_SECRET = 'test-session-secret';
    process.env.GOOGLE_CLIENT_ID = 'client-123';
    server = createServer({
      pool,
      store: storeFor(pool),
      backendSecret: secret,
      internalAuth: true,
      sharepoint: {
        upload: async () => ({ id: 'sp-new', siteId: 'site-sample' }),
        download: async () => Buffer.from('%PDF-1.4 test'),
        remove: async () => {}
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    base = 'http://127.0.0.1:' + addr.port;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (pool) await pool.end();
  });

  async function post(body, withSecret) {
    const headers = { 'Content-Type': 'application/json' };
    if (withSecret !== false) headers['X-Ofek-Backend-Secret'] = secret;
    const res = await fetch(base + '/', { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  }

  it('rejects requests without the backend secret', async () => {
    const r = await post({ action: 'apiBootstrap', email: 'editor.lotem@example.test' }, false);
    assert.equal(r.status, 401);
  });

  it('bootstraps only the houses a listed user may see', async () => {
    const r = await post({ action: 'apiBootstrap', email: 'editor.lotem@example.test' });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.deepEqual(r.json.houses.map((h) => h.id), ['lotem']);
    assert.equal(r.json.canEdit, true);
  });

  it('returns denied for an unlisted email', async () => {
    const r = await post({ action: 'apiBootstrap', email: 'nobody@example.test' });
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error, 'denied');
    assert.equal(r.json.houses, undefined);
  });

  it('saves stock for an allowed resident', async () => {
    const r = await post({
      action: 'apiStockSave',
      email: 'editor.lotem@example.test',
      payload: {
        residentId: 'lotem-1',
        medId: 'lotem-1-m1',
        drug: 'תרופה אלפא',
        quantity: '8',
        unit: 'כדורים',
        threshold: '5',
        previous: { quantity: '4', unit: 'כדורים', threshold: '5' }
      }
    });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    const lotem = r.json.houses.filter((h) => h.id === 'lotem')[0];
    const res = lotem.residents.filter((x) => x.id === 'lotem-1')[0];
    assert.equal(res.stock[0].quantity, '8');
  });

  it('blocks a cross-house stock write', async () => {
    const r = await post({
      action: 'apiStockSave',
      email: 'editor.lotem@example.test',
      payload: {
        residentId: 'gefen-1',
        medId: 'gefen-1-m1',
        drug: 'תרופה גמא',
        quantity: '1',
        unit: 'כדורים',
        threshold: '1',
        previous: { quantity: '', unit: '', threshold: '' }
      }
    });
    assert.equal(r.json.ok, false);
  });
});
