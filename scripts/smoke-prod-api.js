#!/usr/bin/env node
'use strict';

/**
 * Production smoke checks. Prints house ids and pass/fail only.
 * Does not print resident records.
 *
 * Required: DATA_API_URL, DATA_API_SECRET
 * Optional: IDENTITY_TOKEN, REQUIRE_CLOUD_RUN_AUTH=1, ADMIN_DATABASE_URL, APP_DB_USER, DUMP_PATH
 */

const fs = require('fs');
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

function houseIds(json) {
  return (json.houses || []).map((h) => h.id).sort();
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

async function checkAudit(url, role) {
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
    return true;
  } finally {
    await client.end();
  }
}

async function checkCounts(url, dumpPath) {
  const dump = JSON.parse(fs.readFileSync(dumpPath, 'utf8'));
  const tabs = dump.tabs || dump;
  const map = {
    'בתים': 'houses',
    'דיירים': 'residents',
    'תרופות': 'medications',
    'הערות': 'notes',
    'מלאי': 'stock',
    'מרשמים': 'prescriptions',
    'יומן שינויים': 'change_log',
    'טפסים חתומים': 'signed_forms'
  };
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const report = [];
    for (const tab of Object.keys(map)) {
      const rows = ((tabs[tab] && tabs[tab].rows) || []).filter((r) => Array.isArray(r) && r.some((c) => String(c || '').trim() !== ''));
      const n = await client.query('SELECT count(*)::int AS n FROM ' + map[tab]);
      const ok = n.rows[0].n === rows.length;
      report.push({ tab, source: rows.length, target: n.rows[0].n, ok });
      if (!ok) throw new Error(tab + ' count ' + rows.length + ' vs ' + n.rows[0].n);
    }
    return report.map((r) => r.tab + ':' + r.source).join(',');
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

  if (requireCloudRunAuth) {
    await check('unauthenticated /health rejected', async () => {
      const unauth = await fetch(base + '/health');
      assert(unauth.status === 401 || unauth.status === 403, 'status ' + unauth.status);
      return unauth.status;
    });
  }

  await check('authenticated /health', async () => {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    const health = await fetch(base + '/health', { headers });
    assert(health.ok, 'status ' + health.status);
    return health.status;
  });

  await check('owner sees all houses', async () => {
    const res = await post(base, secret, token, { action: 'apiBootstrap', email: 'moshe@ofek.care' });
    assert(res.json && res.json.ok === true, 'owner bootstrap failed');
    const ids = houseIds(res.json);
    assert(ids.length >= 3, 'owner house count ' + ids.length);
    return ids;
  });

  await check('limord edits all three houses', async () => {
    const res = await post(base, secret, token, { action: 'apiBootstrap', email: 'limord@ofek.care' });
    assert(res.json && res.json.ok === true && res.json.canEdit === true, 'limord denied');
    const ids = houseIds(res.json);
    assert(ids.join(',') === 'elisha,gefen,lotem', 'houses=' + ids.join(','));
    return ids;
  });

  await check('arianas edits all three houses', async () => {
    const res = await post(base, secret, token, { action: 'apiBootstrap', email: 'arianas@ofek.care' });
    assert(res.json && res.json.ok === true && res.json.canEdit === true, 'arianas denied');
    const ids = houseIds(res.json);
    assert(ids.join(',') === 'elisha,gefen,lotem', 'houses=' + ids.join(','));
    return ids;
  });

  await check('elint edits elisha only', async () => {
    const res = await post(base, secret, token, { action: 'apiBootstrap', email: 'elint@ofek.care' });
    assert(res.json && res.json.ok === true && res.json.canEdit === true, 'elint denied');
    const ids = houseIds(res.json);
    assert(ids.length === 1 && ids[0] === 'elisha', 'houses=' + ids.join(','));
    return ids;
  });

  await check('unlisted user sees nothing', async () => {
    const res = await post(base, secret, token, { action: 'apiBootstrap', email: 'nobody@example.test' });
    assert(res.json && res.json.ok === false && res.json.error === 'denied', 'unlisted user was not denied');
    assert(res.json.houses === undefined, 'unlisted user received house data');
    return res.json.error;
  });

  await check('wrong backend secret rejected', async () => {
    const res = await post(base, 'wrong-secret', token, { action: 'apiBootstrap', email: 'moshe@ofek.care' });
    assert(res.status === 401, 'status ' + res.status);
    return res.status;
  });

  if (requireCloudRunAuth) {
    await check('missing Cloud Run identity token rejected', async () => {
      const res = await post(base, secret, '', { action: 'apiBootstrap', email: 'moshe@ofek.care' });
      assert(res.status === 401 || res.status === 403, 'status ' + res.status);
      return res.status;
    });
  }

  if (process.env.ADMIN_DATABASE_URL && process.env.APP_DB_USER) {
    await check('audit log immutable for app role', async () => {
      return checkAudit(process.env.ADMIN_DATABASE_URL, process.env.APP_DB_USER);
    });
  }

  if (process.env.ADMIN_DATABASE_URL && process.env.DUMP_PATH) {
    await check('record counts match the sheet export', async () => {
      return checkCounts(process.env.ADMIN_DATABASE_URL, process.env.DUMP_PATH);
    });
  }

  const failed = results.filter((r) => !r.ok);
  console.log(JSON.stringify({ ok: failed.length === 0, checks: results.map((r) => ({ name: r.name, ok: r.ok })) }));
  if (failed.length) process.exit(1);
}

main().catch((err) => {
  console.error('SMOKE FAIL:', err.message || err);
  process.exit(1);
});
