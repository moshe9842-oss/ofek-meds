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

  it('sends the Sheets quota project header and prints tab counts only', async () => {
    const http = require('http');
    const seen = [];
    const server = http.createServer((req, res) => {
      seen.push({
        url: req.url,
        quota: req.headers['x-goog-user-project'],
        auth: req.headers.authorization
      });
      res.setHeader('Content-Type', 'application/json');
      if (req.url.indexOf('/values/') >= 0) {
        res.end(JSON.stringify({ values: [['id'], ['lotem']] }));
        return;
      }
      res.end(JSON.stringify({
        properties: { title: 'sample' },
        sheets: [{ properties: { title: 'בתים' } }]
      }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofek-export-'));
    const out = path.join(dir, 'dump.json');
    const port = server.address().port;
    const r = await new Promise((resolve) => {
      const child = require('child_process').spawn(process.execPath, [
        path.join(__dirname, '..', '..', 'scripts', 'export-sheet-json.js'),
        '--ssid', 'sample-sheet',
        '--out', out
      ], {
        env: Object.assign({}, process.env, {
          GOOGLE_ACCESS_TOKEN: 'test-token',
          GOOGLE_CLOUD_PROJECT: 'ofek-meds',
          SHEETS_API_BASE: 'http://127.0.0.1:' + port
        })
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => { stdout += c; });
      child.stderr.on('data', (c) => { stderr += c; });
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    await new Promise((resolve) => server.close(resolve));
    assert.equal(r.status, 0, r.stderr);
    assert.ok(seen.length >= 2);
    seen.forEach((req) => {
      assert.equal(req.quota, 'ofek-meds');
      assert.equal(req.auth, 'Bearer test-token');
    });
    assert.match(r.stdout, /בתים\t1/);
    assert.doesNotMatch(r.stdout, /lotem/);
  });

  it('keeps the cutover script quota, client id, freeze publish, and v17 rollback', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'cutover-prod-cloudshell.sh'), 'utf8');
    assert.match(src, /gcloud services enable sheets\.googleapis\.com/);
    assert.match(src, /gcloud auth application-default set-quota-project/);
    assert.match(src, /GOOGLE_CLIENT_ID="\$\{GOOGLE_CLIENT_ID:-640067389362-n2bha3o9d53ia9aaukhohmtara0ioe5h\.apps\.googleusercontent\.com\}"/);
    assert.match(src, /export-check\) phase_export_check/);
    assert.match(src, /publish_live "\$WORKDIR\/live-freeze" "maintenance freeze"/);
    assert.match(src, /live-deployed-v17/);
    assert.match(src, /rollback to sheet backend v17/);
    assert.doesNotMatch(src, /GOOGLE_CLIENT_ID=640067389362-n2bha3o9d53ia9aaukhohmtara0ioe5h\n/);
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
