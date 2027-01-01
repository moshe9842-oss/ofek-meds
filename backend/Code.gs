/**
 * Legacy HtmlService entry point. Staff use the GitHub Pages PWA, which talks
 * to doPost in Api.gs. This file stays so clasp deployments keep a doGet.
 *
 * Deployment after cutover:
 *   Execute as: Me
 *   Who has access: Anyone
 *
 * Direct spreadsheet access is not required and should be revoked after the
 * parallel period.
 */

function doGet() {
  var t = HtmlService.createTemplateFromFile('Index');
  t.logosJson = JSON.stringify({ ofek: '', lotem: '', gefen: '', elisha: '' });
  return t.evaluate()
    .setTitle('קרדקס תרופות - אופק')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit-cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

function include_(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

function now_() {
  return Utilities.formatDate(new Date(), 'Asia/Jerusalem', 'dd/MM/yyyy HH:mm:ss');
}

function validNewResidentDate_(s, yearDigits) {
  if (s === '') return true;
  var m = /^(\d{2})\/(\d{2})\/(\d+)$/.exec(s);
  if (!m || m[3].length !== yearDigits) return false;
  var d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  var days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y % 4 === 0 && (yearDigits === 2 || y % 100 !== 0 || y % 400 === 0)) days[1] = 29;
  return d <= days[mo - 1];
}
