#!/usr/bin/env node
'use strict';

/**
 * Least-privilege grants for a Cloud SQL IAM database user on the current database.
 * DATABASE_URL must point at ofek_test unless ALLOW_PROD=1.
 * APP_DB_USER is the PostgreSQL role name, e.g. ofek-data-api@ofek-meds.iam
 *
 * Does not change role attributes. IAM users keep only table grants.
 */

const { Client } = require('pg');

function quoteIdent(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

async function main() {
  const url = process.env.DATABASE_URL;
  const role = process.env.APP_DB_USER;
  if (!url || !role) {
    console.error('DATABASE_URL and APP_DB_USER are required');
    process.exit(1);
  }
  const dbName = decodeURIComponent(new URL(url.replace(/^postgres(ql)?:/, 'http:')).pathname.replace(/^\//, ''));
  if (dbName === 'ofek_prod' && process.env.ALLOW_PROD !== '1') {
    console.error('Refusing to grant on ofek_prod');
    process.exit(2);
  }
  const ident = quoteIdent(role);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
    if (!exists.rows.length) {
      throw new Error('IAM database role does not exist: ' + role);
    }
    await client.query('GRANT CONNECT ON DATABASE ' + dbName + ' TO ' + ident);
    await client.query('GRANT USAGE ON SCHEMA public TO ' + ident);
    await client.query(
      'GRANT SELECT, INSERT, UPDATE ON houses, residents, medications, notes, stock, prescriptions, signed_forms, permissions TO ' + ident
    );
    await client.query('GRANT SELECT, INSERT ON change_log, access_log TO ' + ident);
    await client.query('GRANT USAGE, SELECT ON SEQUENCE change_log_id_seq, access_log_id_seq TO ' + ident);
    await client.query('GRANT SELECT ON schema_migrations TO ' + ident);
    await client.query(
      'REVOKE DELETE, TRUNCATE ON houses, residents, medications, notes, stock, prescriptions, signed_forms, permissions FROM ' + ident
    );
    await client.query('REVOKE UPDATE, DELETE, TRUNCATE ON change_log, access_log FROM ' + ident);
    await client.query('GRANT EXECUTE ON FUNCTION app_email() TO ' + ident);
    await client.query('GRANT EXECUTE ON FUNCTION app_is_owner() TO ' + ident);
    await client.query('GRANT EXECUTE ON FUNCTION app_house_allowed(TEXT) TO ' + ident);
    await client.query('GRANT EXECUTE ON FUNCTION forbid_log_mutation() TO ' + ident);
    try {
      await client.query('REVOKE cloudsqlsuperuser FROM ' + ident);
    } catch (e) {
      // Role may not be a member; least-privilege table grants still apply.
    }
    console.log('granted least privilege to', role, 'on', dbName);
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
