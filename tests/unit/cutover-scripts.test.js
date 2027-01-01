'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROWS } = require('../../scripts/apply-prod-permissions');

describe('production cutover helpers', () => {
  it('uses the owner-approved permission rows', () => {
    const byEmail = {};
    ROWS.forEach((r) => { byEmail[r.email] = r; });
    assert.equal(byEmail['moshe@ofek.care'].houses, 'הכל');
    assert.equal(byEmail['limord@ofek.care'].role, 'עריכה');
    assert.equal(byEmail['limord@ofek.care'].houses, 'lotem, gefen, elisha');
    assert.equal(byEmail['arianas@ofek.care'].role, 'עריכה');
    assert.equal(byEmail['arianas@ofek.care'].houses, 'lotem, gefen, elisha');
    assert.equal(byEmail['elint@ofek.care'].houses, 'elisha');
  });

  it('refuses production permission writes without --allow-prod', () => {
    const r = spawnSync(process.execPath, [
      path.join(__dirname, '..', '..', 'scripts', 'apply-prod-permissions.js')
    ], {
      encoding: 'utf8',
      env: Object.assign({}, process.env, {
        DATABASE_URL: 'postgres://ofek_test:ofek_test_local@127.0.0.1:5432/ofek_prod'
      })
    });
    assert.equal(r.status, 2);
  });

  it('detects a changed sheet dump without printing cell values', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofek-dump-'));
    const a = path.join(dir, 'a.json');
    const b = path.join(dir, 'b.json');
    const dump = { tabs: { 'בתים': { headers: ['id'], rows: [['lotem']] } } };
    fs.writeFileSync(a, JSON.stringify(dump));
    fs.writeFileSync(b, JSON.stringify({ tabs: { 'בתים': { headers: ['id'], rows: [['gefen']] } } }));
    const same = spawnSync(process.execPath, [
      path.join(__dirname, '..', '..', 'scripts', 'compare-sheet-dumps.js'), a, a
    ], { encoding: 'utf8' });
    assert.equal(same.status, 0);
    const changed = spawnSync(process.execPath, [
      path.join(__dirname, '..', '..', 'scripts', 'compare-sheet-dumps.js'), a, b
    ], { encoding: 'utf8' });
    assert.equal(changed.status, 3);
    assert.doesNotMatch(changed.stdout + changed.stderr, /lotem|gefen/);
  });

  it('injects a write freeze into a cloned Apps Script handler', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofek-gas-'));
    fs.writeFileSync(path.join(dir, 'Api.gs'), 'function handleApiRequest_(body, deps) {\n  return { ok: true };\n}\n');
    const r = spawnSync(process.execPath, [
      path.join(__dirname, '..', '..', 'scripts', 'inject-maintenance-gate.js'), dir
    ], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    const src = fs.readFileSync(path.join(dir, 'Api.gs'), 'utf8');
    assert.match(src, /ofekMaintenanceBlock_/);
    assert.equal(fs.existsSync(path.join(dir, 'Maintenance.gs')), true);
  });
});
