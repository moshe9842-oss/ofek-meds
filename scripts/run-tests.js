#!/usr/bin/env node
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

function run(script) {
  const r = spawnSync(process.execPath, [script], { stdio: 'inherit', env: process.env });
  if (r.status) process.exit(r.status || 1);
}

run(path.join(__dirname, 'setup-test-db.js'));

const tests = spawnSync(process.execPath, ['--test', '--test-concurrency=1',
  'tests/unit/calculations.test.js',
  'tests/unit/permissions.test.js',
  'tests/unit/auth.test.js',
  'tests/unit/db.test.js',
  'tests/unit/cloudsql-sql.test.js',
  'tests/unit/api-override.test.js',
  'tests/unit/cutover-scripts.test.js',
  'tests/integration/store.test.js',
  'tests/integration/migration.test.js',
  'tests/e2e/api.test.js',
  'tests/e2e/smoke-local.test.js'
], { stdio: 'inherit', cwd: path.join(__dirname, '..'), env: process.env });
if (tests.status) process.exit(tests.status || 1);

const visual = spawnSync(process.execPath, ['--test', '--test-concurrency=3', 'tests/e2e/safe-area.test.js'], {
  stdio: 'inherit',
  cwd: path.join(__dirname, '..'),
  env: process.env
});
process.exit(visual.status || 0);
