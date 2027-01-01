#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const dbName = decodeURIComponent(new URL(url.replace(/^postgres(ql)?:/, 'http:')).pathname.replace(/^\//, ''));
  if (dbName === 'ofek_prod' && process.env.ALLOW_PROD !== '1' && process.argv.indexOf('--allow-prod') < 0) {
    console.error('Refusing to apply migrations to ofek_prod without --allow-prod or ALLOW_PROD=1');
    process.exit(2);
  }
  const dir = path.join(__dirname, '..', 'db', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const who = await client.query('SELECT current_user AS u, current_database() AS d');
    console.log('migrating as', who.rows[0].u, 'on', who.rows[0].d);
    if (process.env.REQUIRE_CLOUDSQL_SUPERUSER === '1') {
      const role = await client.query(
        "SELECT pg_has_role(current_user, 'cloudsqlsuperuser', 'member') AS ok"
      );
      if (!role.rows[0].ok) {
        throw new Error('Migrating IAM user is not a member of cloudsqlsuperuser. Assign it with gcloud sql users assign-roles.');
      }
    }
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    for (const file of files) {
      const id = file.replace(/\.sql$/, '');
      const done = await client.query('SELECT 1 FROM schema_migrations WHERE id = $1', [id]);
      if (done.rows.length) {
        console.log('skip', id);
        continue;
      }
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
        await client.query('COMMIT');
        console.log('applied', id);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
    const db = (await client.query('SELECT current_database() AS d')).rows[0].d;
    if (db === 'ofek_prod' && process.env.ALLOW_PROD !== '1' && process.argv.indexOf('--allow-prod') < 0) {
      throw new Error('connected database is ofek_prod');
    }
    await client.query('GRANT CONNECT ON DATABASE ' + db + ' TO ofek_app').catch(() => {});
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
