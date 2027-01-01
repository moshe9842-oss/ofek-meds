#!/usr/bin/env node
'use strict';

/**
 * Export Google Sheet tabs to the JSON shape used by migrate-sheets-to-pg.js.
 * Uses the operator access token. Does not print cell values.
 *
 *   GOOGLE_ACCESS_TOKEN=... SSID=... node scripts/export-sheet-json.js --out dump.json
 *
 * User credentials need a quota project. Send x-goog-user-project, default ofek-meds.
 */

const fs = require('fs');

const TABS = [
  'בתים', 'דיירים', 'תרופות', 'הערות', 'מלאי', 'מרשמים',
  'הרשאות', 'יומן שינויים', 'גישה', 'טפסים חתומים'
];

function parseArgs(argv) {
  const out = { out: '', ssid: process.env.SSID || '' };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--out') out.out = argv[++i];
    else if (argv[i] === '--ssid') out.ssid = argv[++i];
  }
  return out;
}

function quotaProject() {
  return String(process.env.GOOGLE_CLOUD_PROJECT || process.env.PROJECT_ID || 'ofek-meds').trim() || 'ofek-meds';
}

function sheetsBase() {
  return String(process.env.SHEETS_API_BASE || 'https://sheets.googleapis.com').replace(/\/$/, '');
}

async function googleGet(token, url) {
  const res = await fetch(url, {
    headers: {
      Authorization: 'Bearer ' + token,
      'x-goog-user-project': quotaProject()
    }
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (e) { json = { error: { message: text.slice(0, 180) } }; }
  if (!res.ok) {
    const msg = json && json.error && json.error.message ? json.error.message : ('HTTP ' + res.status);
    throw new Error(msg);
  }
  return json;
}

async function main() {
  const args = parseArgs(process.argv);
  const token = process.env.GOOGLE_ACCESS_TOKEN || '';
  if (!args.out || !args.ssid || !token) {
    console.error('SSID or --ssid, --out, and GOOGLE_ACCESS_TOKEN are required');
    process.exit(1);
  }
  const meta = await googleGet(
    token,
    sheetsBase() + '/v4/spreadsheets/' + encodeURIComponent(args.ssid) +
      '?fields=properties.title,sheets.properties.title'
  );
  const present = {};
  (meta.sheets || []).forEach((s) => {
    if (s.properties && s.properties.title) present[s.properties.title] = true;
  });
  const tabs = {};
  for (const name of TABS) {
    if (!present[name]) {
      tabs[name] = { headers: [], rows: [] };
      console.log('missing tab\t' + name + '\t0');
      continue;
    }
    const range = encodeURIComponent("'" + name.replace(/'/g, "''") + "'");
    const data = await googleGet(
      token,
      sheetsBase() + '/v4/spreadsheets/' + encodeURIComponent(args.ssid) +
        '/values/' + range + '?valueRenderOption=FORMATTED_VALUE&majorDimension=ROWS'
    );
    const values = data.values || [];
    const headers = values.length ? values[0].map((c) => String(c == null ? '' : c)) : [];
    const rows = values.slice(1).map((r) => r.map((c) => String(c == null ? '' : c)));
    tabs[name] = { headers, rows };
    const nonempty = rows.filter((r) => r.some((c) => String(c || '').trim() !== '')).length;
    console.log(name + '\t' + nonempty);
  }
  const dump = {
    exportedAt: new Date().toISOString(),
    spreadsheetTitle: meta.properties && meta.properties.title || '',
    tabs
  };
  fs.writeFileSync(args.out, JSON.stringify(dump));
  console.log('wrote export');
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
