'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { resetAndSeed, appPool, storeFor, ADMIN_URL, APP_URL } = require('../helpers');

describe('postgres store', () => {
  let pool;
  let store;

  before(async () => {
    await resetAndSeed();
    pool = appPool();
    store = storeFor(pool);
  });

  after(async () => {
    if (pool) await pool.end();
  });

  it('lets a listed editor save a resident in their house', async () => {
    const auth = await store.authorize('editor.lotem@example.test');
    assert.equal(auth.ok, true);
    assert.equal(auth.canEdit, true);
    const data = await store.readAll(auth);
    const resident = data.houses[0].residents.filter((r) => r.id === 'lotem-1')[0];
    const saved = await store.saveResident(auth, {
      residentId: 'lotem-1',
      baseVersion: resident.version,
      resident: { name: resident.name, birthDate: resident.birthDate, idNumber: resident.idNumber, date: resident.date },
      meds: resident.medications.map((m) => Object.assign({}, m, m.id === 'lotem-1-m1' ? { dose: '2 כדורים' } : {})),
      notes: resident.sos.concat(resident.notes)
    });
    assert.equal(saved.ok, true);
    assert.ok(saved.changed >= 1);
    const again = await store.readAll(auth);
    const updated = again.houses[0].residents.filter((r) => r.id === 'lotem-1')[0];
    assert.equal(updated.medications.filter((m) => m.id === 'lotem-1-m1')[0].dose, '2 כדורים');
  });

  it('denies a user who is not in the permissions table', async () => {
    const auth = await store.authorize('stranger@example.test');
    assert.equal(auth.ok, false);
    assert.equal(auth.reason, 'not_listed');
  });

  it('does not leak another house to a restricted user', async () => {
    const auth = await store.authorize('editor.lotem@example.test');
    const data = await store.readAll(auth);
    assert.deepEqual(data.houses.map((h) => h.id), ['lotem']);
    const names = data.houses[0].residents.map((r) => r.name);
    assert.equal(names.indexOf('ילד בדיקה ג'), -1);
    const save = await store.saveResident(auth, {
      residentId: 'gefen-1',
      baseVersion: 2,
      resident: { name: 'פריצה' }
    });
    assert.equal(save.ok, false);
    assert.equal(save.error, 'notfound');
  });

  it('treats an empty houses cell as no houses', async () => {
    const auth = await store.authorize('viewer.none@example.test');
    assert.equal(auth.ok, true);
    assert.deepEqual(auth.allowedHouses, []);
    const data = await store.readAll(auth);
    assert.deepEqual(data.houses, []);
  });

  it('keeps viewers read-only', async () => {
    const auth = await store.authorize('viewer.gefen@example.test');
    assert.equal(auth.canEdit, false);
    const save = await store.saveResident(auth, { residentId: 'gefen-1', baseVersion: 2 });
    assert.equal(save.error, 'denied');
  });

  it('makes the audit log immutable for the app role', async () => {
    const app = new Client({ connectionString: APP_URL });
    await app.connect();
    try {
      await app.query("SELECT set_config('app.email', 'editor.all@example.test', false)");
      await app.query("SELECT set_config('app.is_owner', '0', false)");
      await assert.rejects(() => app.query("UPDATE change_log SET action = 'tamper'"));
      await assert.rejects(() => app.query('DELETE FROM change_log'));
      await assert.rejects(() => app.query("UPDATE access_log SET result = 'tamper'"));
      await assert.rejects(() => app.query('DELETE FROM access_log'));
    } finally {
      await app.end();
    }
  });

  it('does not grant DELETE on residents to the app role', async () => {
    const app = new Client({ connectionString: APP_URL });
    await app.connect();
    try {
      await app.query("SELECT set_config('app.email', 'owner@example.test', false)");
      await app.query("SELECT set_config('app.is_owner', '1', false)");
      await assert.rejects(() => app.query("DELETE FROM residents WHERE id = 'lotem-2'"));
    } finally {
      await app.end();
    }
  });
});
