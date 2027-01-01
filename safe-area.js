/* Keep the home-screen header below the iOS status bar.
 * viewport-fit=cover and black-translucent draw under the clock and battery.
 * If a standalone iPhone reports a zero inset, use the Dynamic Island height.
 */
(function () {
  function standalone() {
    return window.navigator.standalone === true ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }
  function measuredInset(side) {
    var probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;padding-' + side + ':env(safe-area-inset-' + side + ',0px)';
    document.body.appendChild(probe);
    var value = parseFloat(getComputedStyle(probe).getPropertyValue('padding-' + side)) || 0;
    probe.remove();
    return value;
  }
  function testInset(name) {
    try {
      var raw = new URLSearchParams(window.location.search).get(name);
      if (raw == null || raw === '') return null;
      var value = Number(raw);
      return isFinite(value) && value >= 0 ? value : null;
    } catch (e) {
      return null;
    }
  }
  function apply() {
    var root = document.documentElement;
    var testTop = testInset('ofekSafeTop');
    var testBottom = testInset('ofekSafeBottom');
    if (testTop != null) root.style.setProperty('--ofek-safe-top', testTop + 'px');
    if (testBottom != null) root.style.setProperty('--ofek-safe-bottom', testBottom + 'px');
    if (testTop == null && standalone() && measuredInset('top') < 1) {
      root.style.setProperty('--ofek-safe-top', '59px');
      root.style.setProperty('--ofek-safe-bottom', '34px');
    }
    var banner = document.querySelector('#app > .nav-banner');
    var height = banner ? Math.ceil(banner.getBoundingClientRect().height) : 0;
    root.style.setProperty('--ofek-banner-height', height + 'px');
  }
  if (document.body) apply();
  else document.addEventListener('DOMContentLoaded', apply);
  window.addEventListener('resize', apply);
  window.addEventListener('orientationchange', apply);
  if (window.MutationObserver) {
    var app = document.getElementById('app');
    if (app) new MutationObserver(apply).observe(app, { childList: true, subtree: true });
  }
})();
