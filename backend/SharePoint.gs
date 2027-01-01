/**
 * SharePoint signed-form storage. Unchanged behavior from the live Apps Script:
 * PDFs stay in the organization SharePoint site. Secrets stay in Script Properties.
 * Live resident identifiers are not stored in this repository.
 */
var SIGNED_MAX_BYTES = 5 * 1024 * 1024;

var MS_SCOPE = 'Sites.ReadWrite.All offline_access User.Read';
var MS_REDIRECT_URI = 'https://moshe9842-oss.github.io/ofek-meds/ms-callback.html';
var MS_GRAPH = 'https://graph.microsoft.com/v1.0';
var MS_CACHE_KEY = 'ms_sharepoint_access_token';
var MS_NOT_CONFIGURED = 'שמירת טפסים עוד לא הוגדרה';
var SP_DEFAULT_HOUSE_PATHS = {
  lotem: 'אופק בכפר/תרופות ורפואה/טפסים חתומים/בית לוטם',
  gefen: 'אופק בכפר/תרופות ורפואה/טפסים חתומים/בית גפן',
  elisha: 'אופק חדש/כללי/תרופות ורפואה/טפסים חתומים/בית אלישע'
};

function msConfigured_(deps) {
  var p = props_(deps);
  return ['MS_TENANT_ID', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET', 'MS_REFRESH_TOKEN'].every(function (k) {
    return !!String(p.get(k) || '').trim();
  });
}
function msCache_(deps) { return deps && deps.msCache ? deps.msCache : CacheService.getScriptCache(); }
function msFetch_(deps, url, options) {
  var opts = Object.assign({ muteHttpExceptions: true, followRedirects: false }, options || {});
  try {
    return (deps && deps.msFetch ? deps.msFetch : function (u, o) { return UrlFetchApp.fetch(u, o); })(url, opts);
  } catch (e) {
    throw new Error('התקשורת עם Microsoft נכשלה.');
  }
}
function msJson_(res) {
  try { return JSON.parse(res.getContentText() || '{}'); }
  catch (e) { throw new Error('התקבלה תשובה לא תקינה מ-Microsoft.'); }
}
function msHeader_(res, name) {
  var h = res.getAllHeaders ? res.getAllHeaders() : res.getHeaders();
  var keys = Object.keys(h || {});
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].toLowerCase() === name.toLowerCase()) {
      var v = h[keys[i]];
      return Array.isArray(v) ? String(v[0] || '') : String(v || '');
    }
  }
  return '';
}
function msEndpoint_(p, kind) {
  var tenant = String(p.get('MS_TENANT_ID') || '').trim();
  if (!tenant || !p.get('MS_CLIENT_ID') || !p.get('MS_CLIENT_SECRET')) throw new Error(MS_NOT_CONFIGURED);
  return 'https://login.microsoftonline.com/' + encodeURIComponent(tenant) + '/oauth2/v2.0/' + kind;
}
function msQuery_(obj) {
  return Object.keys(obj).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]); }).join('&');
}
function msTokenRequest_(deps, payload) {
  var p = props_(deps);
  var body = Object.assign({
    client_id: p.get('MS_CLIENT_ID'),
    client_secret: p.get('MS_CLIENT_SECRET'),
    scope: MS_SCOPE
  }, payload);
  var res = msFetch_(deps, msEndpoint_(p, 'token'), {
    method: 'post',
    contentType: 'application/x-www-form-urlencoded',
    payload: msQuery_(body)
  });
  var status = res.getResponseCode();
  if (status < 200 || status >= 300) throw new Error('האימות מול Microsoft נכשל (' + status + '). ייתכן שנדרש חיבור מחדש.');
  var data = msJson_(res);
  if (!data.access_token) throw new Error('Microsoft לא החזירה אישור גישה.');
  return data;
}
function msCacheToken_(deps, data) {
  var p = props_(deps);
  var expires = Number(data.expires_in) || 3600;
  var ttl = Math.min(21540, Math.floor(expires) - 120);
  if (ttl < 1) return;
  msCache_(deps).put(MS_CACHE_KEY, JSON.stringify({
    token: data.access_token,
    expires: Date.now() + expires * 1000 - 120000,
    binding: String(p.get('MS_TENANT_ID')) + '|' + String(p.get('MS_CLIENT_ID'))
  }), ttl);
}
function msAccessToken_(deps) {
  if (!msConfigured_(deps)) throw new Error(MS_NOT_CONFIGURED);
  var p = props_(deps), cache = msCache_(deps);
  function cached() {
    try {
      var c = JSON.parse(cache.get(MS_CACHE_KEY) || 'null');
      if (c && c.token && c.expires > Date.now() &&
          c.binding === String(p.get('MS_TENANT_ID')) + '|' + String(p.get('MS_CLIENT_ID'))) return c.token;
    } catch (e) {}
    return null;
  }
  var token = cached();
  if (token) return token;
  // Separate from the script lock held by an upload, so token refresh cannot deadlock.
  var lock = LockService.getUserLock();
  if (!lock.tryLock(20000)) throw new Error('המערכת עסוקה. נסו שוב בעוד רגע.');
  try {
    token = cached();
    if (token) return token;
    var previous = p.get('MS_REFRESH_TOKEN');
    var data = msTokenRequest_(deps, { grant_type: 'refresh_token', refresh_token: previous });
    if (data.refresh_token && data.refresh_token !== previous) p.set('MS_REFRESH_TOKEN', data.refresh_token);
    msCacheToken_(deps, data);
    return data.access_token;
  } finally { lock.releaseLock(); }
}
function msGraph_(deps, path, options) {
  function send() {
    var opts = Object.assign({}, options || {});
    opts.headers = Object.assign({}, opts.headers || {}, { Authorization: 'Bearer ' + msAccessToken_(deps) });
    return msFetch_(deps, MS_GRAPH + path, opts);
  }
  var res = send();
  if (res.getResponseCode() === 401) {
    msCache_(deps).remove(MS_CACHE_KEY);
    res = send();
  }
  return res;
}
function msRequireOk_(res, allowed, action) {
  var status = res.getResponseCode();
  if (allowed.indexOf(status) < 0) throw new Error(action + ' נכשלה (' + status + ').');
  return res;
}
function msEncodePath_(path) {
  var raw = String(path || '').replace(/^\/+|\/+$/g, '');
  if (!raw) throw new Error('לא הוגדרה תיקייה לטפסים של הבית.');
  var parts = raw.split('/');
  parts.forEach(function (s) {
    if (!s || s === '.' || s === '..' || /[\\:*?"<>|]/.test(s)) throw new Error('נתיב התיקייה לטפסים אינו תקין.');
  });
  return parts.map(encodeURIComponent).join('/');
}
function msHousePath_(houseId, deps) {
  var raw = props_(deps).get('SP_HOUSE_PATHS');
  var map = SP_DEFAULT_HOUSE_PATHS;
  if (raw && String(raw).trim()) {
    try { map = JSON.parse(raw); }
    catch (e) { throw new Error('ההגדרה SP_HOUSE_PATHS אינה תקינה.'); }
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('ההגדרה SP_HOUSE_PATHS אינה תקינה.');
  }
  if (!Object.prototype.hasOwnProperty.call(map, houseId) || typeof map[houseId] !== 'string') {
    throw new Error('לא הוגדרה תיקייה לטפסים של הבית.');
  }
  return map[houseId];
}
function msSiteId_(deps) {
  var p = props_(deps);
  var id = p.get('SP_SITE_ID');
  if (id) return id;
  var res = msRequireOk_(msGraph_(deps, '/sites/ofekbh.sharepoint.com:/sites/allcompany', { method: 'get' }), [200], 'איתור אתר SharePoint');
  var site = msJson_(res);
  if (!site.id) throw new Error('אתר SharePoint לא נמצא.');
  p.set('SP_SITE_ID', site.id);
  return site.id;
}
function msDrive_(siteId) { return '/sites/' + encodeURIComponent(siteId) + '/drive'; }
function msSafeSegment_(s) {
  return String(s == null ? '' : s).replace(/[\\/:*?"<>|#%\x00-\x1f]/g, '_').replace(/[ .]+$/g, '');
}
function msHttps_(url) {
  if (typeof url !== 'string' || !/^https:\/\/[A-Za-z0-9.-]+(?::443)?\//.test(url)) {
    throw new Error('התקבלה כתובת לא תקינה מ-Microsoft.');
  }
  return url;
}
function msResidentFolderName_(resident) {
  var name = String(resident[3] == null ? '' : resident[3]);
  var id = String(resident[4] == null ? '' : resident[4]);
  if (!name.trim()) throw new Error('חסר שם דייר ליצירת תיקייה.');
  return (name + ' - ' + id)
    .replace(/["*:<>?\/\\|#%\x00-\x1f]/g, '_')
    .replace(/^[ ]+|[ .]+$/g, '');
}

function msResidentFolderPath_(ctx, deps) {
  return msEncodePath_(msHousePath_(ctx.house[0], deps)) + '/' +
    encodeURIComponent(msResidentFolderName_(ctx.resident));
}

function msEnsureResidentFolder_(drive, ctx, deps) {
  var name = msResidentFolderName_(ctx.resident);
  var house = msEncodePath_(msHousePath_(ctx.house[0], deps));
  var path = drive + '/root:/' + house + '/' + encodeURIComponent(name);
  var existing = msGraph_(deps, path + '?$select=id,name,folder', { method: 'get' });
  var item;
  if (existing.getResponseCode() === 200) {
    item = msJson_(existing);
  } else {
    msRequireOk_(existing, [404], 'בדיקת תיקיית הדייר ב-SharePoint');
    var created = msGraph_(deps, drive + '/root:/' + house + ':/children', {
      method: 'post', contentType: 'application/json',
      payload: JSON.stringify({ name: name, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' })
    });
    if (created.getResponseCode() === 409) {
      // Another request created it in the meantime. Reuse only a folder.
      item = msJson_(msRequireOk_(msGraph_(deps, path + '?$select=id,name,folder', { method: 'get' }), [200], 'בדיקת תיקיית הדייר ב-SharePoint'));
    } else {
      item = msJson_(msRequireOk_(created, [200, 201], 'יצירת תיקיית הדייר ב-SharePoint'));
    }
  }
  if (!item.id || !item.folder) throw new Error('קיים פריט בשם תיקיית הדייר שאינו תיקייה.');
  return { id: String(item.id), name: name };
}

function msExistingSignedFiles_() {
  var raw = PropertiesService.getScriptProperties().getProperty('MS_EXISTING_SIGNED_FILES');
  if (!raw) return [];
  try {
    var parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function msResidentFoldersContext_() {
  var owner = String(PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL') || 'moshe@ofek.care').trim().toLowerCase();
  var listed = dataApiCall_('apiOwnerResidents', owner, {});
  var residents = (listed && listed.residents) || [];
  residents = residents.filter(function (r) {
    return r[0] !== '' && r[8] !== 'כן' && ['lotem', 'gefen', 'elisha'].indexOf(r[1]) >= 0;
  });
  return { residents: residents, drive: msDrive_(msSiteId_({})) };
}

function msExistingSignedFile_(c, spec, resident) {
  if (!resident || resident[1] !== 'elisha' || String(resident[4]) !== spec.idNumber) {
    throw new Error('פרטי הדייר אינם תואמים להעברת הקובץ: ' + spec.residentId);
  }
  var owner = String(PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL') || 'moshe@ofek.care').trim().toLowerCase();
  var listed = dataApiCall_('apiSignedLookup', owner, { itemId: spec.itemId, residentId: spec.residentId, houseId: 'elisha' });
  var record = listed && listed.record;
  if (!record) throw new Error('רשומת הטופס לא נמצאה: ' + spec.itemId);
  if (record[9] && record[9] !== msSiteId_({})) throw new Error('הטופס נמצא באתר SharePoint אחר.');
  return msJson_(msRequireOk_(msGraph_({}, c.drive + '/items/' + encodeURIComponent(spec.itemId) +
    '?$select=id,name,file,parentReference', { method: 'get' }), [200], 'בדיקת הטופס הקיים'));
}

/** Owner-only, run from the editor. Reads the sheet; changes only SharePoint. */
function createResidentFolders() {
  msRequireOwner_();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('המערכת עסוקה. נסו שוב.');
  var failures = 0, folders = Object.create(null), count = 0;
  try {
    var c = msResidentFoldersContext_();
    c.residents.forEach(function (r) {
      try {
        var f = msEnsureResidentFolder_(c.drive, { resident: r, house: [r[1]] }, {});
        folders[r[0]] = f;
        count++;
        Logger.log('FOLDER ' + r[1] + ' ' + r[0] + ': ' + msHousePath_(r[1], {}) + '/' + f.name);
      } catch (e) {
        failures++;
        Logger.log('FAILED ' + r[1] + ' ' + r[0] + ' ' + r[3] + ': ' + String(e && e.message || e));
      }
    });
    msExistingSignedFiles_().forEach(function (spec) {
      try {
        var r = c.residents.filter(function (x) { return x[0] === spec.residentId; })[0];
        var dest = folders[spec.residentId];
        if (!dest) throw new Error('תיקיית הדייר אינה זמינה.');
        var item = msExistingSignedFile_(c, spec, r);
        if (!item.file) throw new Error('הפריט הקיים אינו קובץ.');
        if (item.parentReference && item.parentReference.id === dest.id) {
          Logger.log('ALREADY IN PLACE ' + spec.itemId + ' -> ' + dest.name);
          return;
        }
        var house = msJson_(msRequireOk_(msGraph_({}, c.drive + '/root:/' +
          msEncodePath_(msHousePath_('elisha', {})) + '?$select=id,folder', { method: 'get' }), [200], 'בדיקת תיקיית הבית'));
        if (!item.parentReference || item.parentReference.id !== house.id) {
          throw new Error('הקובץ אינו נמצא בתיקיית הבית המקורית.');
        }
        var moved = msJson_(msRequireOk_(msGraph_({}, c.drive + '/items/' + encodeURIComponent(spec.itemId), {
          method: 'patch', contentType: 'application/json',
          payload: JSON.stringify({ parentReference: { id: dest.id } })
        }), [200], 'העברת הטופס לתיקיית הדייר'));
        if (String(moved.id) !== spec.itemId) throw new Error('מזהה הקובץ לאחר ההעברה שונה.');
        Logger.log('MOVED ' + spec.itemId + ' -> ' + dest.name);
      } catch (e) {
        failures++;
        Logger.log('FAILED MOVE ' + spec.residentId + ' ' + spec.itemId + ': ' + String(e && e.message || e));
      }
    });
    Logger.log('Resident folders available: ' + count + '/' + c.residents.length + '; failures: ' + failures);
  } finally {
    lock.releaseLock();
  }
  if (failures) throw new Error('חלק מפעולות תיקיות הדיירים נכשלו: ' + failures);
  return count;
}

/** Owner-only read-only verification of the actual SharePoint contents. */
function verifyResidentFolders() {
  msRequireOwner_();
  var c = msResidentFoldersContext_();
  var total = 0, failures = 0;
  ['lotem', 'gefen', 'elisha'].forEach(function (houseId) {
    var path = c.drive + '/root:/' + msEncodePath_(msHousePath_(houseId, {})) + ':/children';
    var children = [], next = path + '?$select=id,name,folder,file&$top=200';
    while (next) {
      var res = msJson_(msRequireOk_(msGraph_({}, next, { method: 'get' }), [200], 'קריאת תיקיית הבית'));
      children = children.concat(res.value || []);
      var link = res['@odata.nextLink'];
      if (link && link.indexOf(MS_GRAPH + '/') !== 0) throw new Error('קישור קריאת המשך אינו תקין.');
      next = link ? link.substring(MS_GRAPH.length) : '';
    }
    var expected = c.residents.filter(function (r) { return r[1] === houseId; });
    var matched = 0;
    children.forEach(function (item) {
      Logger.log((item.folder ? 'EXISTING FOLDER ' : 'EXISTING FILE ') + msHousePath_(houseId, {}) + '/' + item.name);
    });
    expected.forEach(function (r) {
      var name = msResidentFolderName_(r);
      var f = children.filter(function (x) { return x.folder && x.name.toLowerCase() === name.toLowerCase(); })[0];
      if (f) { matched++; total++; }
      else { failures++; Logger.log('MISSING ' + houseId + ' ' + r[0] + ': ' + name); }
      msExistingSignedFiles_().forEach(function (spec) {
        if (spec.residentId !== r[0]) return;
        var file = msExistingSignedFile_(c, spec, r);
        var ok = !!(f && file.file && file.parentReference && file.parentReference.id === f.id);
        if (!ok) failures++;
        Logger.log('VERIFY FILE ' + spec.itemId + ' -> ' + msHousePath_(houseId, {}) + '/' + name + ': ' + (ok ? 'OK' : 'MISMATCH'));
      });
    });
    Logger.log('COUNT ' + houseId + ': resident folders ' + matched + '/' + expected.length +
      '; all folders ' + children.filter(function (x) { return !!x.folder; }).length +
      '; files directly in house folder ' + children.filter(function (x) { return !!x.file; }).length);
  });
  Logger.log('VERIFY TOTAL: ' + total + '/' + c.residents.length + '; failures: ' + failures);
  if (failures) throw new Error('אימות תיקיות הדיירים נכשל: ' + failures);
  return total;
}

function msUpload_(ctx, name, bytes, deps) {
  var siteId = msSiteId_(deps);
  var drive = msDrive_(siteId);
  var houseFolder = msEncodePath_(msHousePath_(ctx.house[0], deps));
  var residentFolder = msEnsureResidentFolder_(drive, ctx, deps);
  var folder = houseFolder + '/' + encodeURIComponent(residentFolder.name);
  var safeName = msSafeSegment_(name);
  var candidate = safeName;
  // Simple uploads can replace an existing file. Find an unused name first;
  // uploads through this API are serialized by the script lock.
  if (bytes.length <= 4 * 1024 * 1024) {
    var available = false;
    for (var n = 0; n < 100; n++) {
      candidate = n === 0 ? safeName : safeName.replace(/\.pdf$/i, '') + ' (' + n + ').pdf';
      var exists = msGraph_(deps, drive + '/root:/' + folder + '/' + encodeURIComponent(candidate) + '?$select=id', { method: 'get' });
      if (exists.getResponseCode() === 404) { available = true; break; }
      msRequireOk_(exists, [200], 'בדיקת שם הקובץ ב-SharePoint');
    }
    if (!available) throw new Error('קיימים יותר מדי טפסים באותו שם.');
  }
  var target = drive + '/root:/' + folder + '/' + encodeURIComponent(candidate) + ':';
  var res;
  if (bytes.length <= 4 * 1024 * 1024) {
    res = msGraph_(deps, target + '/content?@microsoft.graph.conflictBehavior=rename', {
      method: 'put', contentType: 'application/pdf', payload: bytes
    });
    msRequireOk_(res, [200, 201], 'העלאת הטופס ל-SharePoint');
  } else {
    var sessionRes = msGraph_(deps, target + '/createUploadSession', {
      method: 'post', contentType: 'application/json',
      payload: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'rename', name: candidate } })
    });
    msRequireOk_(sessionRes, [200, 201], 'פתיחת העלאה ל-SharePoint');
    var uploadUrl = msHttps_(msJson_(sessionRes).uploadUrl);
    try {
      var chunkSize = 6 * 320 * 1024;
      for (var start = 0; start < bytes.length; start += chunkSize) {
        var end = Math.min(start + chunkSize, bytes.length);
        res = msFetch_(deps, uploadUrl, {
          method: 'put',
          contentType: 'application/octet-stream',
          headers: { 'Content-Range': 'bytes ' + start + '-' + (end - 1) + '/' + bytes.length },
          payload: bytes.slice(start, end)
        });
        msRequireOk_(res, end === bytes.length ? [200, 201] : [202], 'העלאת חלק מהטופס ל-SharePoint');
      }
    } catch (e) {
      try { msFetch_(deps, uploadUrl, { method: 'delete' }); } catch (ignore) {}
      throw e;
    }
  }
  var item = msJson_(res);
  if (!item.id) throw new Error('SharePoint לא החזיר מזהה לקובץ.');
  return { id: String(item.id), siteId: siteId };
}
function msRequireOwner_() {
  var owner = String(PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL') || 'moshe@ofek.care').trim().toLowerCase();
  var active = '', effective = '';
  try {
    active = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
    effective = String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase();
  } catch (e) {}
  if (active !== owner || effective !== owner) {
    throw new Error('פעולה זו מותרת לבעלים בלבד.');
  }
}

function msDownload_(record, deps) {
  var siteId = record[9] || msSiteId_(deps);
  var res = msGraph_(deps, msDrive_(siteId) + '/items/' + encodeURIComponent(record[5]) + '/content', { method: 'get' });
  for (var i = 0; i < 3; i++) {
    var status = res.getResponseCode();
    if ([301, 302, 303, 307, 308].indexOf(status) < 0) break;
    // The redirect is preauthenticated. Never forward the Graph bearer token.
    res = msFetch_(deps, msHttps_(msHeader_(res, 'Location')), { method: 'get' });
  }
  msRequireOk_(res, [200], 'קריאת הטופס מ-SharePoint');
  return res.getContent();
}


