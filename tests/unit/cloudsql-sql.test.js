'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

describe('Cloud SQL safe SQL', () => {
  it('does not ALTER ROLE SUPERUSER attributes in migrations or grant scripts', () => {
    const files = [
      'db/migrations/002_app_role.sql',
      'db/migrations/003_force_rls.sql',
      'db/migrations/006_unforce_rls.sql',
      'db/cloudsql-grants.sql',
      'scripts/grant-iam-app-user.js'
    ];
    files.forEach((rel) => {
      const text = fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
      const sqlOnly = text.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\*.*$/gm, '');
      assert.equal(/ALTER\s+ROLE[\s\S]{0,80}(NOSUPERUSER|SUPERUSER|NOREPLICATION)/i.test(sqlOnly), false, rel);
    });
  });
});
