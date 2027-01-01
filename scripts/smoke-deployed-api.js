#!/usr/bin/env node
'use strict';

/**
 * Smoke / e2e checks against a deployed test API.
 * Required env:
 *   DATA_API_URL
 *   DATA_API_SECRET
 * Optional:
 *   IDENTITY_TOKEN  - Cloud Run identity token (invoker SA or owner)
 *   REQUIRE_CLOUD_RUN_AUTH=1 - fail if unauthenticated Cloud Run calls succeed
 *   ADMIN_DATABASE_URL - if set, also checks audit-log immutability as the app role
 *   APP_DB_USER
 *
 * The audit check does not SET ROLE. On Cloud SQL the owner IAM user is not a
 * member of the app IAM role, and SET ROLE would fail even for cloudsqlsuperuser.
 */

const { Client } = require('pg');

async function post(base, secret, token, body) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Ofek-Backend-Secret': secret
  };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(base, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (e) { json = { ok: false, raw: text, status: res.status }; }
  return { status: res.status, json };
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

const results = [];

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: detail == null ? true : detail });
    console.log('PASS', name);
  } catch (err) {
    results.push({ name, ok: false, detail: String(err && err.message || err) });
    console.log('FAIL', name, String(err && err.message || err));
  }
}

async function checkAuditImmutability() {
  const url = process.env.ADMIN_DATABASE_URL;
  const role = process.env.APP_DB_USER;
  if (!url || !role) return { skipped: true };
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const priv = await client.query(
      `SELECT
         has_table_privilege($1, 'change_log', 'UPDATE') AS change_update,
         has_table_privilege($1, 'change_log', 'DELETE') AS change_delete,
         has_table_privilege($1, 'access_log', 'UPDATE') AS access_update,
         has_table_privilege($1, 'access_log', 'DELETE') AS access_delete,
         has_table_privilege($1, 'change_log', 'INSERT') AS change_insert,
         has_table_privilege($1, 'residents', 'DELETE') AS residents_delete`,
      [role]
    );
    const row = priv.rows[0];
    assert(row.change_insert === true, 'app role cannot INSERT change_log');
    assert(row.change_update === false, 'app role has UPDATE on change_log');
    assert(row.change_delete === false, 'app role has DELETE on change_log');
    assert(row.access_update === false, 'app role has UPDATE on access_log');
    assert(row.access_delete === false, 'app role has DELETE on access_log');
    assert(row.residents_delete === false, 'app role has DELETE on residents');
    const triggers = await client.query(
      `SELECT tgname FROM pg_trigger
        WHERE tgname IN ('change_log_immutable', 'access_log_immutable')
          AND NOT tgisinternal`
    );
    assert(triggers.rows.length === 2, 'append-only log triggers are missing');
    return { skipped: false, ok: true };
  } finally {
    await client.end();
  }
}

async function main() {
  const base = String(process.env.DATA_API_URL || '').replace(/\/$/, '');
  const secret = process.env.DATA_API_SECRET;
  const token = process.env.IDENTITY_TOKEN || '';
  const requireCloudRunAuth = process.env.REQUIRE_CLOUD_RUN_AUTH === '1';
  if (!base || !secret) {
    console.error('DATA_API_URL and DATA_API_SECRET are required');
    process.exit(1);
  }
  if (requireCloudRunAuth && !token) {
    throw new Error('IDENTITY_TOKEN is required when REQUIRE_CLOUD_RUN_AUTH=1');
  }

  if (requireCloudRunAuth) {
    await check('unauthenticated /health rejected', async () => {
      const unauth = await fetch(base + '/health');
      assert(unauth.status === 401 || unauth.status === 403, 'status ' + unauth.status);
      return unauth.status;
    });
  }

  await check('authenticated /health', async () => {
    const healthHeaders = {};
    if (token) healthHeaders.Authorization = 'Bearer ' + token;
    const health = await fetch(base + '/health', { headers: healthHeaders });
    assert(health.ok, 'status ' + health.status);
    return health.status;
  });

  let houses = [];
  await check('listed user sees only own houses', async () => {
    const listed = await post(base, secret, token, { action: 'apiBootstrap', email: 'editor.lotem@example.test' });
    assert(listed.json && listed.json.ok === true, JSON.stringify(listed.json));
    houses = (listed.json.houses || []).map((h) => h.id);
    assert(houses.length === 1 && houses[0] === 'lotem', 'houses=' + houses.join(','));
    return houses;
  });

  await check('unlisted user sees nothing', async () => {
    const unlisted = await post(base, secret, token, { action: 'apiBootstrap', email: 'nobody@example.test' });
    assert(unlisted.json && unlisted.json.ok === false && unlisted.json.error === 'denied', JSON.stringify(unlisted.json));
    assert(unlisted.json.houses === undefined, 'unlisted user received house data');
    return unlisted.json.error;
  });

  await check('wrong backend secret rejected', async () => {
    const noSecret = await post(base, 'wrong-secret', token, { action: 'apiBootstrap', email: 'editor.lotem@example.test' });
    assert(noSecret.status === 401, 'status ' + noSecret.status);
    return noSecret.status;
  });

  if (requireCloudRunAuth) {
    await check('missing Cloud Run identity token rejected', async () => {
      const noToken = await post(base, secret, '', { action: 'apiBootstrap', email: 'editor.lotem@example.test' });
      assert(noToken.status === 401 || noToken.status === 403, 'status ' + noToken.status);
      return noToken.status;
    });
  }

  await check('audit log immutable for app role', async () => {
    const audit = await checkAuditImmutability();
    return audit.skipped ? 'skipped' : true;
  });

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({
    ok: failed.length === 0,
    checks: results
  }));
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error('SMOKE FAIL:', err.message || err);
  process.exit(1);
});
