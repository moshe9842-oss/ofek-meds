'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const LIVE_API = 'https://script.google.com/macros/s/AKfycbzt-Lf5JOiJAjQOPNd4QrVWznZfxdFyZLQkS0nMqBVbYu-1qEG41VlQHrgb8IMgEhkRRw/exec';
const TEST_API = 'https://script.google.com/macros/s/AKfycbzL-1a7YlwsCsoow8X9Q3EPYHas4yVnbIUYWMGV9TuZrBo5v0D2lW1Kez-QpvN6DpAl4w/exec';

function loadConfig(search) {
  const code = fs.readFileSync(path.join(__dirname, '..', '..', 'config.js'), 'utf8');
  const context = {
    window: {},
    location: { search: search || '' },
    URLSearchParams,
    document: {
      body: null,
      addEventListener: function () {},
      getElementById: function () { return null; },
      createElement: function () { return { style: {}, setAttribute: function () {} }; }
    }
  };
  context.window.location = context.location;
  vm.runInNewContext(code, context);
  return context.window;
}

describe('frontend API override', () => {
  it('keeps the live apiUrl when no query parameter is present', () => {
    const w = loadConfig('');
    assert.equal(w.OFEK_CONFIG.apiUrl, LIVE_API);
    assert.equal(w.OFEK_CONFIG.testBackend, undefined);
  });

  it('accepts only the allowlisted TEST /exec URL', () => {
    const w = loadConfig('?api=' + encodeURIComponent(TEST_API));
    assert.equal(w.OFEK_CONFIG.apiUrl, TEST_API);
    assert.equal(w.OFEK_CONFIG.testBackend, true);
  });

  it('rejects an api override that is not on the allowlist', () => {
    const evil = 'https://evil.example/exec';
    const w = loadConfig('?api=' + encodeURIComponent(evil));
    assert.equal(w.OFEK_CONFIG.apiUrl, LIVE_API);
    assert.equal(w.OFEK_CONFIG.testApiRejected, evil);
  });
});
