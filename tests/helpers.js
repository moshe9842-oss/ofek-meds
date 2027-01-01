'use strict';

const { Client } = require('pg');
const { createPool } = require('../app/src/db');
const { PostgresStore } = require('../app/src/postgres-store');
const { migrate } = require('../scripts/migrate-sheets-to-pg');
const { sampleSheets } = require('../scripts/generate-sample-data');

const ADMIN_URL = process.env.TEST_ADMIN_URL || 'postgres://ofek_test:ofek_test_local@127.0.0.1:5432/ofek_test';
const APP_URL = process.env.TEST_DATABASE_URL || 'postgres://ofek_app:ofek_app_local@127.0.0.1:5432/ofek_test';

async function resetAndSeed() {
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`
      TRUNCATE migration_import_keys, signed_forms, prescriptions, stock, notes, medications,
               residents, houses, permissions RESTART IDENTITY CASCADE
    `);
    await admin.query('TRUNCATE change_log, access_log RESTART IDENTITY');
    await admin.query('BEGIN');
    await migrate(admin, sampleSheets());
    await admin.query('COMMIT');
  } catch (err) {
    try { await admin.query('ROLLBACK'); } catch (e) {}
    throw err;
  } finally {
    await admin.end();
  }
}

function appPool() {
  return createPool(APP_URL);
}

function storeFor(pool) {
  return new PostgresStore(pool, { ownerEmail: 'owner@example.test' });
}

module.exports = { ADMIN_URL, APP_URL, resetAndSeed, appPool, storeFor };
