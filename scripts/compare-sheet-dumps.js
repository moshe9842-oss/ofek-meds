#!/usr/bin/env node
'use strict';

/**
 * Compare two sheet exports. Prints tab names and counts only.
 * Exit 3 if any tab changed.
 */

const fs = require('fs');
const crypto = require('crypto');

function nonempty(tab) {
  const rows = (tab && tab.rows) || [];
  return rows.filter((r) => Array.isArray(r) && r.some((c) => String(c == null ? '' : c).trim() !== ''));
}

function tabHash(tab) {
  return crypto.createHash('sha256').update(JSON.stringify({
    headers: (tab && tab.headers) || [],
    rows: nonempty(tab)
  })).digest('hex');
}

function main() {
  const aPath = process.argv[2];
  const bPath = process.argv[3];
  if (!aPath || !bPath) {
    console.error('Usage: node scripts/compare-sheet-dumps.js before.json after.json');
    process.exit(1);
  }
  const a = JSON.parse(fs.readFileSync(aPath, 'utf8'));
  const b = JSON.parse(fs.readFileSync(bPath, 'utf8'));
  const names = Array.from(new Set([
    ...Object.keys(a.tabs || a),
    ...Object.keys(b.tabs || b)
  ])).sort();
  let changed = 0;
  console.log('tab\tbefore\tafter\tsame');
  names.forEach((name) => {
    const ta = (a.tabs || a)[name] || { rows: [] };
    const tb = (b.tabs || b)[name] || { rows: [] };
    const same = tabHash(ta) === tabHash(tb);
    if (!same) changed++;
    console.log([name, nonempty(ta).length, nonempty(tb).length, same ? 'yes' : 'NO'].join('\t'));
  });
  if (changed) {
    console.error('Sheet changed during the copy window: ' + changed + ' tab(s).');
    process.exit(3);
  }
  console.log('delta check: no sheet changes');
}

main();
