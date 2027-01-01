'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const ARTIFACTS = '/opt/cursor/artifacts';

const PROFILES = [
  { id: 'iphone', engine: 'webkit', width: 393, height: 852, top: 59, bottom: 34, mobile: true, standalone: true },
  { id: 'android', engine: 'chromium', width: 412, height: 915, top: 32, bottom: 48, mobile: true, standalone: true },
  { id: 'desktop', engine: 'chromium', width: 1920, height: 1080, top: 0, bottom: 0, mobile: false, standalone: false }
];

const SCREENS = [
  'login', 'loading', 'home', 'house', 'resident', 'rx', 'stock',
  'log', 'psychSetup', 'print', 'signed', 'scan', 'addResident', 'denied', 'error'
];

function chromePath() {
  return [
    process.env.CHROME_PATH,
    '/usr/local/bin/google-chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium'
  ].filter(Boolean).find((file) => fs.existsSync(file)) || '';
}

function contentType(file) {
  if (file.endsWith('.html')) return 'text/html; charset=utf-8';
  if (file.endsWith('.css')) return 'text/css; charset=utf-8';
  if (file.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (file.endsWith('.png')) return 'image/png';
  if (file.endsWith('.svg')) return 'image/svg+xml';
  if (file.endsWith('.webmanifest')) return 'application/manifest+json';
  return 'application/octet-stream';
}

function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('missing');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentType(file) });
    res.end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function overlaps(a, b) {
  return !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
}

function sampleHouse() {
  return {
    ok: true,
    email: 'owner@example.test',
    canEdit: true,
    signedFormsEnabled: true,
    signedStorageConfigured: true,
    autoCardexDateEnabled: true,
    loadedAt: '01/01/2027 12:00:00',
    houses: [{
      id: 'lotem', framework: 'אופק בכפר', name: 'בית לוטם', logo: 'lotem', date: '01/01/27', order: 1,
      residents: [{
        id: 'lotem-1', houseId: 'lotem', order: 1, name: 'ילד בדיקה א', idNumber: '000000018',
        birthDate: '01/01/2014', date: '01/01/27', version: 1, removed: false,
        healthFund: 'כללית', receivedDate: '01/12/26',
        medications: [
          { id: 'm1', order: 1, partOfDay: 'בוקר', time: '08:00', drug: 'תרופה אלפא', dose: '1 כדור', removed: false },
          { id: 'm2', order: 2, partOfDay: 'ערב', time: '20:00', drug: 'תרופה בטא', dose: '5 מ"ל', removed: false }
        ],
        sos: [], notes: [{ id: 'n1', order: 1, kind: 'note', text: 'הערת בדיקה', removed: false }],
        stock: [{ medId: 'm1', quantity: '4', unit: 'כדורים', threshold: '5', updatedAt: '', updatedBy: '' }],
        prescriptions: []
      }]
    }]
  };
}

describe('visual safe-area profiles', { concurrency: 3 }, () => {
  let server;
  let base;
  const browsers = {};

  before(async () => {
    const playwright = require('playwright-core');
    server = await startServer();
    base = 'http://127.0.0.1:' + server.address().port;
    browsers.chromium = await playwright.chromium.launch({
      executablePath: chromePath() || undefined,
      args: ['--no-sandbox']
    });
    browsers.webkit = await playwright.webkit.launch();
    fs.mkdirSync(ARTIFACTS, { recursive: true });
  });

  after(async () => {
    await Promise.all(Object.values(browsers).map((browser) => browser.close()));
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  for (const profile of PROFILES) {
    it(profile.id + ' keeps every screen header below a solid status bar', async () => {
      const browser = browsers[profile.engine];
      const page = await browser.newPage({
        viewport: { width: profile.width, height: profile.height },
        deviceScaleFactor: profile.mobile ? 2 : 1,
        isMobile: profile.mobile,
        hasTouch: profile.mobile,
        serviceWorkers: 'block'
      });
      await page.addInitScript((standalone) => {
        if (standalone) {
          Object.defineProperty(window.navigator, 'standalone', { configurable: true, get: () => true });
        }
      }, profile.standalone);

      const query = '?ofekSafeTop=' + profile.top + '&ofekSafeBottom=' + profile.bottom;

      async function openApp(mode) {
        await page.addInitScript((boot) => {
          window.LOCAL_DATA = true;
          window.LOCAL_API = {
            apiBootstrap: function () {
              if (boot === 'denied') return { ok: false, error: 'denied', email: 'nobody@example.test' };
              if (boot === 'error') throw new Error('load failed');
              return boot;
            },
            apiRefresh: function () { return window.LOCAL_API.apiBootstrap(); },
            apiLog: function () {
              return { ok: true, rows: [['01/01/2027 08:00:00', 'owner@example.test', 'בית לוטם', 'ילד בדיקה א', 'הערה', 'טקסט', '', 'הערת בדיקה', 'הוספה']] };
            },
            apiSignedList: function () { return { ok: true, forms: [], signedStorageConfigured: true }; }
          };
        }, mode === 'denied' ? 'denied' : mode === 'error' ? 'error' : sampleHouse());
        await page.goto(base + '/' + query, { waitUntil: 'domcontentloaded' });
      }

      async function inspect(screen, phase) {
        return page.evaluate(({ screen, phase, top, bottom, width, height }) => {
          function box(el) {
            const r = el.getBoundingClientRect();
            const pad = parseFloat(getComputedStyle(el).paddingTop) || 0;
            return { top: r.top + pad, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
          }
          const before = getComputedStyle(document.body, '::before');
          const header = document.querySelector('.nav-banner, .ui-loading-head, .scan-overlay, .signed-panel, .pdf-dialog-panel, .add-resident-panel, .msg');
          const title = document.querySelector('.nav-banner-title, .scan-head h2, .signed-head h2, .pdf-message, .add-resident-panel h2, .msg');
          const logo = document.querySelector('.nav-logo');
          const buttons = Array.from(document.querySelectorAll('#app > .bar .btn, .scan-head button, .signed-head button, .pdf-actions .btn, .add-resident-actions .btn, .auth-alt-btn')).filter((btn) => {
            const r = btn.getBoundingClientRect();
            const style = getComputedStyle(btn);
            return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
          });
          const toast = document.querySelector('.toast:not([hidden])');
          return {
            screen, phase,
            safeTop: getComputedStyle(document.documentElement).getPropertyValue('--ofek-safe-top').trim(),
            statusBg: before.backgroundColor,
            statusImage: before.backgroundImage,
            headerBg: header ? getComputedStyle(header).backgroundColor : '',
            headerImage: header ? getComputedStyle(header).backgroundImage : '',
            title: title ? box(title) : null,
            logo: logo ? box(logo) : null,
            buttons: buttons.map((btn) => ({ text: (btn.textContent || '').trim(), box: box(btn) })),
            toast: toast ? box(toast) : null,
            top, bottom, width, height,
            scrollWidth: document.documentElement.scrollWidth
          };
        }, { screen, phase, top: profile.top, bottom: profile.bottom, width: profile.width, height: profile.height });
      }

      function assertScreen(state) {
        const label = profile.id + ' ' + state.screen + ' ' + state.phase;
        if (profile.top > 0) {
          assert.equal(state.safeTop, profile.top + 'px', label + ': top inset');
          assert.match(state.statusBg, /rgb\(74,\s*90,\s*60\)/, label + ': status bar is solid olive, got ' + state.statusBg);
          assert.equal(state.statusImage, 'none', label + ': status bar has no gradient');
        }
        assert.ok(state.title, label + ': title missing');
        assert.ok(state.title.top >= profile.top + (profile.top ? 8 : 0), label + ': title top ' + state.title.top);
        assert.ok(state.title.width > 0 && state.title.height > 0, label + ': title visible');
        if (state.logo) {
          assert.ok(state.logo.top >= profile.top + (profile.top ? 8 : 0), label + ': logo top ' + state.logo.top);
          assert.equal(overlaps(state.title, state.logo), false, label + ': title overlaps logo');
        }
        if (state.headerBg) {
          assert.equal(state.headerImage === 'none' || state.screen === 'signed' || state.screen === 'addResident' || state.screen === 'print' || state.screen === 'error' || state.screen === 'denied', true);
        }
        state.buttons.forEach((btn) => {
          if (btn.box.bottom < 0 || btn.box.top > profile.height) return;
          assert.ok(btn.box.top >= profile.top, label + ': button ' + btn.text + ' top ' + btn.box.top);
          assert.ok(btn.box.bottom <= profile.height - profile.bottom + 1, label + ': button ' + btn.text + ' bottom ' + btn.box.bottom);
        });
        if (state.toast) {
          assert.ok(state.toast.bottom <= profile.height - profile.bottom, label + ': toast under bottom inset');
        }
        assert.ok(state.scrollWidth <= profile.width + 1, label + ': horizontal overflow ' + state.scrollWidth);
        if (profile.id === 'desktop' && state.logo) {
          assert.ok(state.logo.width < 220, label + ': logo stretched');
          assert.ok(state.title.height >= 16 && state.title.height <= 48, label + ': title size ' + state.title.height);
          assert.ok(state.title.width < 900, label + ': title stretched');
        }
      }

      async function check(screen) {
        await page.waitForTimeout(80);
        const before = await inspect(screen, 'before');
        assertScreen(before);
        await page.screenshot({ path: path.join(ARTIFACTS, 'visual-' + profile.id + '-' + screen + '.png') });
        await page.evaluate(() => {
          document.body.style.minHeight = '1800px';
          window.scrollTo(0, 420);
        });
        await page.waitForTimeout(80);
        const after = await inspect(screen, 'after');
        assertScreen(after);
        await page.evaluate(() => window.scrollTo(0, 0));
      }

      await page.goto(base + '/' + query, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.nav-banner-title, .auth-screen');
      await check('login');

      await openApp('ok');
      await page.waitForSelector('.house-card, .nav-banner-title');
      await check('home');

      await page.click('.house-card');
      await page.waitForSelector('.ritem');
      await check('house');

      await page.click('[data-act="addResident"]');
      await page.waitForSelector('.add-resident-panel');
      await check('addResident');
      await page.click('#new-res-cancel');
      await page.waitForSelector('#add-resident-dialog', { state: 'detached' });

      await page.click('.ritem');
      await page.waitForSelector('.sheet-banner .nav-banner-title', { state: 'visible' });
      const rowColors = await page.$$eval('table.meds td', (cells) => cells.map((cell) => getComputedStyle(cell).backgroundColor));
      assert.ok(rowColors.length >= 2, profile.id + ': meds rows missing');
      rowColors.forEach((color) => {
        assert.doesNotMatch(color, /rgb\(232,\s*244,\s*241\)|rgb\(230,\s*238,\s*246\)/, profile.id + ': old meds stripe ' + color);
      });
      await check('resident');

      await page.click('[data-act="showRx"]');
      await page.waitForSelector('.rx-screen');
      await check('rx');

      await page.click('[data-act="showStock"]');
      await page.waitForSelector('.stock-screen');
      await check('stock');

      await page.click('[data-act="showCardex"]');
      await page.waitForSelector('.sheet-banner');
      const scan = await page.$('button');
      await page.evaluate(() => {
        if (document.querySelector('.scan-overlay')) return;
        const overlay = document.createElement('div');
        overlay.className = 'scan-overlay';
        overlay.innerHTML = '<div class="scan-head"><h2>סריקת טופס חתום</h2><button type="button">סגירה</button></div>';
        document.body.appendChild(overlay);
      });
      await check('scan');
      await page.evaluate(() => { const el = document.querySelector('.scan-overlay'); if (el) el.remove(); });

      await page.evaluate(() => {
        if (document.getElementById('signed-dialog')) return;
        const overlay = document.createElement('div');
        overlay.className = 'signed-overlay';
        overlay.id = 'signed-dialog';
        overlay.innerHTML = '<div class="signed-panel"><div class="signed-head"><h2>טופס חתום</h2><button type="button">סגירה</button></div></div>';
        document.body.appendChild(overlay);
      });
      await check('signed');
      await page.evaluate(() => { const el = document.getElementById('signed-dialog'); if (el) el.remove(); });

      await page.click('[data-act="printResident"]');
      await page.waitForTimeout(200);
      if (!(await page.$('.pdf-dialog'))) {
        await page.evaluate(() => {
          const dialog = document.createElement('div');
          dialog.className = 'pdf-dialog';
          dialog.id = 'pdf-dialog';
          dialog.innerHTML = '<div class="pdf-dialog-panel"><div class="pdf-message">מכין קובץ PDF…</div></div>';
          document.body.appendChild(dialog);
        });
      }
      await check('print');
      await page.evaluate(() => { const el = document.getElementById('pdf-dialog'); if (el) el.remove(); });

      await page.click('[data-act="house"]');
      await page.click('[data-act="psychSetup"]');
      await page.waitForSelector('.psych-setup');
      await check('psychSetup');

      await page.click('[data-act="house"]');
      await page.click('[data-act="log"]');
      await page.waitForSelector('.logtable');
      await check('log');

      await openApp('denied');
      await page.waitForSelector('.msg, .auth-screen');
      await check('denied');

      await openApp('error');
      await page.waitForSelector('.msg, .auth-err, .auth-screen');
      await check('error');

      await page.addInitScript(() => {
        window.LOCAL_DATA = true;
        window.LOCAL_API = { apiBootstrap: function () { return new Promise(function () {}); } };
      });
      await page.goto(base + '/' + query, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.ui-loading-head');
      await check('loading');

      await page.close();
    });
  }
});
