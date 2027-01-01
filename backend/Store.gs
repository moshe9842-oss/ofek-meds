/**
 * Data-access client. Apps Script no longer opens the spreadsheet for staff
 * requests. It forwards the verified email to the Cloud Run data API, which
 * talks to Cloud SQL through the Cloud SQL connector.
 *
 * Script Properties:
 *   DATA_API_URL     - Cloud Run URL (https://...run.app)
 *   DATA_API_SECRET  - shared secret, never committed
 */

function dataApiCall_(action, email, payload) {
  var props = PropertiesService.getScriptProperties();
  var url = String(props.getProperty('DATA_API_URL') || '').trim();
  var secret = String(props.getProperty('DATA_API_SECRET') || '').trim();
  if (!url || !secret) {
    return { ok: false, error: 'config', message: 'חסרה הגדרת DATA_API_URL או DATA_API_SECRET.' };
  }
  var headers = { 'X-Ofek-Backend-Secret': secret };
  if (String(props.getProperty('DATA_API_INVOKER_SA') || '').trim()) {
    headers.Authorization = 'Bearer ' + cloudRunIdToken_();
  }
  var resp = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: headers,
    payload: JSON.stringify({ action: action, email: email || '', payload: payload == null ? null : payload })
  });
  var code = resp.getResponseCode();
  var text = resp.getContentText() || '';
  var parsed;
  try { parsed = JSON.parse(text); } catch (e) {
    return { ok: false, error: 'server', message: 'תשובה לא תקינה משרת הנתונים (' + code + ').' };
  }
  if (code === 401) return { ok: false, error: 'denied', reason: 'backend_secret' };
  return parsed;
}
