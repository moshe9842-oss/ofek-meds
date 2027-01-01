#!/usr/bin/env node
'use strict';

/**
 * Compare a sheet export with PostgreSQL. Prints counts and mismatch totals only.
 * Does not print resident names, IDs, or cell values.
 *
 *   DATABASE_URL=... node scripts/verify-sheet-vs-pg.js --input dump.json [--allow-prod]
 */

const fs = require('fs');
const { Client } = require('pg');

function parseArgs(argv) {
  const out = { input: '', allowProd: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--input') out.input = argv[++i];
    else if (argv[i] === '--allow-prod') out.allowProd = true;
  }
  return out;
}

function dbNameFromUrl(url) {
  try {
    return decodeURIComponent(new URL(url.replace(/^postgres(ql)?:/, 'http:')).pathname.replace(/^\//, ''));
  } catch (e) {
    return '';
  }
}

function cell(row, i) {
  return row && row[i] != null ? String(row[i]) : '';
}

function nonemptyRows(tab) {
  if (!tab || !Array.isArray(tab.rows)) return [];
  return tab.rows.filter((r) => Array.isArray(r) && r.some((c) => String(c == null ? '' : c).trim() !== ''));
}

function headerIndex(tab, name, fallback) {
  const headers = (tab && tab.headers) || [];
  const i = headers.findIndex((h) => String(h || '').trim() === name);
  return i >= 0 ? i : fallback;
}

async function main() {
  const args = parseArgs(process.argv);
  const url = process.env.DATABASE_URL;
  if (!args.input || !url) {
    console.error('Usage: DATABASE_URL=... node scripts/verify-sheet-vs-pg.js --input dump.json [--allow-prod]');
    process.exit(1);
  }
  const dbName = dbNameFromUrl(url);
  if (dbName === 'ofek_prod' && !args.allowProd) {
    console.error('Refusing to verify ofek_prod unless --allow-prod is set.');
    process.exit(2);
  }
  const dump = JSON.parse(fs.readFileSync(args.input, 'utf8'));
  const tabs = dump.tabs || dump;
  const client = new Client({ connectionString: url });
  await client.connect();
  let failed = 0;
  try {
    async function checkKeyed(tabName, table, idIndex, fields) {
      const rows = nonemptyRows(tabs[tabName] || { rows: [] }).filter((r) => cell(r, idIndex) !== '');
      const db = await client.query('SELECT * FROM ' + table);
      const byId = {};
      db.rows.forEach((r) => { byId[String(r[fields.id])] = r; });
      let missing = 0;
      let mismatch = 0;
      rows.forEach((r) => {
        const id = cell(r, idIndex);
        const got = byId[id];
        if (!got) { missing++; return; }
        const bad = fields.cols.some((col) => String(got[col.db] == null ? '' : got[col.db]) !== col.sheet(r, tabs[tabName]));
        if (bad) mismatch++;
      });
      const extra = db.rows.length - (rows.length - missing);
      const ok = missing === 0 && mismatch === 0 && db.rows.length === rows.length;
      if (!ok) failed++;
      console.log([tabName, table, rows.length, db.rows.length, missing, mismatch, extra < 0 ? 0 : extra, ok ? 'yes' : 'NO'].join('\t'));
    }

    console.log('tab\ttable\tsource\ttarget\tmissing\tmismatch\textra\tmatch');
    await checkKeyed('בתים', 'houses', 0, {
      id: 'id',
      cols: [
        { db: 'framework', sheet: (r) => cell(r, 1) },
        { db: 'name', sheet: (r) => cell(r, 2) || cell(r, 0) },
        { db: 'logo', sheet: (r) => cell(r, 3) },
        { db: 'date_text', sheet: (r) => cell(r, 4) }
      ]
    });
    const residentsTab = tabs['דיירים'] || { headers: [] };
    const healthCol = headerIndex(residentsTab, 'קופת חולים', 9);
    const rxCol = headerIndex(residentsTab, 'תאריך קבלת תרופות', 10);
    await checkKeyed('דיירים', 'residents', 0, {
      id: 'id',
      cols: [
        { db: 'house_id', sheet: (r) => cell(r, 1) },
        { db: 'name', sheet: (r) => cell(r, 3) || cell(r, 0) },
        { db: 'id_number', sheet: (r) => cell(r, 4) },
        { db: 'birth_date', sheet: (r) => cell(r, 5) },
        { db: 'cardex_date', sheet: (r) => cell(r, 6) },
        { db: 'health_fund', sheet: (r) => cell(r, healthCol) },
        { db: 'received_date', sheet: (r) => cell(r, rxCol) }
      ]
    });
    await checkKeyed('תרופות', 'medications', 0, {
      id: 'id',
      cols: [
        { db: 'resident_id', sheet: (r) => cell(r, 1) },
        { db: 'part_of_day', sheet: (r) => cell(r, 3) },
        { db: 'time_text', sheet: (r) => cell(r, 4) },
        { db: 'drug', sheet: (r) => cell(r, 5) },
        { db: 'dose', sheet: (r) => cell(r, 6) }
      ]
    });
    await checkKeyed('הערות', 'notes', 0, {
      id: 'id',
      cols: [
        { db: 'resident_id', sheet: (r) => cell(r, 1) },
        { db: 'text', sheet: (r) => cell(r, 4) }
      ]
    });
    await checkKeyed('מלאי', 'stock', 0, {
      id: 'med_id',
      cols: [
        { db: 'resident_id', sheet: (r) => cell(r, 1) },
        { db: 'quantity', sheet: (r) => cell(r, 2) },
        { db: 'unit', sheet: (r) => cell(r, 3) },
        { db: 'threshold', sheet: (r) => cell(r, 4) }
      ]
    });
    await checkKeyed('מרשמים', 'prescriptions', 0, {
      id: 'med_id',
      cols: [
        { db: 'resident_id', sheet: (r) => cell(r, 1) },
        { db: 'drug', sheet: (r) => cell(r, 2) },
        { db: 'last_received', sheet: (r) => cell(r, 4) },
        { db: 'next_due', sheet: (r) => cell(r, 5) }
      ]
    });
    await checkKeyed('טפסים חתומים', 'signed_forms', 0, {
      id: 'id',
      cols: [
        { db: 'resident_id', sheet: (r) => cell(r, 1) },
        { db: 'house_id', sheet: (r) => cell(r, 2) },
        { db: 'visit_date', sheet: (r) => cell(r, 4) },
        { db: 'sharepoint_item_id', sheet: (r) => cell(r, 5) }
      ]
    });

    const permRows = nonemptyRows(tabs['הרשאות'] || { rows: [] }).filter((r) => cell(r, 0) !== '');
    const permCount = await client.query('SELECT count(*)::int AS n FROM permissions WHERE removed = FALSE');
    console.log(['הרשאות', 'permissions', permRows.length, permCount.rows[0].n, '-', '-', '-', 'copied'].join('\t'));

    const changeRows = nonemptyRows(tabs['יומן שינויים'] || { rows: [] });
    const changeCount = await client.query('SELECT count(*)::int AS n FROM change_log');
    const changeOk = changeCount.rows[0].n === changeRows.length;
    if (!changeOk) failed++;
    console.log(['יומן שינויים', 'change_log', changeRows.length, changeCount.rows[0].n, '-', '-', '-', changeOk ? 'yes' : 'NO'].join('\t'));

    const accessRows = nonemptyRows(tabs['גישה'] || { rows: [] });
    const accessCount = await client.query('SELECT count(*)::int AS n FROM access_log');
    const accessOk = accessCount.rows[0].n === accessRows.length;
    if (!accessOk) failed++;
    console.log(['גישה', 'access_log', accessRows.length, accessCount.rows[0].n, '-', '-', '-', accessOk ? 'yes' : 'NO'].join('\t'));
  } finally {
    await client.end();
  }
  if (failed) {
    console.error('Content verification failed.');
    process.exit(3);
  }
  console.log('content verification passed');
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
