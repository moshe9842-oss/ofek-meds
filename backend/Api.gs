/**
 * JSON API for the GitHub Pages PWA.
 *
 * Deployment:
 *   Execute as: Me (USER_DEPLOYING)
 *   Who has access: Anyone, even anonymous (ANYONE_ANONYMOUS)
 *   The PWA posts a Google ID token; Apps Script itself must accept the
 *   cross-origin request without a Google browser session.
 *
 * Staff identity is the Google ID token / saved session already used by the PWA.
 * Authorization is the permissions table: a user who is not listed sees nothing.
 * Spreadsheet sharing is no longer required.
 *
 * Script Properties:
 *   GOOGLE_CLIENT_ID, SESSION_SECRET, DATA_API_URL, DATA_API_SECRET
 *   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MS_REFRESH_TOKEN (SharePoint)
 *   OWNER_EMAIL (optional; defaults to the deploying owner check in msRequireOwner_)
 */

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? String(e.postData.contents) : '';
    if (!raw) return jsonResponse_({ ok: false, error: 'bad_request', message: 'בקשה ריקה' });
    var body;
    try { body = JSON.parse(raw); } catch (parseErr) {
      return jsonResponse_({ ok: false, error: 'bad_request', message: 'גוף בקשה לא תקין' });
    }
    return jsonResponse_(handleApiRequest_(body));
  } catch (err) {
    return jsonResponse_({ ok: false, error: 'server', message: String(err && err.message || err) });
  }
}

function authenticatePwa_(body) {
  var sessionTok = typeof body.session === 'string' ? body.session.trim() : '';
  var token = typeof body.token === 'string' ? body.token.trim() : '';
  if (!sessionTok && isSessionToken_(token)) { sessionTok = token; token = ''; }

  if (sessionTok) {
    var sv = verifySessionToken_(sessionTok);
    if (sv.ok) return { ok: true, email: sv.email, via: 'session' };
    if (!token) return sv;
  }
  var v = verifyGoogleIdToken_(token);
  if (!v.ok) return { ok: false, error: v.error, reason: v.reason };
  var out = { ok: true, email: v.email, via: 'google' };
  try {
    var s = issueSessionToken_(v.email);
    out.session = s.token;
    out.sessionExp = s.exp;
  } catch (e) {}
  return out;
}

function attachSession_(res, auth) {
  if (res && typeof res === 'object' && auth.session) {
    res.session = auth.session;
    res.sessionExp = auth.sessionExp;
  }
  return res;
}

function maintenanceOn_() {
  return String(PropertiesService.getScriptProperties().getProperty('MAINTENANCE') || '') === '1';
}

function maintenanceWrite_(action) {
  return {
    apiSave: 1, apiAddResident: 1, apiStockSave: 1, apiRxSave: 1,
    apiSignedUpload: 1, apiSignedRecord: 1, apiSignedPrepare: 1
  }[action] === 1;
}

function handleApiRequest_(body) {
  if (!body || typeof body !== 'object') return { ok: false, error: 'bad_request' };
  var action = String(body.action || '');
  if (maintenanceOn_() && maintenanceWrite_(action)) {
    return { ok: false, error: 'maintenance', message: 'המערכת בעדכון קצר. אפשר לצפות, והשמירה תחזור בעוד כמה דקות.' };
  }
  var auth = authenticatePwa_(body);
  if (!auth.ok) return auth;

  if (action === 'apiSignOut') return { ok: true };

  if (action === 'apiSignedUpload') {
    return attachSession_(apiSignedUploadProxy_(auth, body.payload), auth);
  }
  if (action === 'apiSignedView') {
    return attachSession_(apiSignedViewProxy_(auth, body.payload), auth);
  }

  var result = dataApiCall_(action, auth.email, body.payload);
  if (result && result.ok && Array.isArray(result.houses)) {
    result.signedStorageConfigured = msConfigured_({});
  }
  if (result && result.ok && action === 'apiSignedList') {
    result.signedStorageConfigured = msConfigured_({});
  }
  if (result && result.ok && action === 'apiSignedStatus') {
    result.signedStorageConfigured = msConfigured_({});
  }
  return attachSession_(result, auth);
}

function residentArray_(resident) {
  return [
    resident.id, resident.houseId || resident.house_id, resident.order || resident.sort_order,
    resident.name, resident.idNumber || resident.id_number, resident.birthDate || resident.birth_date,
    resident.date || resident.cardex_date, resident.version, resident.removed ? 'כן' : ''
  ];
}

function apiSignedUploadProxy_(auth, payload) {
  if (!payload || typeof payload !== 'object') return { ok: false, error: 'bad_request' };
  var prep = dataApiCall_('apiSignedPrepare', auth.email, payload);
  if (!prep || !prep.ok) return prep || { ok: false, error: 'denied' };
  if (prep.existing) return { ok: true, form: prep.existing };
  if (!msConfigured_({})) return { ok: false, error: 'not_configured', message: MS_NOT_CONFIGURED };

  var ctx = {
    resident: residentArray_(prep.resident),
    house: [prep.house.id, prep.house.framework, prep.house.name]
  };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'busy' };
  var file = null, recorded = false;
  try {
    var decoded;
    try { decoded = Utilities.base64Decode(payload.base64); } catch (e) {
      return { ok: false, error: 'invalid', message: 'תוכן הקובץ אינו תקין.' };
    }
    var name = 'ביקור פסיכיאטר חתום - ' + ctx.resident[3] + ' - ' + ctx.resident[4] + ' - ' + String(prep.visitDate).replace(/\//g, '-') + '.pdf';
    file = msUpload_(ctx, name, decoded, {});
    var rec = dataApiCall_('apiSignedRecord', auth.email, {
      residentId: payload.residentId,
      visitDate: payload.visitDate,
      requestId: payload.requestId,
      sharepointItemId: file.id,
      sharepointSiteId: file.siteId
    });
    if (!rec || !rec.ok) throw new Error('record failed');
    recorded = true;
    return rec;
  } catch (e) {
    if (file && !recorded) {
      try {
        msGraph_({}, msDrive_(file.siteId) + '/items/' + encodeURIComponent(file.id), { method: 'delete' });
      } catch (ignore) {}
    }
    return { ok: false, error: 'upload', message: recorded ?
      'הטופס נשמר, אך לא התקבל אישור מלא. אפשר לנסות שוב בלי ליצור כפילות.' :
      'העלאת הטופס נכשלה. נסו שוב.' };
  } finally {
    lock.releaseLock();
  }
}

function apiSignedViewProxy_(auth, payload) {
  var meta = dataApiCall_('apiSignedMeta', auth.email, payload);
  if (!meta || !meta.ok) return meta || { ok: false, error: 'notfound' };
  try {
    if (!msConfigured_({})) return { ok: false, error: 'not_configured', message: MS_NOT_CONFIGURED };
    var record = [
      meta.record.id, meta.record.residentId, meta.record.houseId, meta.record.houseName,
      meta.record.visitDate, meta.record.sharepointItemId, meta.record.uploadedBy,
      meta.record.uploadedAt, meta.record.requestId, meta.record.sharepointSiteId
    ];
    var bytes = msDownload_(record, {});
    if (bytes.length > SIGNED_MAX_BYTES) return { ok: false, error: 'too_large', message: 'הקובץ גדול מ-5MB.' };
    var base64 = Utilities.base64Encode(bytes);
    return {
      ok: true,
      form: meta.form,
      mimeType: 'application/pdf',
      fileName: meta.fileName,
      base64: base64
    };
  } catch (e) {
    return { ok: false, error: 'read', message: 'לא ניתן לפתוח את הטופס החתום.' };
  }
}
