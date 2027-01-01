'use strict';

const crypto = require('crypto');

const VALID_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const SESSION_PREFIX = 'os1.';
const SESSION_DAYS = 30;

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s) {
  s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64');
}

function constantTimeEqual(a, b) {
  const aa = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (aa.length !== bb.length) {
    crypto.timingSafeEqual(aa, aa);
    return false;
  }
  return crypto.timingSafeEqual(aa, bb);
}

async function verifyGoogleIdToken(token, deps) {
  deps = deps || {};
  if (typeof token !== 'string' || !token.trim()) {
    return { ok: false, error: 'auth', reason: 'missing_token' };
  }
  const cleanToken = token.trim();
  const parts = cleanToken.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { ok: false, error: 'auth', reason: 'malformed_token' };
  }
  const expectedAud = String((deps.getClientId ? deps.getClientId() : process.env.GOOGLE_CLIENT_ID) || '').trim();
  if (!expectedAud) return { ok: false, error: 'config', reason: 'missing_client_id' };

  let resp;
  try {
    if (deps.fetchTokenInfo) {
      resp = await deps.fetchTokenInfo(cleanToken);
    } else {
      const url = 'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(cleanToken);
      const r = await fetch(url);
      resp = { code: r.status, body: await r.text() };
    }
  } catch (e) {
    return { ok: false, error: 'auth', reason: 'tokeninfo_fetch_failed' };
  }
  if (!resp || resp.code !== 200) return { ok: false, error: 'auth', reason: 'invalid_token' };

  let info;
  try {
    info = typeof resp.body === 'string' ? JSON.parse(resp.body) : resp.body;
  } catch (e) {
    return { ok: false, error: 'auth', reason: 'invalid_token_json' };
  }
  if (!info || typeof info !== 'object') return { ok: false, error: 'auth', reason: 'invalid_token_payload' };
  if (String(info.aud || '') !== expectedAud) return { ok: false, error: 'auth', reason: 'wrong_aud' };
  if (VALID_ISSUERS.indexOf(String(info.iss || '')) < 0) return { ok: false, error: 'auth', reason: 'wrong_iss' };
  const nowSec = deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);
  const exp = Number(info.exp);
  if (!isFinite(exp) || exp <= nowSec) return { ok: false, error: 'auth', reason: 'expired' };
  const verified = info.email_verified === true || String(info.email_verified).toLowerCase() === 'true';
  if (!verified) return { ok: false, error: 'auth', reason: 'email_not_verified' };
  const email = String(info.email || '').trim().toLowerCase();
  if (!email) return { ok: false, error: 'auth', reason: 'missing_email' };
  return { ok: true, email, sub: String(info.sub || ''), exp };
}

function getSessionSecret(deps) {
  const s = deps && deps.getSecret ? deps.getSecret() : process.env.SESSION_SECRET;
  if (!s) throw new Error('SESSION_SECRET is missing');
  return String(s);
}

function signSession(payloadB64, secret) {
  return b64url(crypto.createHmac('sha256', secret).update(SESSION_PREFIX + payloadB64).digest());
}

function issueSessionToken(email, deps) {
  const now = deps && deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);
  const sid = (deps && deps.uuid ? deps.uuid() : crypto.randomUUID());
  const payload = { email: String(email).toLowerCase(), iat: now, exp: now + SESSION_DAYS * 86400, sid };
  const pb = b64url(JSON.stringify(payload));
  return { token: SESSION_PREFIX + pb + '.' + signSession(pb, getSessionSecret(deps)), exp: payload.exp };
}

function isSessionToken(t) {
  return typeof t === 'string' && t.indexOf(SESSION_PREFIX) === 0;
}

function verifySessionToken(tok, deps) {
  deps = deps || {};
  if (!isSessionToken(tok)) return { ok: false, error: 'auth', reason: 'malformed_session' };
  const parts = tok.slice(SESSION_PREFIX.length).split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, error: 'auth', reason: 'malformed_session' };
  const expected = signSession(parts[0], getSessionSecret(deps));
  if (!constantTimeEqual(parts[1], expected)) return { ok: false, error: 'auth', reason: 'bad_signature' };
  let p;
  try { p = JSON.parse(b64urlDecode(parts[0]).toString('utf8')); } catch (e) {
    return { ok: false, error: 'auth', reason: 'malformed_session' };
  }
  if (!p || typeof p !== 'object' || !p.email || !isFinite(Number(p.exp)) || !isFinite(Number(p.iat))) {
    return { ok: false, error: 'auth', reason: 'malformed_session' };
  }
  const now = deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);
  if (Number(p.exp) <= now) return { ok: false, error: 'auth', reason: 'expired' };
  const revokedBefore = Number((deps.getRevokedBefore ? deps.getRevokedBefore() : process.env.SESSION_REVOKED_BEFORE) || 0);
  if (isFinite(revokedBefore) && revokedBefore > 0 && Number(p.iat) < revokedBefore) {
    return { ok: false, error: 'auth', reason: 'revoked' };
  }
  return { ok: true, email: String(p.email).trim().toLowerCase(), exp: Number(p.exp), iat: Number(p.iat) };
}

module.exports = {
  VALID_ISSUERS,
  SESSION_PREFIX,
  verifyGoogleIdToken,
  issueSessionToken,
  isSessionToken,
  verifySessionToken,
  constantTimeEqual
};
