#!/usr/bin/env node
'use strict';

/**
 * Idempotent one-shot migration from a JSON export of the Google Sheet tabs
 * into PostgreSQL. Does not connect to Google. Does not connect to Cloud SQL
 * unless DATABASE_URL is provided by the operator.
 *
 * Usage:
 *   node scripts/migrate-sheets-to-pg.js --input tests/data/sample-sheets.json
 *   node scripts/migrate-sheets-to-pg.js --input dump.json --allow-prod
 *
 * Refuses to run against a database named ofek_prod unless --allow-prod is set.
 * Upserts overwrite matching keys. Run only while the Sheet is still the source
 * of truth. After cutover, do not re-run against production.
 */

const fs = require('fs');
const { Client } = require('pg');
const { rxNormCycle } = require('../app/src/calculations');

const TAB_TABLE = {
  'בתים': 'houses',
  'דיירים': 'residents',
  'תרופות': 'medications',
  'הערות': 'notes',
  'מלאי': 'stock',
  'מרשמים': 'prescriptions',
  'הרשאות': 'permissions',
  'יומן שינויים': 'change_log',
  'גישה': 'access_log',
  'טפסים חתומים': 'signed_forms'
};

function parseArgs(argv) {
  const out = { input: '', allowProd: false, dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--input') out.input = argv[++i];
    else if (argv[i] === '--allow-prod') out.allowProd = true;
    else if (argv[i] === '--dry-run') out.dryRun = true;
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

async function upsert(client, sql, params) {
  await client.query(sql, params);
}

async function seen(client, kind, key) {
  const r = await client.query('SELECT 1 FROM migration_import_keys WHERE kind = $1 AND key = $2', [kind, key]);
  return r.rows.length > 0;
}

async function mark(client, kind, key) {
  await client.query(
    'INSERT INTO migration_import_keys (kind, key) VALUES ($1,$2) ON CONFLICT DO NOTHING',
    [kind, key]
  );
}

async function migrate(client, dump) {
  const tabs = dump.tabs || dump;
  const report = [];

  async function countTable(table) {
    const r = await client.query('SELECT count(*)::int AS n FROM ' + table);
    return r.rows[0].n;
  }

  // houses
  {
    const tab = tabs['בתים'] || { rows: [] };
    const rows = nonemptyRows(tab).filter((r) => cell(r, 0) !== '');
    for (const r of rows) {
      await upsert(client,
        `INSERT INTO houses (id, framework, name, logo, date_text, sort_order, removed)
         VALUES ($1,$2,$3,$4,$5,$6,FALSE)
         ON CONFLICT (id) DO UPDATE SET framework = EXCLUDED.framework, name = EXCLUDED.name,
           logo = EXCLUDED.logo, date_text = EXCLUDED.date_text, sort_order = EXCLUDED.sort_order`,
        [cell(r, 0), cell(r, 1), cell(r, 2) || cell(r, 0), cell(r, 3), cell(r, 4), Number(cell(r, 5)) || 0]
      );
    }
    report.push({ tab: 'בתים', table: 'houses', source: rows.length, target: await countTable('houses') });
  }

  // residents
  {
    const tab = tabs['דיירים'] || { rows: [], headers: [] };
    const healthCol = headerIndex(tab, 'קופת חולים', 9);
    const rxCol = headerIndex(tab, 'תאריך קבלת תרופות', 10);
    const rows = nonemptyRows(tab).filter((r) => cell(r, 0) !== '');
    for (const r of rows) {
      await upsert(client,
        `INSERT INTO residents (id, house_id, sort_order, name, id_number, birth_date, cardex_date, version, removed, health_fund, received_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO UPDATE SET house_id = EXCLUDED.house_id, sort_order = EXCLUDED.sort_order,
           name = EXCLUDED.name, id_number = EXCLUDED.id_number, birth_date = EXCLUDED.birth_date,
           cardex_date = EXCLUDED.cardex_date, version = EXCLUDED.version, removed = EXCLUDED.removed,
           health_fund = EXCLUDED.health_fund, received_date = EXCLUDED.received_date`,
        [cell(r, 0), cell(r, 1), Number(cell(r, 2)) || 0, cell(r, 3) || cell(r, 0), cell(r, 4), cell(r, 5),
          cell(r, 6), Number(cell(r, 7)) || 1, cell(r, 8) === 'כן', cell(r, healthCol), cell(r, rxCol)]
      );
    }
    report.push({ tab: 'דיירים', table: 'residents', source: rows.length, target: await countTable('residents') });
  }

  {
    const tab = tabs['תרופות'] || { rows: [] };
    const rows = nonemptyRows(tab).filter((r) => cell(r, 0) !== '');
    for (const r of rows) {
      await upsert(client,
        `INSERT INTO medications (id, resident_id, sort_order, part_of_day, time_text, drug, dose, removed)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET resident_id = EXCLUDED.resident_id, sort_order = EXCLUDED.sort_order,
           part_of_day = EXCLUDED.part_of_day, time_text = EXCLUDED.time_text, drug = EXCLUDED.drug,
           dose = EXCLUDED.dose, removed = EXCLUDED.removed`,
        [cell(r, 0), cell(r, 1), Number(cell(r, 2)) || 0, cell(r, 3), cell(r, 4), cell(r, 5), cell(r, 6), cell(r, 7) === 'כן']
      );
    }
    report.push({ tab: 'תרופות', table: 'medications', source: rows.length, target: await countTable('medications') });
  }

  {
    const tab = tabs['הערות'] || { rows: [] };
    const rows = nonemptyRows(tab).filter((r) => cell(r, 0) !== '');
    for (const r of rows) {
      const kind = cell(r, 3) === 'sos' ? 'sos' : 'note';
      await upsert(client,
        `INSERT INTO notes (id, resident_id, sort_order, kind, text, removed)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO UPDATE SET resident_id = EXCLUDED.resident_id, sort_order = EXCLUDED.sort_order,
           kind = EXCLUDED.kind, text = EXCLUDED.text, removed = EXCLUDED.removed`,
        [cell(r, 0), cell(r, 1), Number(cell(r, 2)) || 0, kind, cell(r, 4), cell(r, 5) === 'כן']
      );
    }
    report.push({ tab: 'הערות', table: 'notes', source: rows.length, target: await countTable('notes') });
  }

  {
    const tab = tabs['מלאי'] || { rows: [] };
    const rows = nonemptyRows(tab).filter((r) => cell(r, 0) !== '');
    for (const r of rows) {
      await upsert(client,
        `INSERT INTO stock (med_id, resident_id, quantity, unit, threshold, updated_at, updated_by, removed)
         VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE)
         ON CONFLICT (med_id) DO UPDATE SET resident_id = EXCLUDED.resident_id, quantity = EXCLUDED.quantity,
           unit = EXCLUDED.unit, threshold = EXCLUDED.threshold, updated_at = EXCLUDED.updated_at,
           updated_by = EXCLUDED.updated_by`,
        [cell(r, 0), cell(r, 1), cell(r, 2), cell(r, 3), cell(r, 4), cell(r, 5), cell(r, 6)]
      );
    }
    report.push({ tab: 'מלאי', table: 'stock', source: rows.length, target: await countTable('stock') });
  }

  {
    const tab = tabs['מרשמים'] || { rows: [] };
    const rows = nonemptyRows(tab).filter((r) => cell(r, 0) !== '');
    for (const r of rows) {
      const cycle = rxNormCycle(cell(r, 3));
      const cycleLabel = cycle === '30d' ? '30 יום' : cycle === '3m' ? '3 חודשים' : cell(r, 3);
      await upsert(client,
        `INSERT INTO prescriptions (med_id, resident_id, drug, cycle, last_received, next_due, updated_at, updated_by, history_json, removed)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,FALSE)
         ON CONFLICT (med_id) DO UPDATE SET resident_id = EXCLUDED.resident_id, drug = EXCLUDED.drug,
           cycle = EXCLUDED.cycle, last_received = EXCLUDED.last_received, next_due = EXCLUDED.next_due,
           updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by, history_json = EXCLUDED.history_json`,
        [cell(r, 0), cell(r, 1), cell(r, 2), cycleLabel, cell(r, 4), cell(r, 5), cell(r, 6), cell(r, 7), cell(r, 8) || '[]']
      );
    }
    report.push({ tab: 'מרשמים', table: 'prescriptions', source: rows.length, target: await countTable('prescriptions') });
  }

  {
    const tab = tabs['הרשאות'] || { rows: [] };
    const rows = nonemptyRows(tab).filter((r) => cell(r, 0) !== '');
    const byEmail = {};
    rows.forEach((r) => {
      const email = cell(r, 0).trim().toLowerCase();
      if (!byEmail[email]) byEmail[email] = { email, role: cell(r, 1).trim(), houses: cell(r, 2).trim() };
      else {
        // Most restrictive combination, matching the live API.
        const role = cell(r, 1).trim();
        if (role === 'צפייה' || role === 'צפיה') byEmail[email].role = role;
        const a = byEmail[email].houses;
        const b = cell(r, 2).trim();
        if (!a || !b) byEmail[email].houses = '';
        else if (a === 'הכל') byEmail[email].houses = b;
        else if (b !== 'הכל') {
          const setB = {};
          b.split(/[,،;]/).forEach((p) => { setB[p.trim()] = true; });
          byEmail[email].houses = a.split(/[,،;]/).map((p) => p.trim()).filter((p) => setB[p]).join(', ');
        }
      }
    });
    for (const email of Object.keys(byEmail)) {
      const p = byEmail[email];
      let role = p.role;
      if (role === 'צפיה') role = 'צפייה';
      if (role !== 'עריכה' && role !== 'צפייה') role = 'צפייה';
      await upsert(client,
        `INSERT INTO permissions (email, role, houses, removed)
         VALUES ($1,$2,$3,FALSE)
         ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role, houses = EXCLUDED.houses, removed = FALSE`,
        [p.email, role, p.houses]
      );
    }
    report.push({ tab: 'הרשאות', table: 'permissions', source: rows.length, target: await countTable('permissions') });
  }

  {
    const tab = tabs['טפסים חתומים'] || { rows: [] };
    const rows = nonemptyRows(tab).filter((r) => cell(r, 0) !== '');
    for (const r of rows) {
      await upsert(client,
        `INSERT INTO signed_forms (id, resident_id, house_id, house_name, visit_date, sharepoint_item_id, uploaded_by, uploaded_at, request_id, sharepoint_site_id, removed)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,FALSE)
         ON CONFLICT (id) DO UPDATE SET resident_id = EXCLUDED.resident_id, house_id = EXCLUDED.house_id,
           house_name = EXCLUDED.house_name, visit_date = EXCLUDED.visit_date,
           sharepoint_item_id = EXCLUDED.sharepoint_item_id, uploaded_by = EXCLUDED.uploaded_by,
           uploaded_at = EXCLUDED.uploaded_at, request_id = EXCLUDED.request_id,
           sharepoint_site_id = EXCLUDED.sharepoint_site_id`,
        [cell(r, 0), cell(r, 1), cell(r, 2), cell(r, 3), cell(r, 4), cell(r, 5), cell(r, 6), cell(r, 7), cell(r, 8) || cell(r, 0), cell(r, 9)]
      );
    }
    report.push({ tab: 'טפסים חתומים', table: 'signed_forms', source: rows.length, target: await countTable('signed_forms') });
  }

  {
    const tab = tabs['יומן שינויים'] || { rows: [] };
    const rows = nonemptyRows(tab);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const key = JSON.stringify(r);
      if (await seen(client, 'change_log', key)) continue;
      await client.query(
        `INSERT INTO change_log (at_text, actor, house_name, resident_name, item, field, old_value, new_value, action)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [cell(r, 0), cell(r, 1), cell(r, 2), cell(r, 3), cell(r, 4), cell(r, 5), cell(r, 6), cell(r, 7), cell(r, 8)]
      );
      await mark(client, 'change_log', key);
    }
    report.push({ tab: 'יומן שינויים', table: 'change_log', source: rows.length, target: await countTable('change_log') });
  }

  {
    const tab = tabs['גישה'] || { rows: [] };
    const rows = nonemptyRows(tab);
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const key = JSON.stringify(r);
      if (await seen(client, 'access_log', key)) continue;
      const result = cell(r, 2);
      await client.query(
        `INSERT INTO access_log (at_text, actor, result, action, allowed)
         VALUES ($1,$2,$3,$4,$5)`,
        [cell(r, 0), cell(r, 1), result, '', result !== 'נדחה']
      );
      await mark(client, 'access_log', key);
    }
    report.push({ tab: 'גישה', table: 'access_log', source: rows.length, target: await countTable('access_log') });
  }

  return report;
}

function printReport(report) {
  console.log('tab\ttable\tsource\ttarget\tmatch');
  let ok = true;
  report.forEach((r) => {
    const match = r.source === r.target || (r.table === 'permissions' && r.target <= r.source);
    if (r.table !== 'permissions' && r.source !== r.target) ok = false;
    if (r.table === 'permissions' && r.target === 0 && r.source > 0) ok = false;
    console.log([r.tab, r.table, r.source, r.target, match ? 'yes' : 'NO'].join('\t'));
  });
  return ok;
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.input) {
    console.error('Usage: node scripts/migrate-sheets-to-pg.js --input dump.json [--allow-prod] [--dry-run]');
    process.exit(1);
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const dbName = dbNameFromUrl(url);
  if (dbName === 'ofek_prod' && !args.allowProd) {
    console.error('Refusing to run against ofek_prod unless --allow-prod is set.');
    process.exit(2);
  }
  const dump = JSON.parse(fs.readFileSync(args.input, 'utf8'));
  if (args.dryRun) {
    const tabs = dump.tabs || dump;
    Object.keys(TAB_TABLE).forEach((tab) => {
      const rows = nonemptyRows(tabs[tab] || { rows: [] });
      console.log(tab + '\t' + rows.length);
    });
    return;
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    const report = await migrate(client, dump);
    await client.query('COMMIT');
    const ok = printReport(report);
    if (!ok) {
      console.error('Row-count mismatch. Investigate before cutover.');
      process.exit(3);
    }
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    throw err;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { migrate, parseArgs, dbNameFromUrl, nonemptyRows, TAB_TABLE };
