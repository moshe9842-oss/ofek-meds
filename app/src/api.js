'use strict';

const authLib = require('./auth');
const calc = require('./calculations');
const perms = require('./permissions');

const SIGNED_MAX_BYTES = 5 * 1024 * 1024;

function attachSession(res, auth) {
  if (res && typeof res === 'object' && res.ok && Array.isArray(res.houses)) {
    res.signedFormsEnabled = true;
    res.autoCardexDateEnabled = true;
    res.signedStorageConfigured = !!auth.signedStorageConfigured;
  }
  if (res && typeof res === 'object' && auth.session) {
    res.session = auth.session;
    res.sessionExp = auth.sessionExp;
  }
  return res;
}

function filterResponse(res, auth) {
  if (!res || typeof res !== 'object' || !auth.allowedHouses) return res;
  if (Array.isArray(res.houses)) res.houses = perms.filterHouses(res.houses, auth);
  if (Array.isArray(res.duplicates)) {
    res.duplicates = res.duplicates.filter((d) => {
      return true;
    });
  }
  return res;
}

function signedDecode(base64) {
  if (typeof base64 !== 'string' || !base64) return { ok: false, error: 'invalid', message: 'לא התקבל קובץ PDF.' };
  if (base64.length > Math.ceil(SIGNED_MAX_BYTES / 3) * 4) {
    return { ok: false, error: 'too_large', message: 'הקובץ גדול מ-5MB.' };
  }
  if (base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    return { ok: false, error: 'invalid', message: 'תוכן הקובץ אינו תקין.' };
  }
  let bytes;
  try { bytes = Buffer.from(base64, 'base64'); } catch (e) {
    return { ok: false, error: 'invalid', message: 'תוכן הקובץ אינו תקין.' };
  }
  if (!bytes || bytes.length > SIGNED_MAX_BYTES) return { ok: false, error: 'too_large', message: 'הקובץ גדול מ-5MB.' };
  const magic = Buffer.from('%PDF-');
  if (bytes.length < magic.length || !bytes.subarray(0, magic.length).equals(magic)) {
    return { ok: false, error: 'invalid', message: 'ניתן להעלות קובץ PDF בלבד.' };
  }
  return { ok: true, bytes };
}

async function authenticateRequest(body, store, deps) {
  deps = deps || {};
  const sessionTok = typeof body.session === 'string' ? body.session.trim() : '';
  let token = typeof body.token === 'string' ? body.token.trim() : '';
  let session = sessionTok;
  if (!session && authLib.isSessionToken(token)) { session = token; token = ''; }

  async function finish(email, via) {
    const a = await store.authorize(email);
    if (!a.ok) return { ok: false, error: 'denied', reason: a.reason || 'no_access', email };
    const out = {
      ok: true,
      email: a.email,
      canEdit: a.canEdit,
      allowedHouses: a.allowedHouses,
      isOwner: !!a.isOwner,
      via,
      signedStorageConfigured: deps.msConfigured ? deps.msConfigured() : false
    };
    if (via === 'google') {
      try {
        const s = authLib.issueSessionToken(a.email, deps);
        out.session = s.token;
        out.sessionExp = s.exp;
      } catch (e) {}
    }
    return out;
  }

  if (session) {
    const sv = authLib.verifySessionToken(session, deps);
    if (sv.ok) return finish(sv.email, 'session');
    if (!token) return sv;
  }
  const v = await authLib.verifyGoogleIdToken(token, deps);
  if (!v.ok) return { ok: false, error: v.error, reason: v.reason };
  return finish(v.email, 'google');
}

async function handleApiRequest(body, store, deps) {
  deps = deps || {};
  if (!body || typeof body !== 'object') return { ok: false, error: 'bad_request' };
  const action = String(body.action || '');

  if (deps.internalAuth) {
    // Apps Script already verified the Google / session token and forwards the email.
    const email = String(body.email || '').trim().toLowerCase();
    const a = await store.authorize(email);
    if (!a.ok) {
      await store.logAccess(email, 'נדחה', action, false);
      return { ok: false, error: 'denied', reason: a.reason || 'no_access', email };
    }
    var auth = {
      ok: true,
      email: a.email,
      canEdit: a.canEdit,
      allowedHouses: a.allowedHouses,
      isOwner: !!a.isOwner,
      signedStorageConfigured: deps.msConfigured ? deps.msConfigured() : false
    };
  } else {
    var auth = await authenticateRequest(body, store, deps);
    if (!auth.ok) {
      if (auth.email) await store.logAccess(auth.email, 'נדחה', action, false);
      return auth;
    }
  }

  try {
    switch (action) {
      case 'apiBootstrap': {
        await store.logAccess(auth.email, 'צפייה', action, true);
        const data = await store.readAll(auth);
        data.ok = true;
        data.email = auth.email;
        data.canEdit = !!auth.canEdit;
        return attachSession(filterResponse(data, auth), auth);
      }
      case 'apiRefresh': {
        const data = await store.readAll(auth);
        data.ok = true;
        data.canEdit = !!auth.canEdit;
        return attachSession(filterResponse(data, auth), auth);
      }
      case 'apiLog': {
        await store.logAccess(auth.email, 'יומן', action, true);
        return attachSession(await store.readLog(auth, body.payload), auth);
      }
      case 'apiSave': {
        if (!auth.canEdit) return { ok: false, error: 'denied' };
        const res = await store.saveResident(auth, body.payload);
        if (res.ok) await store.logAccess(auth.email, 'שמירה', action, true);
        return attachSession(filterResponse(res, auth), auth);
      }
      case 'apiAddResident': {
        if (!auth.canEdit) return { ok: false, error: 'denied' };
        const res = await store.addResident(auth, body.payload);
        if (res.ok) await store.logAccess(auth.email, 'הוספת דייר', action, true);
        return attachSession(filterResponse(res, auth), auth);
      }
      case 'apiStockSave': {
        if (!auth.canEdit) return { ok: false, error: 'denied' };
        const res = await store.saveStock(auth, body.payload);
        return attachSession(filterResponse(res, auth), auth);
      }
      case 'apiRxSave': {
        if (!auth.canEdit) return { ok: false, error: 'denied' };
        const res = await store.savePrescription(auth, body.payload);
        return attachSession(filterResponse(res, auth), auth);
      }
      case 'apiSignedList': {
        const res = await store.listSignedForms(auth, body.payload && body.payload.residentId);
        if (res.ok) res.signedStorageConfigured = !!auth.signedStorageConfigured;
        return attachSession(res, auth);
      }
      case 'apiSignedStatus': {
        const ctx = await store.residentContext(auth, body.payload && body.payload.residentId);
        if (!ctx.ok) return ctx;
        return { ok: true, signedStorageConfigured: !!auth.signedStorageConfigured };
      }
      case 'apiSignedPrepare': {
        return handleSignedPrepare(store, auth, body.payload);
      }
      case 'apiSignedRecord': {
        return handleSignedRecord(store, auth, body.payload);
      }
      case 'apiSignedMeta': {
        const got = await store.getSignedForm(auth, body.payload && body.payload.residentId, body.payload && body.payload.id);
        if (!got.ok) return got;
        const rec = got.record;
        return {
          ok: true,
          form: store.signedPublic(rec),
          fileName: 'ביקור פסיכיאטר חתום - ' + got.resident.name + ' - ' + got.resident.id_number + ' - ' + String(rec.visit_date).replace(/\//g, '-') + '.pdf',
          record: {
            id: rec.id,
            residentId: rec.resident_id,
            houseId: rec.house_id,
            houseName: rec.house_name,
            visitDate: rec.visit_date,
            sharepointItemId: rec.sharepoint_item_id,
            uploadedBy: rec.uploaded_by,
            uploadedAt: rec.uploaded_at,
            requestId: rec.request_id,
            sharepointSiteId: rec.sharepoint_site_id
          }
        };
      }
      case 'apiOwnerResidents':
        return store.ownerResidents(auth);
      case 'apiSignedLookup':
        return store.signedLookup(auth, body.payload || {});
      case 'apiSignedUpload': {
        return attachSession(await handleSignedUpload(store, auth, body.payload, deps), auth);
      }
      case 'apiSignedView': {
        return attachSession(await handleSignedView(store, auth, body.payload, deps), auth);
      }
      case 'apiSignOut':
        return { ok: true };
      default:
        return { ok: false, error: 'unknown_action' };
    }
  } catch (err) {
    return { ok: false, error: 'server', message: String(err && err.message || err) };
  }
}

async function handleSignedPrepare(store, auth, payload) {
  if (!auth.canEdit) return { ok: false, error: 'denied' };
  if (!payload || typeof payload !== 'object') return { ok: false, error: 'bad_request' };
  const ctx = await store.residentContext(auth, payload.residentId);
  if (!ctx.ok) return ctx;
  if (ctx.resident.removed) return { ok: false, error: 'notfound', message: 'הדייר הוסר.' };
  const date = calc.signedDate(payload.visitDate);
  if (!date) return { ok: false, error: 'invalid', message: 'תאריך הביקור אינו תקין.' };
  if (payload.mimeType !== 'application/pdf') return { ok: false, error: 'invalid', message: 'ניתן להעלות קובץ PDF בלבד.' };
  const decoded = signedDecode(payload.base64);
  if (!decoded.ok) return decoded;
  const requestId = payload.requestId;
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{8,80}$/.test(requestId)) {
    return { ok: false, error: 'invalid', message: 'בקשת ההעלאה אינה תקינה. יש לפתוח מחדש את הסריקה.' };
  }
  const previous = await store.findSignedByRequestId(auth, requestId);
  if (previous) {
    if (previous.resident_id === ctx.resident.id && previous.house_id === ctx.house.id &&
        previous.visit_date === date && previous.uploaded_by === auth.email) {
      return { ok: true, existing: store.signedPublic(previous) };
    }
    return { ok: false, error: 'conflict', message: 'בקשה זו כבר שימשה להעלאה אחרת.' };
  }
  return {
    ok: true,
    visitDate: date,
    resident: {
      id: ctx.resident.id,
      houseId: ctx.resident.house_id,
      name: ctx.resident.name,
      idNumber: ctx.resident.id_number,
      removed: ctx.resident.removed
    },
    house: { id: ctx.house.id, framework: ctx.house.framework, name: ctx.house.name }
  };
}

async function handleSignedRecord(store, auth, payload) {
  if (!auth.canEdit) return { ok: false, error: 'denied' };
  if (!payload || typeof payload !== 'object') return { ok: false, error: 'bad_request' };
  const ctx = await store.residentContext(auth, payload.residentId);
  if (!ctx.ok) return ctx;
  if (ctx.resident.removed) return { ok: false, error: 'notfound', message: 'הדייר הוסר.' };
  const date = calc.signedDate(payload.visitDate);
  if (!date) return { ok: false, error: 'invalid', message: 'תאריך הביקור אינו תקין.' };
  const requestId = payload.requestId;
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{8,80}$/.test(requestId)) {
    return { ok: false, error: 'invalid', message: 'בקשת ההעלאה אינה תקינה. יש לפתוח מחדש את הסריקה.' };
  }
  if (!payload.sharepointItemId) return { ok: false, error: 'invalid', message: 'חסר מזהה קובץ.' };
  const previous = await store.findSignedByRequestId(auth, requestId);
  if (previous) {
    if (previous.resident_id === ctx.resident.id && previous.house_id === ctx.house.id &&
        previous.visit_date === date && previous.uploaded_by === auth.email) {
      return { ok: true, form: store.signedPublic(previous) };
    }
    return { ok: false, error: 'conflict', message: 'בקשה זו כבר שימשה להעלאה אחרת.' };
  }
  const stamp = calc.nowJerusalem();
  const id = 'f' + require('crypto').randomUUID();
  await store.recordSignedForm(auth, {
    id,
    residentId: ctx.resident.id,
    houseId: ctx.house.id,
    houseName: ctx.house.name,
    visitDate: date,
    sharepointItemId: payload.sharepointItemId,
    uploadedBy: auth.email,
    uploadedAt: stamp,
    requestId,
    sharepointSiteId: payload.sharepointSiteId || ''
  }, [stamp, auth.email, ctx.house.name, ctx.resident.name, 'טופס ביקור פסיכיאטר חתום', 'תאריך ביקור', '', date, 'העלאה']);
  return {
    ok: true,
    form: { id, residentId: ctx.resident.id, visitDate: date, uploadedBy: auth.email, uploadedAt: stamp }
  };
}

async function handleSignedUpload(store, auth, payload, deps) {
  if (!auth.canEdit) return { ok: false, error: 'denied' };
  if (!payload || typeof payload !== 'object') return { ok: false, error: 'bad_request' };
  const ctx = await store.residentContext(auth, payload.residentId);
  if (!ctx.ok) return ctx;
  if (ctx.resident.removed) return { ok: false, error: 'notfound', message: 'הדייר הוסר.' };
  const date = calc.signedDate(payload.visitDate);
  if (!date) return { ok: false, error: 'invalid', message: 'תאריך הביקור אינו תקין.' };
  if (payload.mimeType !== 'application/pdf') return { ok: false, error: 'invalid', message: 'ניתן להעלות קובץ PDF בלבד.' };
  const decoded = signedDecode(payload.base64);
  if (!decoded.ok) return decoded;
  const requestId = payload.requestId;
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{8,80}$/.test(requestId)) {
    return { ok: false, error: 'invalid', message: 'בקשת ההעלאה אינה תקינה. יש לפתוח מחדש את הסריקה.' };
  }
  if (!(deps.msConfigured && deps.msConfigured()) && !(deps.sharepoint && deps.sharepoint.upload)) {
    return { ok: false, error: 'not_configured', message: 'שמירת טפסים עוד לא הוגדרה' };
  }
  const previous = await store.findSignedByRequestId(auth, requestId);
  if (previous) {
    if (previous.resident_id === ctx.resident.id && previous.house_id === ctx.house.id &&
        previous.visit_date === date && previous.uploaded_by === auth.email) {
      return { ok: true, form: store.signedPublic(previous) };
    }
    return { ok: false, error: 'conflict', message: 'בקשה זו כבר שימשה להעלאה אחרת.' };
  }
  const stamp = calc.nowJerusalem();
  const fileName = 'ביקור פסיכיאטר חתום - ' + ctx.resident.name + ' - ' + ctx.resident.id_number + ' - ' + date.replace(/\//g, '-') + '.pdf';
  let file;
  try {
    file = await deps.sharepoint.upload({
      houseId: ctx.house.id,
      residentName: ctx.resident.name,
      idNumber: ctx.resident.id_number,
      fileName,
      bytes: decoded.bytes
    });
  } catch (e) {
    return { ok: false, error: 'upload', message: 'העלאת הטופס נכשלה. נסו שוב.' };
  }
  const id = 'f' + require('crypto').randomUUID();
  try {
    await store.recordSignedForm(auth, {
      id,
      residentId: ctx.resident.id,
      houseId: ctx.house.id,
      houseName: ctx.house.name,
      visitDate: date,
      sharepointItemId: file.id,
      uploadedBy: auth.email,
      uploadedAt: stamp,
      requestId,
      sharepointSiteId: file.siteId || ''
    }, [stamp, auth.email, ctx.house.name, ctx.resident.name, 'טופס ביקור פסיכיאטר חתום', 'תאריך ביקור', '', date, 'העלאה']);
  } catch (e) {
    if (deps.sharepoint && deps.sharepoint.remove) {
      try { await deps.sharepoint.remove(file); } catch (ignore) {}
    }
    return { ok: false, error: 'upload', message: 'העלאת הטופס נכשלה. נסו שוב.' };
  }
  return {
    ok: true,
    form: { id, residentId: ctx.resident.id, visitDate: date, uploadedBy: auth.email, uploadedAt: stamp }
  };
}

async function handleSignedView(store, auth, payload, deps) {
  const got = await store.getSignedForm(auth, payload && payload.residentId, payload && payload.id);
  if (!got.ok) return got;
  try {
    if (!deps.sharepoint || !deps.sharepoint.download) {
      return { ok: false, error: 'not_configured', message: 'שמירת טפסים עוד לא הוגדרה' };
    }
    const bytes = await deps.sharepoint.download(got.record);
    if (bytes.length > SIGNED_MAX_BYTES) return { ok: false, error: 'too_large', message: 'הקובץ גדול מ-5MB.' };
    const base64 = Buffer.from(bytes).toString('base64');
    const checked = signedDecode(base64);
    if (!checked.ok) return checked;
    const fileName = 'ביקור פסיכיאטר חתום - ' + got.resident.name + ' - ' + got.resident.id_number + ' - ' + String(got.record.visit_date).replace(/\//g, '-') + '.pdf';
    return {
      ok: true,
      form: store.signedPublic(got.record),
      mimeType: 'application/pdf',
      fileName,
      base64
    };
  } catch (e) {
    return { ok: false, error: 'read', message: 'לא ניתן לפתוח את הטופס החתום.' };
  }
}

module.exports = { handleApiRequest, authenticateRequest, signedDecode, SIGNED_MAX_BYTES };
