'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const auth = require('../../app/src/auth');

describe('auth tokens', () => {
  const deps = {
    getClientId: () => 'client-123',
    nowSec: () => 1_800_000_000,
    fetchTokenInfo: async () => ({
      code: 200,
      body: {
        aud: 'client-123',
        iss: 'https://accounts.google.com',
        exp: 1_800_000_100,
        email_verified: true,
        email: 'Editor.Lotem@example.test'
      }
    })
  };

  it('accepts a valid Google ID token payload', async () => {
    const r = await auth.verifyGoogleIdToken('aaa.bbb.ccc', deps);
    assert.equal(r.ok, true);
    assert.equal(r.email, 'editor.lotem@example.test');
  });

  it('rejects a wrong audience', async () => {
    const bad = Object.assign({}, deps, {
      fetchTokenInfo: async () => ({
        code: 200,
        body: { aud: 'other', iss: 'accounts.google.com', exp: 1_800_000_100, email_verified: true, email: 'a@b.c' }
      })
    });
    const r = await auth.verifyGoogleIdToken('aaa.bbb.ccc', bad);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'wrong_aud');
  });

  it('issues and verifies a session token', () => {
    const sessionDeps = { getSecret: () => 'test-session-secret', nowSec: () => 1_800_000_000, uuid: () => 'sid-1' };
    const issued = auth.issueSessionToken('editor.lotem@example.test', sessionDeps);
    const v = auth.verifySessionToken(issued.token, sessionDeps);
    assert.equal(v.ok, true);
    assert.equal(v.email, 'editor.lotem@example.test');
  });
});
