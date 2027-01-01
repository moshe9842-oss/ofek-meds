// הגדרות החיבור של האפליקציה העצמאית (ללא שום נתוני דיירים).
// לפני פרסום ב-GitHub Pages יש למלא את שני הערכים שיתקבלו מחשבון Google של משה:
// 1. apiUrl: כתובת ה-/exec של הפריסה החיה ב-Apps Script.
// 2. googleClientId: מזהה ה-OAuth Web Client ID מ-Google Cloud Console.
//
// בדיקת TEST בלבד: ?api=<url> מחליף את apiUrl רק אם הכתובת ברשימת ההיתר.
// בלי הפרמטר, האתר החי ממשיך להצביע לכתובת החיה שלמטה.
window.OFEK_CONFIG = window.OFEK_CONFIG || {
  apiUrl: 'https://script.google.com/macros/s/AKfycbzt-Lf5JOiJAjQOPNd4QrVWznZfxdFyZLQkS0nMqBVbYu-1qEG41VlQHrgb8IMgEhkRRw/exec',
  googleClientId: '640067389362-n2bha3o9d53ia9aaukhohmtara0ioe5h.apps.googleusercontent.com'
};

window.OFEK_TEST_API_ALLOWLIST = [
  'https://script.google.com/macros/s/AKfycbzL-1a7YlwsCsoow8X9Q3EPYHas4yVnbIUYWMGV9TuZrBo5v0D2lW1Kez-QpvN6DpAl4w/exec'
];

(function applyTestApiOverride() {
  var allow = window.OFEK_TEST_API_ALLOWLIST || [];
  var requested = '';
  try {
    requested = new URLSearchParams(window.location.search).get('api') || '';
  } catch (e) {
    requested = '';
  }
  if (!requested) return;
  if (allow.indexOf(requested) < 0) {
    window.OFEK_CONFIG.testApiRejected = requested;
    return;
  }
  window.OFEK_CONFIG.apiUrl = requested;
  window.OFEK_CONFIG.testBackend = true;
  function showBanner() {
    if (!document.body || document.getElementById('ofek-test-banner')) return;
    var bar = document.createElement('div');
    bar.id = 'ofek-test-banner';
    bar.setAttribute('role', 'status');
    bar.textContent = 'סביבת בדיקה — נתונים סינתטיים בלבד, לא האתר החי';
    document.body.classList.add('ofek-has-test-banner');
    document.body.insertBefore(bar, document.body.firstChild);
    function syncBannerHeight() {
      document.documentElement.style.setProperty('--ofek-test-banner-height', bar.offsetHeight + 'px');
    }
    syncBannerHeight();
    window.addEventListener('resize', syncBannerHeight);
  }
  if (document.body) showBanner();
  else document.addEventListener('DOMContentLoaded', showBanner);
})();
