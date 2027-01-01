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

async function checkAuditImmutability() {
  const url = process.env.ADMIN_DATABASE_URL;
  const role = process.env.APP_DB_USER;
  if (!url || !role) return { skipped: true };
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const ident = '"' + role.replace(/"/g, '""') + '"';
    await client.query('SET ROLE ' + ident);
    let updateFailed = false;
    let deleteFailed = false;
    try { await client.query("UPDATE change_log SET action = 'tamper'"); } catch (e) { updateFailed = true; }
    try { await client.query('DELETE FROM change_log'); } catch (e) { deleteFailed = true; }
    await client.query('RESET ROLE');
    assert(updateFailed, 'app role was able to UPDATE change_log');
    assert(deleteFailed, 'app role was able to DELETE change_log');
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
    const unauth = await fetch(base + '/health');
    assert(unauth.status === 401 || unauth.status === 403, 'unauthenticated /health was not rejected: ' + unauth.status);
  }

  const healthHeaders = {};
  if (token) healthHeaders.Authorization = 'Bearer ' + token;
  const health = await fetch(base + '/health', { headers: healthHeaders });
  assert(health.ok, 'health failed: ' + health.status);

  const listed = await post(base, secret, token, { action: 'apiBootstrap', email: 'editor.lotem@example.test' });
  assert(listed.json && listed.json.ok === true, 'listed user bootstrap failed: ' + JSON.stringify(listed.json));
  const houses = (listed.json.houses || []).map((h) => h.id);
  assert(houses.length === 1 && houses[0] === 'lotem', 'listed user saw unexpected houses: ' + houses.join(','));
  assert(houses.indexOf('gefen') < 0 && houses.indexOf('elisha') < 0, 'listed user saw another house');

  const unlisted = await post(base, secret, token, { action: 'apiBootstrap', email: 'nobody@example.test' });
  assert(unlisted.json && unlisted.json.ok === false && unlisted.json.error === 'denied', 'unlisted user was not denied');
  assert(unlisted.json.houses === undefined, 'unlisted user received house data');

  const noSecret = await post(base, 'wrong-secret', token, { action: 'apiBootstrap', email: 'editor.lotem@example.test' });
  assert(noSecret.status === 401, 'request with wrong secret was not rejected');

  if (requireCloudRunAuth) {
    const noToken = await post(base, secret, '', { action: 'apiBootstrap', email: 'editor.lotem@example.test' });
    assert(noToken.status === 401 || noToken.status === 403, 'request without Cloud Run identity token was not rejected');
  }

  const audit = await checkAuditImmutability();
  console.log(JSON.stringify({
    ok: true,
    health: health.status,
    listedHouses: houses,
    unlistedDenied: true,
    wrongSecretRejected: true,
    invokerAuth: token ? true : 'local',
    auditImmutable: audit.skipped ? 'skipped' : true
  }));
}

main().catch((err) => {
  console.error('SMOKE FAIL:', err.message || err);
  process.exit(1);
});
