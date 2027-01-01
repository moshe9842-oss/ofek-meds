/**
 * TEST / owner helpers. Run from the Apps Script editor of the TEST project only.
 * Secrets are read from Secret Manager and never written to logs.
 */

function installTestSecrets() {
  msRequireOwner_();
  var token = ScriptApp.getOAuthToken();
  var url = 'https://secretmanager.googleapis.com/v1/projects/ofek-meds/secrets/ofek-data-api-test-secret/versions/latest:access';
  var res = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: { Authorization: 'Bearer ' + token },
    muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) {
    throw new Error('Secret Manager access failed (' + res.getResponseCode() + '). Link this Apps Script project to GCP project ofek-meds.');
  }
  var body = JSON.parse(res.getContentText());
  var secret = Utilities.newBlob(Utilities.base64Decode(body.payload.data)).getDataAsString();
  PropertiesService.getScriptProperties().setProperty('DATA_API_SECRET', secret);
  return 'DATA_API_SECRET installed from Secret Manager.';
}

function cloudRunIdToken_() {
  var props = PropertiesService.getScriptProperties();
  var sa = String(props.getProperty('DATA_API_INVOKER_SA') || '').trim();
  var audience = String(props.getProperty('DATA_API_URL') || '').trim();
  if (!sa || !audience) throw new Error('חסרה הגדרת DATA_API_INVOKER_SA או DATA_API_URL.');
  var res = UrlFetchApp.fetch(
    'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/' + encodeURIComponent(sa) + ':generateIdToken',
    {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      payload: JSON.stringify({ audience: audience, includeEmail: true }),
      muteHttpExceptions: true
    }
  );
  if (res.getResponseCode() !== 200) {
    throw new Error('לא ניתן לקבל אסימון זהות לשרת הנתונים (' + res.getResponseCode() + ').');
  }
  var data = JSON.parse(res.getContentText());
  if (!data.token) throw new Error('אסימון הזהות לשרת הנתונים חסר.');
  return data.token;
}
