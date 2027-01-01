'use strict';

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const path = require('path');
const { Client } = require('pg');
const { ADMIN_URL } = require('../helpers');
const { migrate } = require('../../scripts/migrate-sheets-to-pg');
const { sampleSheets } = require('../../scripts/generate-sample-data');

describe('sheets to postgres migration', () => {
  before(async () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    await admin.connect();
    try {
      await admin.query(`
        TRUNCATE migration_import_keys, signed_forms, prescriptions, stock, notes, medications,
                 residents, houses, permissions RESTART IDENTITY CASCADE
      `);
      await admin.query('TRUNCATE change_log, access_log RESTART IDENTITY');
    } finally {
      await admin.end();
    }
  });

  it('imports synthetic sample rows and reports matching counts', async () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    await admin.connect();
    try {
      await admin.query('BEGIN');
      const report = await migrate(admin, sampleSheets());
      await admin.query('COMMIT');
      const byTable = {};
      report.forEach((r) => { byTable[r.table] = r; });
      assert.equal(byTable.houses.source, 3);
      assert.equal(byTable.houses.target, 3);
      assert.equal(byTable.residents.source, 4);
      assert.equal(byTable.residents.target, 4);
      assert.equal(byTable.medications.source, 4);
      assert.equal(byTable.change_log.source, 1);
      assert.equal(byTable.change_log.target, 1);
      assert.equal(byTable.access_log.source, 2);
      assert.equal(byTable.permissions.target, 4);
    } finally {
      await admin.end();
    }
  });

  it('is idempotent on a second run', async () => {
    const admin = new Client({ connectionString: ADMIN_URL });
    await admin.connect();
    try {
      await admin.query('BEGIN');
      const report = await migrate(admin, sampleSheets());
      await admin.query('COMMIT');
      const logs = report.filter((r) => r.table === 'change_log')[0];
      assert.equal(logs.target, 1);
      const access = report.filter((r) => r.table === 'access_log')[0];
      assert.equal(access.target, 2);
    } finally {
      await admin.end();
    }
  });

  it('refuses to run against ofek_prod unless explicitly flagged', () => {
    const r = spawnSync(process.execPath, [
      path.join(__dirname, '..', '..', 'scripts', 'migrate-sheets-to-pg.js'),
      '--input', path.join(__dirname, '..', 'data', 'sample-sheets.json')
    ], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, {
        DATABASE_URL: 'postgres://ofek_test:ofek_test_local@127.0.0.1:5432/ofek_prod'
      })
    });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /ofek_prod/);
  });
});
