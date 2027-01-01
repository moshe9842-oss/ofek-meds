#!/usr/bin/env node
'use strict';

const { Client } = require('pg');
const { spawnSync } = require('child_process');
const path = require('path');

const ADMIN_URL = process.env.TEST_ADMIN_URL || 'postgres://ofek_test:ofek_test_local@127.0.0.1:5432/ofek_test';
const APP_URL = process.env.TEST_DATABASE_URL || 'postgres://ofek_app:ofek_app_local@127.0.0.1:5432/ofek_test';

async function ensure() {
  const admin = new Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofek_app') THEN
        CREATE ROLE ofek_app LOGIN PASSWORD 'ofek_app_local' NOSUPERUSER;
      END IF;
    END $$;`);
    await admin.query(`ALTER ROLE ofek_app LOGIN PASSWORD 'ofek_app_local' NOSUPERUSER`);
  } finally {
    await admin.end();
  }

  process.env.DATABASE_URL = ADMIN_URL;
  const r = spawnSync(process.execPath, [path.join(__dirname, 'apply-migrations.js')], {
    stdio: 'inherit',
    env: process.env
  });
  if (r.status) process.exit(r.status || 1);

  const adminAfter = new Client({ connectionString: ADMIN_URL });
  await adminAfter.connect();
  try {
    await adminAfter.query('GRANT CONNECT ON DATABASE ofek_test TO ofek_app');
    await adminAfter.query('GRANT USAGE ON SCHEMA public TO ofek_app');
  } finally {
    await adminAfter.end();
  }
  process.env.TEST_DATABASE_URL = APP_URL;
  process.env.TEST_ADMIN_URL = ADMIN_URL;
}

if (require.main === module) {
  ensure().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { ensure, ADMIN_URL, APP_URL };
