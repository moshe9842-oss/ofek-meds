'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const TOP = 59;
const BOTTOM = 34;
const WIDTH = 393;
const HEIGHT = 852;

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/local/bin/google-chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file)) || '';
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
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function overlaps(a, b) {
  return !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
}

describe('iPhone standalone safe-area header', () => {
  let server;
  let browser;
  let base;

  before(async () => {
    const playwright = require('playwright-core');
    server = await startServer();
    base = 'http://127.0.0.1:' + server.address().port;
    const executablePath = chromePath();
    browser = await playwright.chromium.launch({
      executablePath: executablePath || undefined,
      args: ['--no-sandbox']
    });
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it('keeps the title, logo, and toolbar below the status bar before and after scrolling', async () => {
    const page = await browser.newPage({
      viewport: { width: WIDTH, height: HEIGHT },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true
    });
    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, 'standalone', { configurable: true, get: () => true });
      window.LOCAL_DATA = true;
      window.LOCAL_API = {
        apiBootstrap: function () {
          return {
            ok: true,
            email: 'owner@example.test',
            canEdit: true,
            loadedAt: '01/01/2027 12:00:00',
            houses: [{
              id: 'lotem', framework: 'אופק בכפר', name: 'בית לוטם', logo: 'lotem', date: '01/01/27', order: 1,
              residents: [{
                id: 'lotem-1', houseId: 'lotem', order: 1, name: 'ילד בדיקה א', idNumber: '000000018',
                birthDate: '01/01/2014', date: '01/01/27', version: 1, removed: false,
                healthFund: 'כללית', receivedDate: '',
                medications: [{ id: 'm1', order: 1, partOfDay: 'בוקר', time: '08:00', drug: 'תרופה אלפא', dose: '1 כדור', removed: false }],
                sos: [], notes: [], stock: [], prescriptions: []
              }]
            }]
          };
        },
        apiRefresh: function () { return window.LOCAL_API.apiBootstrap(); }
      };
    });

    const client = await page.context().newCDPSession(page);
    try {
      await client.send('Emulation.setSafeAreaInsetsOverride', {
        insets: { top: TOP, left: 0, bottom: BOTTOM, right: 0 }
      });
    } catch (e) {
      // The query hook below still injects the same insets when CDP cannot.
    }

    await page.goto(base + '/?ofekSafeTop=' + TOP + '&ofekSafeBottom=' + BOTTOM, { waitUntil: 'networkidle' });
    await page.waitForSelector('.nav-banner-title');
    await page.waitForSelector('#app > .bar .btn');

    async function snapshot(label) {
      return page.evaluate(({ top, bottom, height, label }) => {
        function box(el) {
          const r = el.getBoundingClientRect();
          return {
            top: r.top, bottom: r.bottom, left: r.left, right: r.right,
            width: r.width, height: r.height
          };
        }
        const title = document.querySelector('.nav-banner-title');
        const logo = document.querySelector('.nav-logo');
        const buttons = Array.from(document.querySelectorAll('#app > .bar .btn')).filter((btn) => {
          const r = btn.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        return {
          label,
          standalone: window.navigator.standalone === true,
          safeTop: getComputedStyle(document.documentElement).getPropertyValue('--ofek-safe-top').trim(),
          safeBottom: getComputedStyle(document.documentElement).getPropertyValue('--ofek-safe-bottom').trim(),
          title: box(title),
          logo: box(logo),
          buttons: buttons.map((btn) => ({ text: btn.textContent.trim(), box: box(btn) })),
          insetTop: top,
          insetBottom: bottom,
          viewport: height
        };
      }, { top: TOP, bottom: BOTTOM, height: HEIGHT, label });
    }

    function assertClear(state) {
      assert.equal(state.standalone, true, state.label + ': standalone mode');
      assert.equal(state.safeTop, TOP + 'px', state.label + ': top inset');
      assert.equal(state.safeBottom, BOTTOM + 'px', state.label + ': bottom inset');
      assert.ok(state.title.top >= TOP, state.label + ': title top ' + state.title.top);
      assert.ok(state.logo.top >= TOP, state.label + ': logo top ' + state.logo.top);
      assert.ok(state.title.bottom <= HEIGHT - BOTTOM, state.label + ': title bottom');
      assert.ok(state.logo.bottom <= HEIGHT - BOTTOM, state.label + ': logo bottom');
      assert.ok(state.title.width > 0 && state.title.height > 0, state.label + ': title visible');
      assert.ok(state.logo.width > 0 && state.logo.height > 0, state.label + ': logo visible');
      assert.equal(overlaps(state.title, state.logo), false, state.label + ': title overlaps logo');
      assert.ok(state.buttons.length >= 2, state.label + ': toolbar buttons');
      state.buttons.forEach((btn) => {
        assert.ok(btn.box.top >= TOP, state.label + ': button ' + btn.text + ' top ' + btn.box.top);
        assert.ok(btn.box.bottom <= HEIGHT - BOTTOM, state.label + ': button ' + btn.text + ' bottom');
        assert.equal(overlaps(btn.box, state.title), false, state.label + ': button overlaps title');
        assert.equal(overlaps(btn.box, state.logo), false, state.label + ': button overlaps logo');
      });
    }

    assertClear(await snapshot('before scroll'));

    await page.evaluate(() => {
      document.body.style.minHeight = '1800px';
      window.scrollTo(0, 480);
    });
    await page.waitForTimeout(150);
    const scrolled = await snapshot('after scroll');
    assert.ok(await page.evaluate(() => window.scrollY) > 0, 'page scrolled');
    assertClear(scrolled);
    await page.close();
  });
});
