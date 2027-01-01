#!/usr/bin/env node
'use strict';

/**
 * Smoke / e2e checks against a deployed test API.
 * Required env:
 *   DATA_API_URL
 *   DATA_API_SECRET
 * Optional:
 *   IDENTITY_TOKEN  - Cloud Run identity token when the service requires auth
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
  const base = process.env.DATA_API_URL;
  const secret = process.env.DATA_API_SECRET;
  const token = process.env.IDENTITY_TOKEN || '';
  if (!base || !secret) {
    console.error('DATA_API_URL and DATA_API_SECRET are required');
    process.exit(1);
  }

  const healthHeaders = {};
  if (token) healthHeaders.Authorization = 'Bearer ' + token;
  const health = await fetch(base.replace(/\/$/, '') + '/healthz', { headers: healthHeaders });
  assert(health.ok, 'healthz failed: ' + health.status);

  const listed = await post(base, secret, token, { action: 'apiBootstrap', email: 'editor.lotem@example.test' });
  assert(listed.json && listed.json.ok === true, 'listed user bootstrap failed: ' + JSON.stringify(listed.json));
  const houses = (listed.json.houses || []).map((h) => h.id);
  assert(houses.length === 1 && houses[0] === 'lotem', 'listed user saw unexpected houses: ' + houses.join(','));

  const unlisted = await post(base, secret, token, { action: 'apiBootstrap', email: 'nobody@example.test' });
  assert(unlisted.json && unlisted.json.ok === false && unlisted.json.error === 'denied', 'unlisted user was not denied');
  assert(unlisted.json.houses === undefined, 'unlisted user received house data');

  const noSecret = await post(base, 'wrong-secret', token, { action: 'apiBootstrap', email: 'editor.lotem@example.test' });
  assert(noSecret.status === 401, 'request with wrong secret was not rejected');

  const audit = await checkAuditImmutability();
  console.log(JSON.stringify({
    ok: true,
    health: health.status,
    listedHouses: houses,
    unlistedDenied: true,
    wrongSecretRejected: true,
    auditImmutable: audit.skipped ? 'skipped' : true
  }));
}

main().catch((err) => {
  console.error('SMOKE FAIL:', err.message || err);
  process.exit(1);
});
