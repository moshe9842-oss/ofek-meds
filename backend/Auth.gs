/**
 * Google ID token verification and 30-day session tokens.
 * Identity comes from the token the PWA already sends. Session.getActiveUser()
 * is not used: the web app runs as the deploying owner, so that value would
 * not be the staff member.
 */
var VALID_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Verifies a Google ID token via Google's tokeninfo endpoint and checks:
 * signature (by Google), aud, iss, exp, email_verified, and email.
 * Accepts optional deps for unit testing.
 */
function verifyGoogleIdToken_(token, deps) {
  deps = deps || {};
  if (typeof token !== 'string' || !token.trim()) {
    return { ok: false, error: 'auth', reason: 'missing_token' };
  }
  var cleanToken = token.trim();
  var parts = cleanToken.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { ok: false, error: 'auth', reason: 'malformed_token' };
  }

  var expectedAud = deps.getClientId
    ? deps.getClientId()
    : PropertiesService.getScriptProperties().getProperty('GOOGLE_CLIENT_ID');
  expectedAud = expectedAud ? String(expectedAud).trim() : '';
  if (!expectedAud) {
    return { ok: false, error: 'config', reason: 'missing_client_id' };
  }

  var resp;
  try {
    if (deps.fetchTokenInfo) {
      resp = deps.fetchTokenInfo(cleanToken);
    } else {
      var url = 'https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(cleanToken);
      var r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      resp = { code: r.getResponseCode(), body: r.getContentText() };
    }
  } catch (e) {
    return { ok: false, error: 'auth', reason: 'tokeninfo_fetch_failed' };
  }

  if (!resp || resp.code !== 200) {
    return { ok: false, error: 'auth', reason: 'invalid_token' };
  }

  var info;
  try {
    info = typeof resp.body === 'string' ? JSON.parse(resp.body) : resp.body;
  } catch (e) {
    return { ok: false, error: 'auth', reason: 'invalid_token_json' };
  }
  if (!info || typeof info !== 'object') {
    return { ok: false, error: 'auth', reason: 'invalid_token_payload' };
  }

  if (String(info.aud || '') !== expectedAud) {
    return { ok: false, error: 'auth', reason: 'wrong_aud' };
  }
  if (VALID_ISSUERS.indexOf(String(info.iss || '')) < 0) {
    return { ok: false, error: 'auth', reason: 'wrong_iss' };
  }

  var nowSec = deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);
  var exp = Number(info.exp);
  if (!isFinite(exp) || exp <= nowSec) {
    return { ok: false, error: 'auth', reason: 'expired' };
  }

  var verified = info.email_verified === true || String(info.email_verified).toLowerCase() === 'true';
  if (!verified) {
    return { ok: false, error: 'auth', reason: 'email_not_verified' };
  }

  var email = String(info.email || '').trim().toLowerCase();
  if (!email) {
    return { ok: false, error: 'auth', reason: 'missing_email' };
  }

  return { ok: true, email: email, sub: String(info.sub || ''), exp: exp };
}


var SESSION_PREFIX = 'os1.';
var SESSION_DAYS = 30;
function b64url_(bytesOrString) {
  var s = (typeof bytesOrString === 'string')
    ? Utilities.base64EncodeWebSafe(bytesOrString, Utilities.Charset.UTF_8)
    : Utilities.base64EncodeWebSafe(bytesOrString);
  return String(s).replace(/=+$/, '');
}

function b64urlDecodeText_(s) {
  s = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  var bytes = Utilities.base64Decode(s);
  return Utilities.newBlob(bytes).getDataAsString('UTF-8');
}

function props_(deps) {
  if (deps && deps.props) return deps.props;
  var p = PropertiesService.getScriptProperties();
  return {
    get: function (k) { return p.getProperty(k); },
    set: function (k, v) { p.setProperty(k, v); }
  };
}

/** Returns the HMAC secret, creating it on first use under a script lock. */
function getSessionSecret_(deps) {
  var p = props_(deps);
  var s = p.get('SESSION_SECRET');
  if (s) return String(s);
  var lock = deps && deps.lock ? deps.lock : LockService.getScriptLock();
  var locked = false;
  try { locked = lock.tryLock(10000); } catch (e) { locked = false; }
  try {
    s = p.get('SESSION_SECRET');
    if (s) return String(s);
    if (!locked) throw new Error('session secret lock');
    var seed = Utilities.getUuid() + '|' + Utilities.getUuid() + '|' + Date.now() + '|' + Math.random();
    var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
    s = b64url_(digest) + b64url_(Utilities.getUuid());
    p.set('SESSION_SECRET', s);
    return s;
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (e) {} }
  }
}

function signSession_(payloadB64, secret) {
  return b64url_(Utilities.computeHmacSha256Signature(SESSION_PREFIX + payloadB64, secret, Utilities.Charset.UTF_8));
}

/** Constant-time string comparison (no early exit on mismatch). */
function constantTimeEqual_(a, b) {
  a = String(a); b = String(b);
  var diff = a.length ^ b.length;
  var n = Math.max(a.length, b.length);
  for (var i = 0; i < n; i++) {
    var ca = i < a.length ? a.charCodeAt(i) : 0;
    var cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

function issueSessionToken_(email, deps) {
  var now = deps && deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);
  var sid = (deps && deps.uuid ? deps.uuid() : Utilities.getUuid());
  var payload = { email: String(email).toLowerCase(), iat: now, exp: now + SESSION_DAYS * 86400, sid: sid };
  var pb = b64url_(JSON.stringify(payload));
  return { token: SESSION_PREFIX + pb + '.' + signSession_(pb, getSessionSecret_(deps)), exp: payload.exp };
}

function isSessionToken_(t) {
  return typeof t === 'string' && t.indexOf(SESSION_PREFIX) === 0;
}

/** Verifies format, signature, exp and revocation. Does NOT check sheet access. */
function verifySessionToken_(tok, deps) {
  deps = deps || {};
  if (!isSessionToken_(tok)) return { ok: false, error: 'auth', reason: 'malformed_session' };
  var parts = tok.slice(SESSION_PREFIX.length).split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, error: 'auth', reason: 'malformed_session' };
  var expected = signSession_(parts[0], getSessionSecret_(deps));
  if (!constantTimeEqual_(parts[1], expected)) return { ok: false, error: 'auth', reason: 'bad_signature' };
  var p;
  try { p = JSON.parse(b64urlDecodeText_(parts[0])); } catch (e) { return { ok: false, error: 'auth', reason: 'malformed_session' }; }
  if (!p || typeof p !== 'object' || !p.email || !isFinite(Number(p.exp)) || !isFinite(Number(p.iat))) {
    return { ok: false, error: 'auth', reason: 'malformed_session' };
  }
  var now = deps.nowSec ? deps.nowSec() : Math.floor(Date.now() / 1000);
  if (Number(p.exp) <= now) return { ok: false, error: 'auth', reason: 'expired' };
  var revokedBefore = Number(props_(deps).get('SESSION_REVOKED_BEFORE') || 0);
  if (isFinite(revokedBefore) && revokedBefore > 0 && Number(p.iat) < revokedBefore) {
    return { ok: false, error: 'auth', reason: 'revoked' };
  }
  return { ok: true, email: String(p.email).trim().toLowerCase(), exp: Number(p.exp), iat: Number(p.iat) };
}

/**
 * OWNER-ONLY maintenance: run from the Apps Script editor to sign out every saved
 * sign-in on every device. Everyone must then sign in again with Google.
 * (Sets SESSION_REVOKED_BEFORE to the current time.)
 */
function revokeAllSessions() {
  var now = Math.floor(Date.now() / 1000);
  PropertiesService.getScriptProperties().setProperty('SESSION_REVOKED_BEFORE', String(now));
  return 'All saved sign-ins issued before ' + now + ' are revoked.';
}
