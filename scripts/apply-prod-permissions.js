#!/usr/bin/env node
'use strict';

/**
 * Explicit production permissions after the sheet copy.
 * Owner approval, 2027-01-01:
 *   moshe@ofek.care   owner, all houses
 *   limord@ofek.care  edit lotem, gefen, elisha
 *   arianas@ofek.care edit lotem, gefen, elisha
 *   elint@ofek.care   edit elisha only
 *
 * Refuses ofek_prod unless --allow-prod is set.
 */

const { Client } = require('pg');

const ROWS = [
  { email: 'moshe@ofek.care', role: 'עריכה', houses: 'הכל' },
  { email: 'limord@ofek.care', role: 'עריכה', houses: 'lotem, gefen, elisha' },
  { email: 'arianas@ofek.care', role: 'עריכה', houses: 'lotem, gefen, elisha' },
  { email: 'elint@ofek.care', role: 'עריכה', houses: 'elisha' }
];

function dbNameFromUrl(url) {
  try {
    return decodeURIComponent(new URL(url.replace(/^postgres(ql)?:/, 'http:')).pathname.replace(/^\//, ''));
  } catch (e) {
    return '';
  }
}

async function applyProdPermissions(client) {
  for (const row of ROWS) {
    await client.query(
      `INSERT INTO permissions (email, role, houses, removed)
       VALUES ($1,$2,$3,FALSE)
       ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, houses = EXCLUDED.houses, removed = FALSE`,
      [row.email, row.role, row.houses]
    );
  }
  return ROWS.map((r) => ({ email: r.email, role: r.role, houses: r.houses }));
}

async function main() {
  const url = process.env.DATABASE_URL;
  const allowProd = process.argv.indexOf('--allow-prod') >= 0;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const dbName = dbNameFromUrl(url);
  if (dbName === 'ofek_prod' && !allowProd) {
    console.error('Refusing to write permissions on ofek_prod unless --allow-prod is set.');
    process.exit(2);
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const applied = await applyProdPermissions(client);
    applied.forEach((r) => console.log(r.email + '\t' + r.role + '\t' + r.houses));
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = { applyProdPermissions, ROWS };
