(function () {
'use strict';

var LOCAL = !!window.LOCAL_DATA;
var S = {
  data: null, email: '', canEdit: false,
  view: 'home', houseId: null, residentId: null,
  editing: false, draft: null, dirty: false,
  print: null, // {kind:'resident'|'house'|'psych', ...}
  psych: null,
  showRemoved: false
};

var app = document.getElementById('app');

// ------------------------------------------------------------ stock and prescription month
function stockGroups(r) {
  var groups = Object.create(null), list = [];
  var meds = (r.medications || []).slice().sort(function (a, b) { return (Number(a.order) || 0) - (Number(b.order) || 0); });
  meds.forEach(function (m) {
    var name = String(m.drug == null ? '' : m.drug);
    if (m.removed || name === '') return;
    var key = 'drug:' + name;
    if (!groups[key]) {
      groups[key] = { drug: name, meds: [], stock: { quantity: '', unit: '', threshold: '' } };
      list.push(groups[key]);
    }
    groups[key].meds.push(m);
  });
  list.forEach(function (g) {
    var ids = meds.filter(function (m) { return String(m.drug == null ? '' : m.drug) === g.drug; }).map(function (m) { return m.id; });
    var found = (r.stock || []).filter(function (s) { return ids.indexOf(s.medId) >= 0; })[0];
    if (found) g.stock = found;
    g.low = !stockEmpty(g.stock.quantity) && !stockEmpty(g.stock.threshold) &&
      Number(g.stock.quantity) <= Number(g.stock.threshold);
  });
  return list;
}
function stockEmpty(v) { return v === null || v === undefined || String(v).trim() === ''; }

function parseRxDate(s) {
  var m = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  var d = Number(m[1]), mo = Number(m[2]), y = 2000 + Number(m[3]);
  var dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt;
}
function rxPad(n) { return String(n).padStart(2, '0'); }
function formatRxDate(d) { return rxPad(d.getUTCDate()) + '/' + rxPad(d.getUTCMonth() + 1) + '/' + String(d.getUTCFullYear()).slice(-2); }
function rxRenewal(s) {
  var d = parseRxDate(s);
  if (!d) return null;
  var y = d.getUTCFullYear(), mo = d.getUTCMonth() + 1;
  if (mo === 12) { y++; mo = 0; }
  var last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, mo, Math.min(d.getUTCDate(), last)));
}
function rxToday() {
  var p = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; });
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day));
}
function rxAlert(r) {
  if (r.removed) return null;
  var d = rxRenewal(r.receivedDate);
  if (!d) return null;
  var days = Math.round((d.getTime() - rxToday()) / 86400000);
  if (days > 3) return null;
  return { level: days <= 0 ? 'due' : 'soon', days: days, date: formatRxDate(d) };
}
function rxToIso(s) {
  var d = parseRxDate(s);
  return d ? d.getUTCFullYear() + '-' + rxPad(d.getUTCMonth() + 1) + '-' + rxPad(d.getUTCDate()) : '';
}
function rxFromIso(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  return m ? m[3] + '/' + m[2] + '/' + m[1].slice(-2) : '';
}
function rxDisplay(r) {
  var d = rxRenewal(r.receivedDate);
  var blank = '<span class="rx-blank" aria-label="מקום למילוי ידני">__________</span>';
  var received = d ? '<bdi dir="ltr">' + esc(r.receivedDate) + '</bdi>' : blank;
  var renewal = d ? '<bdi dir="ltr">' + formatRxDate(d) + '</bdi>' : blank;
  return '<b>חודש מרשם:</b> <span class="rx-part">התקבל בתאריך ' + received + '</span> · <span class="rx-part">חידוש בתאריך ' + renewal + '</span>';
}
function rxHtml(r) {
  var body;
  if (S.editing && !S.print) {
    body = '<div class="rx-edit noprint"><label><b>חודש מרשם:</b> התקבל בתאריך ' +
      '<input type="date" data-rx-date min="2000-01-01" max="2099-12-31" value="' + esc(rxToIso(r.receivedDate)) + '" aria-label="תאריך קבלת תרופות"></label>' +
      '<span data-rx-renewal> · חידוש בתאריך ' + (rxRenewal(r.receivedDate) ? '<bdi dir="ltr">' + formatRxDate(rxRenewal(r.receivedDate)) + '</bdi>' : '__________') + '</span></div>' +
      '<div class="rx-print">' + rxDisplay(r) + '</div>';
  } else body = rxDisplay(r);
  return '<div class="rx-box" dir="rtl">' + body + '</div>';
}
function lowStock(r) {
  return r.removed ? [] : stockGroups(r).filter(function (g) { return g.low; });
}
// ---- per-medication prescriptions (מרשמים)
function rxNormCycle(v) {
  var s = String(v == null ? '' : v).trim();
  if (s === '30d' || s === '30 יום') return '30d';
  if (s === '3m' || s === '3 חודשים') return '3m';
  return '';
}
function rxCycleLabel(c) {
  var n = rxNormCycle(c);
  if (n === '30d') return '30 יום';
  if (n === '3m') return '3 חודשים';
  return '';
}
function rxCalcDue(receivedStr, cycle) {
  var d = parseRxDate(receivedStr);
  var c = rxNormCycle(cycle);
  if (!d || !c) return '';
  if (c === '30d') return formatRxDate(new Date(d.getTime() + 30 * 86400000));
  var totalMonths = d.getUTCFullYear() * 12 + d.getUTCMonth() + 3;
  var y = Math.floor(totalMonths / 12), mo = totalMonths % 12;
  var last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return formatRxDate(new Date(Date.UTC(y, mo, Math.min(d.getUTCDate(), last))));
}
function rxTodayIso() {
  var p = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; });
  return p.year + '-' + p.month + '-' + p.day;
}
function rxIsMaccabi(r) {
  return String(r && r.healthFund || '').indexOf('מכבי') >= 0;
}
function rxMedStatus(nextDueStr) {
  var d = parseRxDate(nextDueStr);
  if (!d) return { level: 'none', days: null, text: 'טרם הוזן' };
  var days = Math.round((d.getTime() - rxToday()) / 86400000);
  if (days < 0) {
    var late = Math.abs(days);
    return { level: 'overdue', days: days, text: late === 1 ? 'באיחור של יום אחד' : 'באיחור של ' + late + ' ימים' };
  }
  if (days === 0) return { level: 'due', days: 0, text: 'לחידוש היום' };
  if (days === 1) return { level: 'soon', days: 1, text: 'לחידוש מחר' };
  if (days <= 7) return { level: 'soon', days: days, text: 'לחידוש בעוד ' + days + ' ימים' };
  return { level: 'ok', days: days, text: 'בתוקף · בעוד ' + days + ' ימים' };
}
function rxGroups(r) {
  var groups = Object.create(null), list = [];
  var meds = (r.medications || []).slice().sort(function (a, b) { return (Number(a.order) || 0) - (Number(b.order) || 0); });
  meds.forEach(function (m) {
    var name = String(m.drug == null ? '' : m.drug);
    if (m.removed || name === '') return;
    var key = 'drug:' + name;
    if (!groups[key]) {
      groups[key] = { drug: name, meds: [], rx: { cycle: '', lastReceived: '', nextDue: '', updatedAt: '', updatedBy: '', history: [] } };
      list.push(groups[key]);
    }
    groups[key].meds.push(m);
  });
  list.forEach(function (g) {
    var ids = meds.filter(function (m) { return String(m.drug == null ? '' : m.drug) === g.drug; }).map(function (m) { return m.id; });
    var found = (r.prescriptions || []).filter(function (p) { return ids.indexOf(p.medId) >= 0 || String(p.drug || '') === g.drug; })[0];
    if (found) g.rx = found;
    var dueStr = g.rx.nextDue || rxCalcDue(g.rx.lastReceived, g.rx.cycle);
    g.nextDue = dueStr;
    g.status = rxMedStatus(dueStr);
  });
  return list;
}
function residentRxAlerts(r) {
  if (r.removed) return [];
  return rxGroups(r).filter(function (g) {
    return g.status.level === 'overdue' || g.status.level === 'due' || g.status.level === 'soon';
  }).sort(function (a, b) { return a.status.days - b.status.days; });
}

function residentBadges(r) {
  var low = lowStock(r), medRx = residentRxAlerts(r), legacyRx = rxAlert(r), out = '';
  if (low.length) out += '<span class="care-badge care-red">מלאי נמוך (' + low.length + ')</span>';
  var urgent = medRx.filter(function (g) { return g.status.level === 'overdue' || g.status.level === 'due'; }).length;
  var soon = medRx.filter(function (g) { return g.status.level === 'soon'; }).length;
  if (urgent) out += '<span class="care-badge care-red">חידוש מרשם (' + urgent + ')</span>';
  if (soon) out += '<span class="care-badge care-orange">מרשם בקרוב (' + soon + ')</span>';
  if (!medRx.length && legacyRx) out += '<span class="care-badge ' + (legacyRx.level === 'due' ? 'care-red' : 'care-orange') + '">חידוש מרשם</span>';
  return out;
}
function rxAlertText(rx) {
  if (rx.days < 0) return 'מועד החידוש עבר';
  if (rx.days === 0) return 'לחידוש היום';
  if (rx.days === 1) return 'לחידוש מחר';
  return 'לחידוש בעוד ' + rx.days + ' ימים';
}
function rxDueListItems(houseList, showHouseName) {
  var items = [];
  houseList.forEach(function (h) {
    h.residents.forEach(function (r) {
      if (r.removed) return;
      residentRxAlerts(r).forEach(function (g) {
        items.push({ h: h, r: r, g: g, days: g.status.days });
      });
    });
  });
  items.sort(function (a, b) { return a.days - b.days; });
  return items.map(function (it) {
    var r = it.r, h = it.h, g = it.g;
    var isRed = g.status.level === 'overdue' || g.status.level === 'due';
    var attrs = ' type="button" data-h="' + esc(h.id) + '" data-k="' + esc(r.id) + '"';
    var hf = r.healthFund ? ' · ' + esc(r.healthFund) + (rxIsMaccabi(r) ? ' (חידוש דרך ההורים)' : '') : '';
    var title = '<b>' + esc(r.name) + '</b>' + (showHouseName ? ' · ' + esc(h.framework) + ' / ' + esc(h.name) : '') + hf;
    return '<li class="' + (isRed ? 'care-red' : 'care-orange') + '"><button class="care-link" data-act="alertRx"' + attrs + '>' +
      title + '<span class="care-detail"><bdi>' + esc(g.drug) + '</bdi> · חידוש <bdi dir="ltr">' + esc(g.nextDue) + '</bdi> · ' + esc(g.status.text) + '</span></button></li>';
  }).join('');
}
function houseRxAlertsHtml(h) {
  var rxItems = rxDueListItems([h], false);
  if (!rxItems) return '';
  return '<div class="home-alerts house-rx-alerts noprint" dir="rtl"><section class="care-panel care-panel-rx"><h2>מרשמים לחידוש (7 ימים הקרובים ובאיחור)</h2><ul>' + rxItems + '</ul></section></div>';
}
function homeAlertsHtml() {
  var low = '', legacyRx = '';
  var allHouses = houses();
  allHouses.forEach(function (h) {
    h.residents.forEach(function (r) {
      if (r.removed) return;
      var label = '<b>' + esc(r.name) + '</b> · ' + esc(h.framework) + ' / ' + esc(h.name);
      var attrs = ' type="button" data-h="' + esc(h.id) + '" data-k="' + esc(r.id) + '"';
      var groups = lowStock(r);
      if (groups.length) {
        low += '<li><button class="care-link" data-act="alertStock"' + attrs + '>' + label + '<span class="care-detail">' +
          groups.map(function (g) { return '<bdi>' + esc(g.drug) + '</bdi>: ' + esc(g.stock.quantity) + ' ' + esc(g.stock.unit) +
            ' (סף ' + esc(g.stock.threshold) + ')'; }).join(' · ') + '</span></button></li>';
      }
      var a = rxAlert(r);
      if (a) legacyRx += '<li class="' + (a.level === 'due' ? 'care-red' : 'care-orange') + '"><button class="care-link" data-act="alertResident"' + attrs + '>' +
        label + '<span class="care-detail">חודש מרשם · חידוש בתאריך <bdi dir="ltr">' + esc(a.date) + '</bdi> · ' + rxAlertText(a) + '</span></button></li>';
    });
  });
  var medRx = rxDueListItems(allHouses, true);
  var rxCombined = medRx + legacyRx;
  if (!low && !rxCombined) return '';
  return '<div class="home-alerts noprint" dir="rtl">' +
    (rxCombined ? '<section class="care-panel care-panel-rx"><h2>מרשמים לחידוש (תוך 7 ימים ובאיחור)</h2><ul>' + rxCombined + '</ul></section>' : '') +
    (low ? '<section class="care-panel care-panel-red"><h2>מלאי נמוך</h2><ul>' + low + '</ul></section>' : '') + '</div>';
}
function residentTabs(active) {
  var r = currentResident();
  var rxAlerts = r ? residentRxAlerts(r) : [];
  var rxUrgent = rxAlerts.some(function (g) { return g.status.level === 'overdue' || g.status.level === 'due'; });
  var rxPill = rxAlerts.length ? ' <span class="tab-count ' + (rxUrgent ? 'care-red' : 'care-orange') + '">' + rxAlerts.length + '</span>' : '';
  return '<div class="resident-tabs noprint" dir="rtl">' +
    '<button class="btn' + (active === 'cardex' ? ' primary' : '') + '" data-act="showCardex"' + (active === 'cardex' ? ' aria-current="page"' : '') + '>קרדקס</button>' +
    '<button class="btn' + (active === 'rx' ? ' primary' : '') + '" data-act="showRx"' + (active === 'rx' ? ' aria-current="page"' : '') + '>מרשמים' + rxPill + '</button>' +
    '<button class="btn' + (active === 'stock' ? ' primary' : '') + '" data-act="showStock"' + (active === 'stock' ? ' aria-current="page"' : '') + '>מלאי</button></div>';
}
function renderRx() {
  var h = house(S.houseId), r = resident(S.houseId, S.residentId);
  if (!h || !r) { S.view = 'home'; return renderHome(); }
  var editable = S.canEdit && !r.removed;
  var out = bar('<button class="btn" data-act="house" data-k="' + esc(h.id) + '">→ ' + esc(h.name) + '</button><b>' + esc(r.name) +
    '</b><span class="sp"></span>' + (editable ? '' : '<span class="status">צפייה בלבד</span>') + '<button class="btn" data-act="reload">רענון</button>');
  out += '<div class="wrap rx-screen" dir="rtl">' + residentTabs('rx') + '<h1>מרשמים - <bdi>' + esc(r.name) + '</bdi></h1>';

  var hf = String(r.healthFund || '').trim();
  var isMac = rxIsMaccabi(r);
  out += '<div class="rx-kupah-bar' + (isMac ? ' rx-kupah-maccabi' : '') + '">' +
    '<div class="rx-kupah-main"><span class="rx-kupah-label">קופת חולים:</span> <b>' + esc(hf || 'לא הוזן') + '</b></div>' +
    (isMac ? '<span class="rx-kupah-note">חידוש דרך ההורים</span>' : '') +
    '</div>';

  var alerts = residentRxAlerts(r);
  if (alerts.length) {
    var urgentCnt = alerts.filter(function (g) { return g.status.level === 'overdue' || g.status.level === 'due'; }).length;
    out += '<div class="rx-alert-banner ' + (urgentCnt ? 'care-red' : 'care-orange') + '">' +
      '<b>' + alerts.length + ' ' + (alerts.length === 1 ? 'תרופה דורשת' : 'תרופות דורשות') + ' חידוש מרשם</b> · יש להגיש בקשה מראש (כ-4 ימי עבודה).</div>';
  }

  var groups = rxGroups(r);
  var todayIso = rxTodayIso();
  if (!groups.length) out += '<p class="msg">אין תרופות פעילות בקרדקס של דייר זה.</p>';
  groups.forEach(function (g, i) {
    var p = g.rx, st = g.status;
    var cardCls = st.level === 'overdue' || st.level === 'due' ? ' rx-urgent' : (st.level === 'soon' ? ' rx-soon' : (st.level === 'ok' ? ' rx-ok' : ''));
    var badgeCls = st.level === 'overdue' || st.level === 'due' ? 'care-red' : (st.level === 'soon' ? 'care-orange' : (st.level === 'ok' ? 'care-green' : 'care-neutral'));
    out += '<section class="rx-item' + cardCls + '" data-rx-index="' + i + '">' +
      '<div class="rx-title"><h2><bdi>' + esc(g.drug) + '</bdi></h2><span class="care-badge ' + badgeCls + '">' + esc(st.text) + '</span></div><ul class="stock-doses">';
    g.meds.forEach(function (m) {
      var parts = [m.partOfDay, m.time, m.dose].filter(Boolean);
      out += '<li>' + esc(parts.join(' · ') || 'ללא פירוט') + '</li>';
    });
    out += '</ul><div class="rx-summary">' +
      '<span>מחזור: <b>' + esc(rxCycleLabel(p.cycle) || 'לא נבחר') + '</b></span>' +
      ' · <span>התקבלה לאחרונה: <b>' + (p.lastReceived ? '<bdi dir="ltr">' + esc(p.lastReceived) + '</bdi>' : 'טרם הוזן') + '</b></span>' +
      ' · <span>חידוש הבא: <b>' + (g.nextDue ? '<bdi dir="ltr">' + esc(g.nextDue) + '</bdi>' : '—') + '</b></span></div>';

    if (editable) {
      var initCycle = rxNormCycle(p.cycle);
      var initDateIso = todayIso;
      var previewDue = initCycle ? rxCalcDue(rxFromIso(initDateIso), initCycle) : '';
      out += '<div class="rx-controls">' +
        '<label>מחזור חידוש<select data-rx-cycle>' +
        '<option value="">— בחירה —</option>' +
        '<option value="30d"' + (initCycle === '30d' ? ' selected' : '') + '>30 יום</option>' +
        '<option value="3m"' + (initCycle === '3m' ? ' selected' : '') + '>3 חודשים</option>' +
        '</select></label>' +
        '<label>התרופה התקבלה בתאריך<input type="date" data-rx-received min="2000-01-01" max="2099-12-31" value="' + esc(initDateIso) + '"></label>' +
        '<div class="rx-preview" data-rx-preview>' + (previewDue ? 'חידוש הבא: <bdi dir="ltr">' + esc(previewDue) + '</bdi>' : 'יש לבחור מחזור חידוש') + '</div>' +
        '<button class="btn primary" data-act="saveRx" data-k="' + i + '">שמירת קבלת תרופה</button></div>';
    }

    if (p.updatedAt) {
      out += '<div class="stock-updated">עודכן ב-<bdi dir="ltr">' + esc(p.updatedAt) + '</bdi> על ידי <bdi>' + esc(p.updatedBy || '') + '</bdi></div>';
    }

    var hist = Array.isArray(p.history) ? p.history : [];
    if (hist.length) {
      out += '<details class="rx-history"><summary>היסטוריית קבלה וחידוש (' + hist.length + ')</summary><ul>';
      hist.forEach(function (entry) {
        out += '<li><span class="rx-hist-dates">התקבלה <bdi dir="ltr">' + esc(entry.received || '') + '</bdi> (' + esc(rxCycleLabel(entry.cycle)) + ') → חידוש <bdi dir="ltr">' + esc(entry.due || '') + '</bdi></span>' +
          '<span class="rx-hist-meta"><bdi>' + esc(entry.by || '') + '</bdi> · <bdi dir="ltr">' + esc(entry.at || '') + '</bdi></span></li>';
      });
      out += '</ul></details>';
    }
    out += '</section>';
  });
  return out + '</div>';
}
var rxDirty = false, rxSaving = false;
function updateRxRowPreview(item) {
  if (!item) return;
  var cyc = item.querySelector('[data-rx-cycle]').value;
  var iso = item.querySelector('[data-rx-received]').value;
  var prev = item.querySelector('[data-rx-preview]');
  if (!prev) return;
  var dd = rxFromIso(iso);
  var due = cyc && dd ? rxCalcDue(dd, cyc) : '';
  prev.innerHTML = due ? 'חידוש הבא: <bdi dir="ltr">' + esc(due) + '</bdi>' : 'יש לבחור מחזור חידוש ותאריך';
}
function saveRx(index) {
  if (!S.canEdit || rxSaving) return;
  var r = resident(S.houseId, S.residentId);
  var g = r && rxGroups(r)[Number(index)];
  var item = app.querySelector('[data-rx-index="' + Number(index) + '"]');
  if (!g || !item) return;
  var cycle = item.querySelector('[data-rx-cycle]').value;
  var iso = item.querySelector('[data-rx-received]').value;
  var lastReceived = rxFromIso(iso);
  if (!cycle) { toast('יש לבחור מחזור חידוש (30 יום או 3 חודשים).', true); return; }
  if (!parseRxDate(lastReceived)) { toast('יש להזין תאריך קבלת תרופה תקין.', true); return; }
  var payload = {
    residentId: r.id,
    medId: g.meds[0].id,
    drug: g.drug,
    cycle: cycle,
    lastReceived: lastReceived,
    previous: {
      cycle: rxNormCycle(g.rx.cycle),
      lastReceived: String(g.rx.lastReceived || ''),
      nextDue: String(g.rx.nextDue || '')
    }
  };
  var pending = [];
  Array.prototype.forEach.call(app.querySelectorAll('.rx-item[data-dirty="1"]'), function (el) {
    if (el === item) return;
    var other = rxGroups(r)[Number(el.dataset.rxIndex)];
    if (other) pending.push({
      drug: other.drug,
      cycle: el.querySelector('[data-rx-cycle]').value,
      iso: el.querySelector('[data-rx-received]').value
    });
  });
  var inputs = Array.prototype.slice.call(item.querySelectorAll('input,select,button'));
  rxSaving = true;
  inputs.forEach(function (el) { el.disabled = true; });
  call('apiRxSave', payload).then(function (res) {
    rxSaving = false;
    inputs.forEach(function (el) { el.disabled = false; });
    if (!res.ok) {
      if (res.error === 'denied') return denied(res.email);
      toast('השמירה נכשלה: ' + (res.error === 'busy' ? 'מישהו אחר שומר כרגע. נסו שוב בעוד רגע.' : (res.message || res.error)), true);
      return;
    }
    S.data.houses = res.houses;
    rxDirty = pending.length > 0;
    toast(res.changed ? 'המרשם נשמר' : 'לא היו שינויים לשמירה');
    if (S.view !== 'rx') return;
    var y = window.scrollY;
    render();
    var current = resident(S.houseId, S.residentId);
    if (current && current.id === payload.residentId) {
      rxGroups(current).forEach(function (cg, ci) {
        pending.forEach(function (p) {
          if (p.drug !== cg.drug) return;
          var el = app.querySelector('[data-rx-index="' + ci + '"]');
          if (!el) return;
          el.dataset.dirty = '1';
          el.querySelector('[data-rx-cycle]').value = p.cycle;
          el.querySelector('[data-rx-received]').value = p.iso;
          updateRxRowPreview(el);
        });
      });
    }
    window.scrollTo(0, y);
  }).catch(function (e) {
    rxSaving = false;
    inputs.forEach(function (el) { el.disabled = false; });
    fail(e);
  });
}
function renderStock() {
  var h = house(S.houseId), r = resident(S.houseId, S.residentId);
  if (!h || !r) { S.view = 'home'; return renderHome(); }
  var editable = S.canEdit && !r.removed;
  var out = bar('<button class="btn" data-act="house" data-k="' + esc(h.id) + '">→ ' + esc(h.name) + '</button><b>' + esc(r.name) +
    '</b><span class="sp"></span>' + (editable ? '' : '<span class="status">צפייה בלבד</span>') + '<button class="btn" data-act="reload">רענון</button>');
  out += '<div class="wrap stock-screen" dir="rtl">' + residentTabs('stock') + '<h1>מלאי תרופות - <bdi>' + esc(r.name) + '</bdi></h1>';
  var groups = stockGroups(r);
  if (!groups.length) out += '<p class="ui-empty">אין תרופות בקרדקס.</p>';
  groups.forEach(function (g, i) {
    var s = g.stock;
    out += '<section class="stock-item' + (g.low ? ' stock-low' : '') + '" data-stock-index="' + i + '">' +
      '<div class="stock-title"><h2><bdi>' + esc(g.drug) + '</bdi></h2>' + (g.low ? '<span class="care-badge care-red">מלאי נמוך</span>' : '') + '</div><ul class="stock-doses">';
    g.meds.forEach(function (m) {
      out += '<li>' + [m.partOfDay, m.time, m.dose].filter(function (v) { return v !== '' && v != null; })
        .map(function (v) { return '<bdi>' + esc(v) + '</bdi>'; }).join(' · ') + '</li>';
    });
    out += '</ul><div class="stock-summary">כמות במלאי: <b>' + (stockEmpty(s.quantity) ? 'לא הוזן' : esc(s.quantity) + ' ' + esc(s.unit || '')) + '</b>' +
      (stockEmpty(s.threshold) ? '' : ' · סף התראה: ' + esc(s.threshold)) + '</div>';
    if (editable) {
      out += '<div class="stock-controls">' +
        '<label>כמות<input type="number" inputmode="decimal" min="0" max="9999999" step="0.001" data-stock-quantity value="' + esc(s.quantity || '') + '" placeholder="לא הוזן"></label>' +
        '<label>יחידה<select data-stock-unit><option value="">— בחירה —</option>' +
        ['כדורים', 'מ"ל', 'אחר'].map(function (u) { return '<option value="' + esc(u) + '"' + (s.unit === u ? ' selected' : '') + '>' + esc(u) + '</option>'; }).join('') +
        '</select></label><label>סף התראה<input type="number" inputmode="decimal" min="0" max="9999999" step="0.001" data-stock-threshold value="' + esc(s.threshold || '') + '" placeholder="ללא התראה"></label>' +
        '<button class="btn primary" data-act="saveStock" data-k="' + i + '">שמירת מלאי</button></div>';
    }
    if (s.updatedAt) out += '<div class="stock-updated">עודכן ב-<bdi dir="ltr">' + esc(s.updatedAt) + '</bdi> על ידי <bdi>' + esc(s.updatedBy || '') + '</bdi></div>';
    out += '</section>';
  });
  return out + '</div>';
}
var stockDirty = false, stockSaving = false;
function saveStock(index) {
  if (!S.canEdit || stockSaving) return;
  var r = resident(S.houseId, S.residentId);
  var g = r && stockGroups(r)[Number(index)];
  var item = app.querySelector('[data-stock-index="' + Number(index) + '"]');
  if (!g || !item) return;
  var inputs = Array.prototype.slice.call(item.querySelectorAll('input,select'));
  if (inputs.some(function (i) { return !i.checkValidity(); })) { toast('יש להזין כמות וסף תקינים.', true); return; }
  var payload = {
    residentId: r.id, medId: g.meds[0].id, drug: g.drug,
    quantity: item.querySelector('[data-stock-quantity]').value,
    unit: item.querySelector('[data-stock-unit]').value,
    threshold: item.querySelector('[data-stock-threshold]').value,
    previous: { quantity: String(g.stock.quantity || ''), unit: String(g.stock.unit || ''), threshold: String(g.stock.threshold || '') }
  };
  // Preserve unsaved entries in other stock rows across the refresh.
  var pending = [];
  Array.prototype.forEach.call(app.querySelectorAll('.stock-item[data-dirty="1"]'), function (el) {
    if (el === item) return;
    var other = stockGroups(r)[Number(el.dataset.stockIndex)];
    if (other) pending.push({ drug: other.drug, values: Array.prototype.map.call(el.querySelectorAll('input,select'), function (i) { return i.value; }) });
  });
  stockSaving = true;
  inputs.concat([item.querySelector('button')]).forEach(function (i) { i.disabled = true; });
  call('apiStockSave', payload).then(function (res) {
    stockSaving = false;
    inputs.concat([item.querySelector('button')]).forEach(function (i) { i.disabled = false; });
    if (!res.ok) {
      if (res.error === 'denied') return denied(res.email);
      toast('השמירה נכשלה: ' + (res.error === 'busy' ? 'מישהו אחר שומר כרגע. נסו שוב בעוד רגע.' : (res.message || res.error)), true);
      return;
    }
    S.data.houses = res.houses;
    stockDirty = pending.length > 0;
    toast(res.changed ? 'המלאי נשמר' : 'לא היו שינויים לשמירה');
    if (S.view !== 'stock') return;
    var y = window.scrollY;
    render();
    var current = resident(S.houseId, S.residentId);
    if (current && current.id === payload.residentId) {
      stockGroups(current).forEach(function (cg, ci) {
        pending.forEach(function (p) {
          if (p.drug !== cg.drug) return;
          var el = app.querySelector('[data-stock-index="' + ci + '"]');
          if (!el) return;
          el.dataset.dirty = '1';
          Array.prototype.forEach.call(el.querySelectorAll('input,select'), function (inp, j) { inp.value = p.values[j]; });
        });
      });
    }
    window.scrollTo(0, y);
  }).catch(function (e) {
    stockSaving = false;
    inputs.concat([item.querySelector('button')]).forEach(function (i) { i.disabled = false; });
    fail(e);
  });
}
app.addEventListener('input', function (e) {
  var t = e.target;
  if (t.closest && t.closest('.stock-controls')) {
    t.closest('.stock-item').dataset.dirty = '1';
    stockDirty = true;
  }
  if (t.closest && t.closest('.rx-controls')) {
    var ri = t.closest('.rx-item');
    ri.dataset.dirty = '1';
    rxDirty = true;
    updateRxRowPreview(ri);
  }
  if (S.editing && t.matches && t.matches('[data-rx-date]')) updateRxEdit(t);
});
function updateRxEdit(t) {
  S.draft.receivedDate = rxFromIso(t.value);
  var box = t.closest('.rx-box');
  var d = rxRenewal(S.draft.receivedDate);
  box.querySelector('[data-rx-renewal]').innerHTML = ' · חידוש בתאריך ' + (d ? '<bdi dir="ltr">' + formatRxDate(d) + '</bdi>' : '__________');
  box.querySelector('.rx-print').innerHTML = rxDisplay(S.draft);
  markDirty();
}
app.addEventListener('change', function (e) {
  var t = e.target;
  if (t.closest && t.closest('.stock-controls')) {
    t.closest('.stock-item').dataset.dirty = '1';
    stockDirty = true;
  }
  if (t.closest && t.closest('.rx-controls')) {
    var ri = t.closest('.rx-item');
    ri.dataset.dirty = '1';
    rxDirty = true;
    updateRxRowPreview(ri);
  }
  if (S.editing && t.matches && t.matches('[data-rx-date]')) updateRxEdit(t);
});
window.addEventListener('beforeunload', function (e) {
  if ((S.view === 'stock' && (stockDirty || stockSaving)) || (S.view === 'rx' && (rxDirty || rxSaving))) { e.preventDefault(); e.returnValue = ''; }
});

// ------------------------------------------------------------ helpers
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function toast(msg, err) {
  var t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false; t.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, err ? 7000 : 3500);
}
function houses() { return (S.data && S.data.houses) || []; }
function house(id) { return houses().filter(function (h) { return h.id === id; })[0]; }
function resident(hid, rid) { var h = house(hid); return h && h.residents.filter(function (r) { return r.id === rid; })[0]; }
function clone(x) { return JSON.parse(JSON.stringify(x)); }
var LOGO_KEYS = { ofek: 'logos/ofek.png', lotem: 'logos/lotem.png', gefen: 'logos/gefen.png', elisha: 'logos/elisha.png' };
function logo(k) {
  if (window.LOGOS && window.LOGOS[k]) return window.LOGOS[k];
  var rel = LOGO_KEYS[k];
  if (!rel) return '';
  try { return new URL(rel, window.location.href).href; } catch (e) { return './' + rel; }
}

// ------------------------------------------------------------ auth & API transport
var TOKEN_KEY = 'ofek_meds_id_token';
var STATE_KEY = 'ofek_meds_oidc_state';
var NONCE_KEY = 'ofek_meds_oidc_nonce';
var authState = { token: '', exp: 0, timer: null, gisReady: false, reauthOpen: false };

function cfg() { return window.OFEK_CONFIG || {}; }
function isConfigured() {
  var c = cfg();
  return !!(c.apiUrl && c.googleClientId &&
    c.apiUrl.indexOf('REPLACE_WITH_') < 0 &&
    c.googleClientId.indexOf('REPLACE_WITH_') < 0);
}

function decodeJwtPayload(jwt) {
  try {
    var parts = String(jwt || '').split('.');
    if (parts.length !== 3) return null;
    var b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    return JSON.parse(atob(b64));
  } catch (e) { return null; }
}

function randomHex(bytes) {
  var arr = new Uint8Array(bytes);
  (window.crypto || window.msCrypto).getRandomValues(arr);
  return Array.prototype.map.call(arr, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
}

function getValidToken() {
  var t = authState.token;
  if (!t) {
    try { t = sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { t = ''; }
  }
  if (!t) return '';
  var p = decodeJwtPayload(t);
  var now = Math.floor(Date.now() / 1000);
  if (!p || !p.exp || Number(p.exp) <= now + 30) {
    clearToken();
    return '';
  }
  authState.token = t;
  authState.exp = Number(p.exp);
  return t;
}

function saveToken(jwt) {
  var p = decodeJwtPayload(jwt);
  var exp = p && Number(p.exp) ? Number(p.exp) : Math.floor(Date.now() / 1000) + 3500;
  authState.token = jwt;
  authState.exp = exp;
  try { sessionStorage.setItem(TOKEN_KEY, jwt); } catch (e) {}
  hideAuthBanner();
  scheduleTokenRefresh();
}

function clearToken() {
  authState.token = '';
  authState.exp = 0;
  clearTimeout(authState.timer);
  try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) {}
}

// ---- saved sign-in (30-day session token issued by the server after Google sign-in)
// Stored in localStorage so the sign-in survives closing the app. Only the opaque session
// token and its expiry are stored here; no resident data is ever stored on the device.
// If the server does not issue a session (older backend), nothing is stored and the app
// behaves exactly as before (Google ID token in sessionStorage).
var SESSION_KEY = 'ofek_meds_session';
var sessionExpiredOnLoad = false;

function getSession() {
  try {
    var raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    var o = JSON.parse(raw);
    if (!o || typeof o.token !== 'string' || !o.token || !o.exp) { clearSession(); return null; }
    if (Number(o.exp) <= Math.floor(Date.now() / 1000) + 5) { clearSession(); return null; }
    return { token: o.token, exp: Number(o.exp) };
  } catch (e) { return null; }
}
function hasSession() { return !!getSession(); }
function saveSession(token, exp) {
  if (typeof token !== 'string' || token.indexOf('os1.') !== 0) return;
  var e = Number(exp);
  if (!e) return;
  try { localStorage.setItem(SESSION_KEY, JSON.stringify({ token: token, exp: e })); } catch (err) {}
  clearTimeout(authState.timer); // no hourly Google refresh while a saved sign-in exists
  hideAuthBanner();
}
function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
}
function sessionEndMessage(reason) {
  if (reason === 'expired') return 'פג תוקף ההתחברות השמורה (30 יום). יש להתחבר מחדש עם Google.';
  if (reason === 'revoked') return 'ההתחברות השמורה בוטלה. יש להתחבר מחדש עם Google.';
  if (reason === 'no_access') return 'אין לחשבון הזה הרשאה לקרדקס התרופות. אם צריך גישה, יש לפנות למשה אלמליח.';
  return 'ההתחברות השמורה אינה תקפה. יש להתחבר מחדש עם Google.';
}
function endSavedSession(reason) {
  clearSession();
  clearToken();
  S.data = null; S.email = ''; S.canEdit = false; S.editing = false; S.draft = null; S.dirty = false;
  S.view = 'home';
  hideAuthBanner();
  renderSignIn(sessionEndMessage(reason));
}

function hideAuthBanner() {
  var b = document.getElementById('authBanner');
  if (b) { b.hidden = true; b.innerHTML = ''; }
  authState.reauthOpen = false;
}

function showReauthBanner(msg) {
  var b = document.getElementById('authBanner');
  if (!b) return;
  authState.reauthOpen = true;
  b.innerHTML = '<span>' + esc(msg || 'פג תוקף ההתחברות. יש להתחבר מחדש עם Google (שינויים שטרם נשמרו נשארים במסך).') + '</span>' +
    '<button type="button" class="btn small primary" id="reauthBtn">התחברות מחדש</button>';
  b.hidden = false;
  var btn = document.getElementById('reauthBtn');
  if (btn && !(window.google && google.accounts && google.accounts.id)) loadGisScript();
  if (btn) btn.addEventListener('click', function () {
    if (window.google && google.accounts && google.accounts.id) {
      try {
        google.accounts.id.prompt(function (notification) {
          if (notification && (notification.isNotDisplayed() || notification.isSkippedMoment())) {
            startOidcRedirect();
          }
        });
        return;
      } catch (e) {}
    }
    startOidcRedirect();
  });
}

function scheduleTokenRefresh() {
  clearTimeout(authState.timer);
  if (!authState.exp || hasSession()) return;
  // Refresh 5 minutes before the ~1h ID token expires.
  var ms = Math.max(10000, (authState.exp - 300) * 1000 - Date.now());
  authState.timer = setTimeout(function () {
    if (!(window.google && google.accounts && google.accounts.id) && isConfigured()) {
      // Library is loaded on demand (v12); try to load it before deciding to show the banner.
      loadGisScript().then(function (ok) {
        if (ok) { initGis(); scheduleTokenRefresh(); }
        else showReauthBanner();
      });
      return;
    }
    if (window.google && google.accounts && google.accounts.id && isConfigured()) {
      try {
        google.accounts.id.prompt(function (notification) {
          if (notification && (notification.isNotDisplayed() || notification.isSkippedMoment())) {
            showReauthBanner();
          }
        });
        return;
      } catch (e) {}
    }
    showReauthBanner();
  }, ms);
}

// OIDC same-tab redirect fallback (works on iOS standalone PWA when popups are blocked).
function startOidcRedirect() {
  var c = cfg();
  if (!c.googleClientId) return;
  var state = randomHex(16);
  var nonce = randomHex(16);
  try {
    sessionStorage.setItem(STATE_KEY, state);
    sessionStorage.setItem(NONCE_KEY, nonce);
  } catch (e) {}
  var redirectUri = window.location.origin + window.location.pathname;
  var params = new URLSearchParams({
    client_id: c.googleClientId,
    redirect_uri: redirectUri,
    response_type: 'id_token',
    scope: 'openid email profile',
    nonce: nonce,
    state: state,
    prompt: 'select_account'
  });
  window.location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + params.toString());
}

function consumeHashToken() {
  if (!window.location.hash || window.location.hash.indexOf('id_token=') < 0) return false;
  var hash = window.location.hash.replace(/^#/, '');
  var params = new URLSearchParams(hash);
  var idToken = params.get('id_token');
  var returnedState = params.get('state');
  try { window.history.replaceState(null, '', window.location.pathname + window.location.search); } catch (e) {}
  if (!idToken) return false;
  var expectedState = '', expectedNonce = '';
  try {
    expectedState = sessionStorage.getItem(STATE_KEY) || '';
    expectedNonce = sessionStorage.getItem(NONCE_KEY) || '';
    sessionStorage.removeItem(STATE_KEY);
    sessionStorage.removeItem(NONCE_KEY);
  } catch (e) {}
  if (expectedState && returnedState !== expectedState) return false;
  var payload = decodeJwtPayload(idToken);
  if (expectedNonce && (!payload || payload.nonce !== expectedNonce)) return false;
  saveToken(idToken);
  return true;
}

function handleCredential(response) {
  if (!response || !response.credential) return;
  var hadData = !!S.data;
  saveToken(response.credential);
  if (!hadData) {
    bootstrapApp();
  } else {
    toast('ההתחברות חודשה');
  }
}

// Speed fix (v12): the Google sign-in library is loaded only when a sign-in screen or
// re-authentication needs it, not on every startup (e.g. when a saved 30-day session exists).
var gisScriptPromise = null;
function loadGisScript() {
  if (window.google && google.accounts && google.accounts.id) return Promise.resolve(true);
  if (gisScriptPromise) return gisScriptPromise;
  gisScriptPromise = new Promise(function (resolve) {
    var s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = function () { resolve(!!(window.google && google.accounts && google.accounts.id)); };
    s.onerror = function () { gisScriptPromise = null; resolve(false); };
    document.head.appendChild(s);
  });
  return gisScriptPromise;
}

function initGis() {
  if (authState.gisReady || !isConfigured()) return;
  if (!(window.google && google.accounts && google.accounts.id)) return;
  authState.gisReady = true;
  google.accounts.id.initialize({
    client_id: cfg().googleClientId,
    callback: handleCredential,
    ux_mode: 'popup',
    auto_select: true,
    itp_support: true
  });
}

function renderSignIn(errorMessage) {
  if (typeof clearPrivateOutput === 'function') clearPrivateOutput();
  app.classList.remove('ui-color', 'ui-log');
  var notConfigured = !isConfigured();
  app.innerHTML =
    '<div class="auth-screen">' +
      '<div class="nav-banner noprint"><div class="nav-banner-inner">' +
        '<div class="nav-logo"><img alt="" src="' + logo('ofek') + '"></div>' +
        '<div><div class="nav-banner-title">קרדקס תרופות</div><div class="nav-banner-sub">אופק בכפר</div></div>' +
      '</div></div>' +
      '<div class="auth-wrap"><div class="auth-card">' +
        '<h2>כניסה למערכת</h2>' +
        '<p>הגישה לקרדקס התרופות מותרת רק לעובדים שאושרו בגיליון הנתונים.</p>' +
        (errorMessage ? '<div class="auth-err">' + esc(errorMessage) + '</div>' : '') +
        (notConfigured
          ? '<div class="auth-err">האפליקציה עדיין לא חוברה לשרת (יש להגדיר apiUrl ו-googleClientId בקובץ config.js).</div>'
          : '<div id="gisButton" class="auth-gis-slot"></div>' +
            '<button type="button" class="btn auth-alt-btn" id="oidcRedirectBtn">כניסה חלופית (למקרה שחלון קופץ נחסם באייפון)</button>' +
            '<div class="auth-note">לאחר ההתחברות עם חשבון Google, המערכת תטען את הנתונים ישירות מהגיליון המאובטח.</div>') +
      '</div></div></div>';
  if (notConfigured) return;
  var alt = document.getElementById('oidcRedirectBtn');
  if (alt) alt.addEventListener('click', startOidcRedirect);

  function mountGisButton(tries) {
    if (!(window.google && google.accounts && google.accounts.id) && tries === 40) loadGisScript();
    if (window.google && google.accounts && google.accounts.id) {
      initGis();
      var slot = document.getElementById('gisButton');
      if (slot) {
        slot.innerHTML = '';
        google.accounts.id.renderButton(slot, {
          theme: 'outline',
          size: 'large',
          text: 'signin_with',
          shape: 'rectangular',
          locale: 'he',
          width: 280
        });
      }
      return;
    }
    if (tries > 0) setTimeout(function () { mountGisButton(tries - 1); }, 150);
  }
  mountGisButton(40);
}

function signOut() {
  if (!leaveOk()) return;
  clearToken();
  clearSession();
  S.data = null;
  S.email = '';
  S.canEdit = false;
  S.view = 'home';
  try {
    if (window.google && google.accounts && google.accounts.id) {
      google.accounts.id.disableAutoSelect();
    }
  } catch (e) {}
  renderSignIn();
}

// server calls: Apps Script doPost JSON API (text/plain CORS simple request), or in-memory mock for local preview
function call(fn, arg) {
  if (LOCAL) {
    return new Promise(function (resolve, reject) {
      setTimeout(function () { try { resolve(window.LOCAL_API[fn](arg)); } catch (e) { reject(e); } }, 10);
    });
  }
  var sess = getSession();
  var token = getValidToken();
  if (!token && !sess) {
    return Promise.resolve({ ok: false, error: 'auth', reason: 'missing_token' });
  }
  var reqBody = { action: fn, token: token || '', payload: arg === undefined ? null : arg };
  if (sess) reqBody.session = sess.token;
  return fetch(cfg().apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(reqBody),
    redirect: 'follow'
  }).then(function (resp) {
    if (!resp.ok) throw new Error('שגיאת תקשורת (' + resp.status + ')');
    return resp.json();
  }).then(function (res) {
    if (res && res.ok && res.session) saveSession(res.session, res.sessionExp);
    if (res && !res.ok && sess && (res.reason === 'expired' || res.reason === 'revoked' || res.reason === 'no_access' ||
        res.reason === 'bad_signature' || res.reason === 'malformed_session')) {
      endSavedSession(res.reason);
      return res;
    }
    if (res && !res.ok && sess && res.error === 'auth' && !token) {
      // e.g. the server no longer accepts this session
      endSavedSession(res.reason);
      return res;
    }
    if (res && !res.ok && res.error === 'auth') {
      clearToken();
      if (S.data) showReauthBanner();
    }
    return res;
  });
}

// ------------------------------------------------------------ text rendering
var SUFFIX = 'באישור מנהל בלבד';
function noteHtml(text) {
  var t = String(text == null ? '' : text);
  var i = t.lastIndexOf(SUFFIX);
  if (i >= 0 && t.slice(i + SUFFIX.length).trim() === '') {
    return esc(t.slice(0, i)) + '<span class="red">' + esc(t.slice(i)) + '</span>';
  }
  return esc(t);
}
function headerHtml(houseObj, title) {
  return '<div class="hdr">' +
    '<div class="lg right"><img alt="" src="' + logo(houseObj.logo) + '"></div>' +
    '<div class="ttl">' + esc(title) + '</div>' +
    '<div class="lg left"><img alt="" src="' + logo('ofek') + '"></div>' +
    '</div>';
}
var HEALTH_FUNDS = ['כללית', 'מכבי', 'מאוחדת', 'לאומית'];
function healthFundControls(r) {
  var value = String(r.healthFund == null ? '' : r.healthFund);
  var other = r._healthOther === true || (value !== '' && HEALTH_FUNDS.indexOf(value) < 0);
  return '<div class="health-fund-controls">' +
    '<select data-health-select aria-label="קופת חולים">' +
    '<option value=""' + (!value && !other ? ' selected' : '') + '>— ללא —</option>' +
    HEALTH_FUNDS.map(function (v) { return '<option value="' + esc(v) + '"' + (!other && value === v ? ' selected' : '') + '>' + esc(v) + '</option>'; }).join('') +
    '<option value="__other__"' + (other ? ' selected' : '') + '>אחר</option>' +
    '</select>' +
    '<input type="text" data-health-other aria-label="קופת חולים אחרת" placeholder="שם קופת החולים" maxlength="100" autocomplete="off" value="' + (other ? esc(value) : '') + '"' + (other ? '' : ' hidden') + '>' +
    '</div>';
}
function readHealthFund(container) {
  if (!container) return '';
  var sel = container.querySelector('[data-health-select]');
  var other = container.querySelector('[data-health-other]');
  if (!sel) return '';
  return sel.value === '__other__' ? other.value.trim() : sel.value;
}
function healthFundInvalid(container) {
  var sel = container && container.querySelector('[data-health-select]');
  return !!(sel && sel.value === '__other__' && !readHealthFund(container));
}
function updateHealthFundControl(container) {
  var sel = container.querySelector('[data-health-select]');
  var other = container.querySelector('[data-health-other]');
  other.hidden = sel.value !== '__other__';
  if (!other.hidden) other.focus();
}

function detailsHtml(r, psych) {
  var ed = S.editing && !psych ? ' contenteditable="plaintext-only" spellcheck="false"' : '';
  var f = function (field, cls, label) {
    return '<div class="' + cls + '">' + (label ? esc(label) + ' ' : '') + '<span' + ed + ' data-rf="' + field + '">' + esc(r[field]) + '</span></div>';
  };
  if (psych) {
    return '<div class="details"><div class="d"><span class="date-label">תאריך הביקור:</span> <span dir="ltr" data-rf="date">' + esc(r.date) + '</span></div>' +
      f('name', 'n', 'שם:') + f('birthDate', 'b', 'ת.לידה:') + f('idNumber', 'b', 'ת.ז.') + '</div>';
  }
  var dateHtml = f('date', 'd', '');
  if (S.editing && !S.print && S.data && S.data.autoCardexDateEnabled) {
    var hint = '<div class="cardex-date-hint noprint" dir="rtl" style="font-size:12px;font-weight:400;direction:rtl;color:#3A5A52">התאריך יתעדכן אוטומטית לתאריך השינוי בתרופות</div>';
    dateHtml = dateHtml.slice(0, -'</div>'.length) + hint + '</div>';
  }
  var health = String(r.healthFund == null ? '' : r.healthFund).trim();
  var healthValue = health ? '<bdi>' + esc(health) + '</bdi>' : '<span class="health-fund-blank" aria-label="מקום למילוי ידני">______________</span>';
  var healthHtml = '<div class="health-fund" dir="rtl">קופ״ח: ' +
    (S.editing && !S.print ? '<span class="health-fund-edit">' + healthFundControls(r) + '</span><span class="health-fund-print">' + healthValue + '</span>' : healthValue) + '</div>';
  return '<div class="details">' + dateHtml + f('name', 'n', 'שם:') + f('birthDate', 'b', 'ת.לידה:') + f('idNumber', 'b', 'ת.ז.') + healthHtml + '</div>';
}
var SHADES = { 'בוקר': '#E8F4F1', 'צהריים': '#FBF3DC', 'צהרים': '#FBF3DC', 'אחר צהריים': '#FCEBDD', 'אחר צהרים': '#FCEBDD', 'ערב': '#E6EEF6', 'לפני שינה': '#EFEAF6' };

function medsHtml(r, opts) {
  opts = opts || {};
  var rows = r.medications.filter(function (m) { return !m.removed || (S.editing && S.showRemoved); });
  if (!rows.length && !(S.editing && r.medications.length)) {
    if (!r.medications.length && !S.editing) return '';
    if (!S.editing) return '';
  }
  var ed = S.editing ? ' contenteditable="plaintext-only" spellcheck="false"' : '';
  var h = '<table class="meds"><colgroup><col class="c0"><col class="c1"><col class="c2"><col class="c3">' + (S.editing ? '<col class="tools-col">' : '') + '</colgroup>';
  h += '<thead><tr><th></th><th>שעה</th><th>שם התרופה</th><th>מינון</th>' + (S.editing ? '<th class="tools"></th>' : '') + '</tr></thead><tbody>';
  rows.forEach(function (m) {
    var bg = SHADES[String(m.partOfDay).trim()] || '#FFFFFF';
    var cell = function (f) { return '<td style="background:' + bg + '"' + (f === 'partOfDay' ? ' class="part"' : '') + '><div' + ed + ' data-mid="' + esc(m.id || m.tmp) + '" data-mf="' + f + '">' + esc(m[f]) + '</div></td>'; };
    h += '<tr' + (m.removed ? ' class="removed"' : '') + ' data-row="' + esc(m.id || m.tmp) + '">' + cell('partOfDay') + cell('time') + cell('drug') + cell('dose');
    if (S.editing) {
      var key = esc(m.id || m.tmp);
      h += '<td class="tools"><div class="rowtools">' +
        (m.removed ? '<button class="btn small" data-act="restoreMed" data-k="' + key + '">החזר</button>'
                   : '<button class="btn small warn remove-med" data-act="removeMed" data-k="' + key + '" title="הסר" aria-label="הסר">✕</button>') +
        '</div></td>';
    }
    h += '</tr>';
  });
  h += '</tbody></table>';
  return h;
}

function allNotes(r) {
  return r.sos.concat(r.notes).sort(function (a, b) { return a.order - b.order; });
}
function notesHtml(r) {
  var list = allNotes(r).filter(function (n) { return !n.removed || (S.editing && S.showRemoved); });
  if (!list.length && !S.editing) return '';
  var ed = S.editing ? ' contenteditable="plaintext-only" spellcheck="false"' : '';
  var h = '<div class="notes">';
  if (!list.length) h += '<div class="ln empty">אין SOS או הערות</div>';
  list.forEach(function (n) {
    var key = esc(n.id || n.tmp);
    var emptyNote = S.editing && !String(n.text || '').trim();
    h += '<div class="ln' + (n.removed ? ' removed' : '') + '"><span' + ed + ' data-nid="' + key + '"' +
      (S.editing ? ' data-placeholder="' + (n.kind === 'sos' ? 'כתיבת שורת SOS' : 'כתיבת הערה') + '"' : '') +
      (emptyNote ? ' data-empty="1"' : '') + '>' + noteHtml(n.text) + '</span>';
    if (S.editing) {
      h += ' <span class="rowtools" style="display:inline-flex">' +
        '<button class="btn small" data-act="toggleKind" data-k="' + key + '">' + (n.kind === 'sos' ? 'SOS' : 'הערה') + '</button>' +
        (n.removed ? '<button class="btn small" data-act="restoreNote" data-k="' + key + '">החזר</button>' : '<button class="btn small warn" data-act="removeNote" data-k="' + key + '">הסר</button>') +
        '</span>';
    }
    h += '</div>';
  });
  h += '</div>';
  return h;
}

function cardexPage(h, r, psych) {
  var cls = 'page' + (S.editing && !psych ? ' editing' : '') + (psych ? ' psych' : '');
  if (psych && r.medications.filter(function (m) { return !m.removed; }).length >= 15) cls += ' psych-long';
  var title = psych ? psychTitle(r) : ('קרדקס תרופות - ' + h.name);
  var out = '<section class="' + cls + '">' + headerHtml(h, title) + '<div class="gap"></div>';
  out += detailsHtml(psych ? Object.assign({}, r, { date: psychDateTime() }) : r, psych);
  if (psych) {
    var desc = psychDescriptions[r.id] || '';
    out += '<div class="gap"></div><div class="status-box"><div class="status-edit noprint"><label class="lb">' +
      '<span>תיאור מצב:</span><textarea class="status-textarea status-inline" dir="rtl" data-psych-desc="' + esc(r.id) + '" rows="3" placeholder="כתיבת תיאור המצב">' +
      escDesc(desc) + '</textarea></label></div>' +
      '<div class="status-print"><span class="lb">תיאור מצב:</span><span class="status-text">' + statusPrintText(desc) + '</span></div></div>';
    out += '<div class="lbl">טיפול תרופתי</div>';
  } else {
    out += rxHtml(r);
    out += '<div class="gap s"></div>';
  }
  var m = medsHtml(r);
  out += m;
  var n = notesHtml(r);
  if (n) out += '<div class="gap s"></div>' + n;
  if (psych) {
    out += '<div class="lbl">המלצות רפואיות:</div><div class="wl"></div><div class="wl"></div><div class="wl"></div>';
    out += '<div class="parent-consent"><div class="lbl">אישור הורים</div>' +
      '<div class="parent-consent-line">אמא:__________</div>' +
      '<div class="parent-consent-line">אבא:__________</div>' +
      '<div class="parent-consent-line">תאריך:___________</div></div>';
  }
  out += '</section>';
  return out;
}
// Psychiatrist-visit descriptions exist only in memory while the page is open.
// They are never written to the sheet or to browser storage.
var psychDescriptions = Object.create(null);

function escDesc(t) {
  // The HTML parser drops one newline directly after <textarea>; add one to preserve the text.
  return '\n' + esc(t);
}
function statusPrintText(desc) {
  if (!desc || !String(desc).trim()) return '';
  return ' ' + esc(desc);
}
function psychDateTime() {
  if (!S.psych) return '';
  var d = S.psych.date || '';
  var t = S.psych.time || '';
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  var date = m ? m[3] + '.' + m[2] + '.' + m[1].slice(-2) : '';
  var tm = /^(\d{2}):(\d{2})/.exec(t);
  var time = tm ? tm[1] + ':' + tm[2] : '';
  if (date && time) return date + ', ' + time;
  return date || time;
}
function psychTitle(r) {
  var p = (S.psych && S.psych.prefix) || 'ביקור פסיכיאטר';
  return p + ' - ' + r.name;
}
function coverPage(h) {
  return '<section class="page cover"><div class="logos"><img alt="" src="' + logo(h.logo) + '"><img alt="" src="' + logo('ofek') + '"></div>' +
    '<div class="box"><div class="t">קרדקס תרופות - ' + esc(h.name) + '</div><div class="d">' + esc(h.date) + '</div></div></section>';
}

// ------------------------------------------------------------ direct printing
// Print within the current document; keep the original screen and form state.
var fallbackPrintContent = null;

function isIOS() {
  var ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh|Mac OS X/.test(ua) && navigator.maxTouchPoints > 1);
}

// Tighten spacing only when adding parent approval would push a psychiatrist
// form onto another page. Very long forms keep their normal pagination.
function compactPsychForPrint(pages) {
  var list = Array.prototype.filter.call(pages, function (p) { return p.classList.contains('psych'); });
  if (!list.length || document.getElementById('pdf-stage')) return;
  var stage = document.createElement('div');
  stage.id = 'pdf-stage';
  stage.setAttribute('aria-hidden', 'true');
  stage.style.setProperty('display', 'block', 'important');
  document.body.appendChild(stage);
  try {
    var limit = 281 * 96 / 25.4;
    list.forEach(function (page) {
      page.classList.remove('psych-compact');
      var sheet = document.createElement('div');
      sheet.className = 'pdf-sheet';
      sheet.dir = 'rtl';
      var copy = page.cloneNode(true);
      copy.removeAttribute('style');
      Array.prototype.forEach.call(copy.querySelectorAll('.noprint'), function (el) { el.remove(); });
      sheet.appendChild(copy);
      stage.appendChild(sheet);
      if (copy.getBoundingClientRect().height > limit) {
        copy.classList.add('psych-compact');
        if (copy.getBoundingClientRect().height <= limit - 2) page.classList.add('psych-compact');
      }
      sheet.remove();
    });
  } finally {
    stage.remove();
  }
}
window.addEventListener('beforeprint', function () {
  var container = document.body.classList.contains('direct-fallback-active') ?
    document.getElementById('direct-print-fallback') : app;
  if (container) compactPsychForPrint(container.querySelectorAll('section.page.psych'));
});

function clearFallbackPrint() {
  var old = document.getElementById('direct-print-fallback');
  if (old) old.remove();
  document.body.classList.remove('direct-fallback-active');
  document.body.removeAttribute('data-fallback-finished');
  fallbackPrintContent = null;
}

function printInCurrentFrame(pages) {
  clearFallbackPrint();
  var container = document.createElement('div');
  container.id = 'direct-print-fallback';
  container.innerHTML = pages;
  document.body.appendChild(container);
  document.body.classList.add('direct-fallback-active');
  fallbackPrintContent = pages;
  try {
    window.print();
  } catch (e) {
    toast('לא ניתן לפתוח את חלון ההדפסה. אפשר להשתמש בכפתור שיתוף PDF.', true);
  }
}

function filePart(value) {
  return String(value == null ? '' : value)
    .replace(/\//g, '.')
    .replace(/[\\:*?"<>|\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
}

function pdfFileName(p) {
  var h = house(p.houseId);
  var name = h ? h.name : '';
  var date = h ? h.date : '';
  var prefix = 'קרדקס';
  if (p.kind === 'resident') {
    var r = resident(p.houseId, p.residentId);
    name = r ? r.name : '';
    date = r ? r.date : date;
  } else if (p.kind === 'psych') {
    prefix = 'ביקור פסיכיאטר';
    var selected = h ? h.residents.filter(function (r) { return p.ids.indexOf(r.id) >= 0 && !r.removed; }) : [];
    if (selected.length === 1) name = selected[0].name;
    date = S.psych && S.psych.date || '';
  }
  return [prefix, filePart(name), filePart(date)].filter(Boolean).join(' - ') + '.pdf';
}

function capturePrintContent(p) {
  // Read unsaved, in-memory description fields without changing stored data.
  if (p.kind === 'psych' && S.psych) {
    Array.prototype.forEach.call(document.querySelectorAll('textarea[data-psych-desc]'), function (area) {
      var id = area.getAttribute('data-psych-desc');
      if (p.ids.indexOf(id) >= 0 && (S.view === 'psychSetup' || S.view === 'print')) {
        psychDescriptions[id] = area.value;
      }
    });
  }
  return printPages(p);
}

function printablePages(html) {
  var holder = document.createElement('div');
  holder.innerHTML = html;
  return Array.prototype.map.call(holder.querySelectorAll('section.page'), function (page) {
    Array.prototype.forEach.call(page.querySelectorAll('.noprint'), function (el) { el.remove(); });
    return '<div class="sheet-frame">' + page.outerHTML + '</div>';
  }).join('');
}

function printDirect(p) {
  var html = capturePrintContent(p);
  var pages = printablePages(html);
  if (!pages) {
    toast('אין דפים להדפסה', true);
    return;
  }
  // Keep the psychiatrist form available for review inside the same window.
  if (p.kind === 'psych' && S.view === 'psychSetup') {
    S.print = clone(p);
    S.view = 'print';
    render();
  }
  if (isIOS()) {
    createAndSharePdf(p, html, true);
    return;
  }
  // Call directly from the user's click; no popup and no asynchronous delay.
  printInCurrentFrame(pages);
}

var pdfJob = null;
var pdfObjectUrls = [];

function closePdfDialog() {
  var d = document.getElementById('pdf-dialog');
  if (d) d.remove();
  if (pdfJob) {
    pdfJob.cancelled = true;
    pdfJob.file = null;
    pdfJob = null;
  }
}

function clearPrivateOutput() {
  if (typeof clearSignedPrivate === 'function') clearSignedPrivate();
  closePdfDialog();
  clearFallbackPrint();
  Array.prototype.forEach.call(document.querySelectorAll('#pdf-stage'), function (el) { el.remove(); });
  pdfObjectUrls.forEach(function (url) { URL.revokeObjectURL(url); });
  pdfObjectUrls = [];
}

function downloadPdf(file) {
  var url = URL.createObjectURL(file);
  pdfObjectUrls.push(url);
  var a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(function () {
    URL.revokeObjectURL(url);
    pdfObjectUrls = pdfObjectUrls.filter(function (u) { return u !== url; });
  }, 60000);
}

function canSharePdf(file) {
  try {
    return !!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
  } catch (e) { return false; }
}

function showPdfReady(job) {
  if (pdfJob !== job || job.cancelled) return;
  var d = job.dialog;
  var sharing = canSharePdf(job.file);
  d.querySelector('.pdf-message').textContent = job.printing ?
    'קובץ ה-PDF מוכן. לחצו על הדפסה / שמירה ובחרו "הדפסה" בתפריט של המכשיר.' :
    'קובץ ה-PDF מוכן לשיתוף.';
  var actions = d.querySelector('.pdf-actions');
  var button = actions.querySelector('.pdf-ready');
  if (!button) {
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn primary pdf-ready';
    actions.insertBefore(button, actions.firstChild);
  }
  button.textContent = sharing ? (job.printing ? 'הדפסה / שמירה' : 'שיתוף PDF') : 'הורדת PDF';
  button.onclick = function () {
    if (pdfJob !== job || !job.file) return;
    if (canSharePdf(job.file)) sharePdfFile(job);
    else {
      downloadPdf(job.file);
      closePdfDialog();
    }
  };
}

function sharePdfFile(job) {
  var file = job.file;
  var promise;
  try {
    promise = navigator.share({ files: [file], title: file.name.replace(/\.pdf$/i, '') });
  } catch (e) {
    promise = Promise.reject(e);
  }
  Promise.resolve(promise).then(function () {
    if (pdfJob === job) closePdfDialog();
  }, function (err) {
    if (pdfJob !== job || job.cancelled) return;
    if (err && err.name === 'AbortError') {
      // Cancelling the share sheet must not download or send the file.
      closePdfDialog();
      return;
    }
    if (err && err.name === 'NotAllowedError') {
      showPdfReady(job);
      return;
    }
    if (!job.printing) {
      downloadPdf(file);
      closePdfDialog();
    } else {
      showPdfReady(job);
    }
  });
}

function createAndSharePdf(p, html, printing) {
  if (pdfJob) return;
  html = html || capturePrintContent(p);
  if (!html) { toast('אין דפים להפקה', true); return; }

  var dialog = document.createElement('div');
  dialog.id = 'pdf-dialog';
  dialog.className = 'pdf-dialog noprint';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', printing ? 'הדפסה' : 'שיתוף PDF');
  dialog.innerHTML = '<div class="pdf-dialog-panel"><div class="pdf-message" role="status">מכין קובץ PDF…</div>' +
    '<div class="pdf-filename" dir="auto"></div><div class="pdf-actions"><button type="button" class="btn pdf-close">סגירה</button></div></div>';
  document.body.appendChild(dialog);
  var name = pdfFileName(p);
  dialog.querySelector('.pdf-filename').textContent = name;
  var job = { dialog: dialog, file: null, cancelled: false, printing: !!printing };
  pdfJob = job;
  dialog.querySelector('.pdf-close').onclick = closePdfDialog;
  dialog.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closePdfDialog();
  });

  Promise.resolve().then(function () {
    return loadPdfScript();
  }).then(function () {
    if (!window.OFEK_PDF) throw new Error('רכיב ההדפסה לא נטען');
    return window.OFEK_PDF.generate(html, name, {
      cancelled: function () { return job.cancelled; },
      progress: function (n) {
        if (!job.cancelled) dialog.querySelector('.pdf-message').textContent = 'מכין קובץ PDF… עמוד ' + n;
      }
    });
  }).then(function (file) {
    if (job.cancelled || pdfJob !== job) return;
    job.file = file;
    if (canSharePdf(file)) {
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        showPdfReady(job);
      } else {
        showPdfReady(job);
        sharePdfFile(job);
      }
    } else if (printing) {
      downloadPdf(file);
      dialog.querySelector('.pdf-message').textContent = 'קובץ ה-PDF הורד. פתחו אותו כדי להדפיס.';
      showPdfDownloadFallback(job);
    } else {
      downloadPdf(file);
      closePdfDialog();
    }
  }).catch(function (err) {
    if (job.cancelled || pdfJob !== job || (err && err.name === 'AbortError')) return;
    dialog.querySelector('.pdf-message').textContent = 'לא ניתן ליצור PDF: ' + (err && err.message || 'שגיאה');
    if (printing) {
      var retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn primary';
      retry.textContent = 'ניסיון הדפסה בדפדפן';
      retry.onclick = function () {
        closePdfDialog();
        printInCurrentFrame(printablePages(html));
      };
      dialog.querySelector('.pdf-actions').insertBefore(retry, dialog.querySelector('.pdf-actions').firstChild);
    }
  });
}

function showPdfDownloadFallback(job) {
  var button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn primary';
  button.textContent = 'הורדת PDF';
  button.onclick = function () { if (job.file) downloadPdf(job.file); };
  job.dialog.querySelector('.pdf-actions').prepend(button);
}

function shareCurrentPdf(kind) {
  if (kind === 'resident') {
    createAndSharePdf({ kind: 'resident', houseId: S.houseId, residentId: S.residentId }, null, false);
  } else if (S.view === 'print' && S.print) {
    createAndSharePdf(clone(S.print), null, false);
  } else {
    syncPsychForm();
    if (!S.psych.ids.length) { toast('לא נבחרו דיירים', true); return; }
    createAndSharePdf({ kind: 'psych', houseId: S.houseId, ids: S.psych.ids.slice() }, null, false);
  }
}

// Clear a print copy only after the browser finishes printing and the user
// interacts again, so a later Ctrl+P prints the current screen.
function clearFinishedFallback(e) {
  if (document.body.getAttribute('data-fallback-finished') === '1') {
    clearFallbackPrint();
  }
}
window.addEventListener('afterprint', function () {
  if (fallbackPrintContent !== null) document.body.setAttribute('data-fallback-finished', '1');
});
document.addEventListener('pointerdown', clearFinishedFallback, true);
document.addEventListener('click', function (e) {
  if (document.body.getAttribute('data-fallback-finished') === '1') clearFinishedFallback(e);
}, true);

function preloadPrintAssets() {
  if (document.fonts && document.fonts.load) {
    [400, 500, 700].forEach(function (w) {
      document.fonts.load(w + " 16px 'David Libre'", 'אבג ABC 012').catch(function () {});
    });
  }
  Object.keys(LOGO_KEYS).forEach(function (k) {
    var im = new Image();
    im.src = logo(k);
  });
  if (isIOS()) loadPdfScript().then(function (p) { p.preload(); }, function () {});
}
// Speed fix (v12): print assets (logos, fonts, PDF resources) are preloaded only after the
// data has loaded, not on the sign-in screen. Print/PDF output is unchanged.
var printAssetsPreloaded = false;
function preloadPrintAssetsOnce() {
  if (printAssetsPreloaded) return;
  printAssetsPreloaded = true;
  setTimeout(preloadPrintAssets, 0);
}

// ------------------------------------------------------------ views
function bar(inner) { return '<div class="bar noprint">' + inner + '</div>'; }

function renderHome() {
  var fws = [];
  houses().forEach(function (h) { if (fws.indexOf(h.framework) < 0) fws.push(h.framework); });
  var out = bar('<b>קרדקס תרופות - אופק</b><span class="sp"></span><span class="who">' + esc(S.email) + '</span>' +
    '<button class="btn" data-act="log">יומן שינויים</button><button class="btn" data-act="reload">רענון</button>' +
    (LOCAL ? '' : '<button class="btn" data-act="signOut">התנתקות</button>'));
  out += '<div class="wrap home"><div class="logos"><img alt="" src="' + logo('ofek') + '"></div><h1>קרדקס תרופות</h1>' + homeAlertsHtml();
  fws.forEach(function (fw) {
    out += '<div class="fw">' + esc(fw) + '</div><div class="houses">';
    houses().filter(function (h) { return h.framework === fw; }).forEach(function (h) {
      var n = h.residents.filter(function (r) { return !r.removed; }).length;
      out += '<div class="house-card" data-act="house" data-k="' + esc(h.id) + '"><img alt="" src="' + logo(h.logo) + '"><div class="nm">' + esc(h.name) + '</div><div class="house-count"><span>' + n + ' דיירים</span><span class="house-alerts">' + houseAlertBadges(h) + '</span></div></div>';
    });
    out += '</div>';
  });
  if (!houses().length) out += '<div class="ui-empty">אין בתים זמינים להצגה.</div>';
  out += '<p style="text-align:center;color:#678">עודכן לאחרונה בטעינה: ' + esc(S.data.loadedAt || '') + '</p></div>';
  return out;
}

function renderHouse() {
  var h = house(S.houseId);
  if (!h) { S.view = 'home'; return renderHome(); }
  var out = bar('<button class="btn" data-act="home">→ כל הבתים</button><b>' + esc(h.framework) + ' / ' + esc(h.name) + '</b><span class="sp"></span>' +
    (S.canEdit ? '<button class="btn primary" data-act="addResident">+ הוספת דייר</button>' : '') +
    '<span class="house-print-options"><button class="btn primary" data-act="printHouse">הדפסת כל הבית</button>' +
    '<label class="house-cover-option"><input type="checkbox" id="houseCover"' + (houseCovers[h.id] ? ' checked' : '') + '> כולל שער</label></span>' +
    '<button class="btn" data-act="psychSetup">טפסים לביקור פסיכיאטר</button>' +
    '<button class="btn" data-act="log">יומן שינויים</button><button class="btn" data-act="reload">רענון</button>');
  out += '<div class="wrap">' + houseRxAlertsHtml(h) + '<div class="rlist">';
  h.residents.forEach(function (r, i) {
    if (r.removed && !S.showRemoved) return;
    out += '<div class="ritem' + (r.removed ? ' removed' : '') + '" data-act="resident" data-k="' + esc(r.id) + '"><span class="num">' + (i + 1) + '</span><span>' + esc(r.name) + '</span><span class="meta">' + esc(r.idNumber) + '</span>' + residentBadges(r) + '</div>';
  });
  if (!h.residents.some(function (r) { return !r.removed || S.showRemoved; })) out += '<div class="ui-empty">אין דיירים להצגה בבית הזה.</div>';
  out += '</div></div>';
  return out;
}

function currentResident() {
  if (S.editing && S.draft) return S.draft;
  return resident(S.houseId, S.residentId);
}

function renderResident() {
  var h = house(S.houseId);
  var r = currentResident();
  if (!h || !r) { S.view = 'house'; return renderHouse(); }
  var out;
  if (S.editing) {
    out = bar('<b>עריכה: ' + esc(r.name) + '</b><span class="sp"></span>' +
      '<span class="status' + (S.dirty ? ' dirty' : '') + '">' + (S.dirty ? 'יש שינויים שלא נשמרו' : 'אין שינויים') + '</span>' +
      '<input class="reason" id="reason" type="text" placeholder="סיבת השינוי (לא חובה)">' +
      '<button class="btn primary" data-act="save"' + (S.dirty ? '' : ' disabled') + '>שמירה</button>' +
      '<button class="btn" data-act="cancelEdit">ביטול</button>');
    out += '<div class="editbar noprint">' +
      '<button class="btn" data-act="addMed">+ הוספת שורת תרופה</button>' +
      '<button class="btn" data-act="addSos">+ הוספת שורת SOS</button>' +
      '<button class="btn" data-act="addNote">+ הוספת הערה</button>' +
      '<label><input type="checkbox" data-act="toggleRemoved"' + (S.showRemoved ? ' checked' : '') + '> הצגת שורות שהוסרו</label>' +
      '</div>';
  } else {
    out = bar('<button class="btn" data-act="house" data-k="' + esc(h.id) + '">→ ' + esc(h.name) + '</button><b>' + esc(r.name) + '</b><span class="sp"></span>' +
      (S.canEdit ? '<button class="btn primary" data-act="edit">עריכה</button>' : '<span class="status">צפייה בלבד</span>') +
      '<button class="btn" data-act="printResident">הדפסה</button>' +
      '<button class="btn" data-act="shareResident">שיתוף PDF</button>' +
      '<button class="btn" data-act="reload">רענון</button>');
  }
  if (!S.editing) out += residentTabs('cardex');
  out += cardexPage(h, r, false);
  return out;
}

var houseCovers = Object.create(null);

function printPages(p) {
  var out = '';
  if (p.kind === 'resident') {
    out += cardexPage(house(p.houseId), resident(p.houseId, p.residentId), false);
  } else if (p.kind === 'house') {
    var h = house(p.houseId);
    if (p.cover) out += coverPage(h);
    h.residents.filter(function (r) { return !r.removed; }).forEach(function (r) { out += cardexPage(h, r, false); });
  } else if (p.kind === 'psych') {
    var h2 = house(p.houseId);
    h2.residents.filter(function (r) { return p.ids.indexOf(r.id) >= 0 && !r.removed; }).forEach(function (r) { out += cardexPage(h2, r, true); });
  }
  return out;
}

function renderPsychPreview() {
  var p = S.print;
  return bar('<button class="btn primary" data-act="printAgain">הדפסה</button>' +
    '<button class="btn" data-act="sharePsych">שיתוף PDF</button>' +
    '<button class="btn" data-act="closePrint">סגירה</button>') + printPages(p);
}

function renderPsychSetup() {
  var h = house(S.houseId);
  var ps = S.psych;
  var list = h.residents.filter(function (r) { return !r.removed; });
  var out = bar('<button class="btn" data-act="house" data-k="' + esc(h.id) + '">→ ' + esc(h.name) + '</button><b>טפסים לביקור פסיכיאטר - ' + esc(h.name) + '</b>');
  out += '<div class="panel psych-setup"><h2>טפסים לביקור פסיכיאטר</h2>' +
    '<div class="psych-when">' +
    '<div class="psych-picker"><label for="psychDate">תאריך הביקור</label><input type="date" id="psychDate" value="' + esc(ps.date || '') + '"></div>' +
    '<div class="psych-picker"><label for="psychTime">שעת הביקור</label><input type="time" id="psychTime" value="' + esc(ps.time || '') + '"></div>' +
    '</div>' +
    '<div class="psych-when-preview" id="psychWhenPreview">' + psychWhenPreview() + '</div>' +
    '<label for="psychPrefix">תחילת הכותרת</label><input type="text" id="psychPrefix" value="' + esc(ps.prefix) + '">' +
    '<div class="psych-help">בטופס יופיעו תחילת הכותרת, מקף ושם הדייר.</div>' +
    '<label>דיירים</label><div class="checks">';
  list.forEach(function (r) {
    out += '<label><input type="checkbox" class="psychRes" value="' + esc(r.id) + '"' + (ps.ids.indexOf(r.id) >= 0 ? ' checked' : '') + '> ' + esc(r.name) + '</label>';
  });
  out += '</div><p><button class="btn small" data-act="psychAll">בחירת כולם</button> <button class="btn small" data-act="psychNone">ניקוי בחירה</button></p>' +
    '<h3>תיאור מצב</h3>' +
    '<p class="psych-help">התיאור מודפס בטופס ואינו נשמר בגיליון. תיבה ריקה תודפס ריקה, למילוי בכתב יד. התרופות, ה-SOS וההערות נלקחים מהקרדקס הנוכחי.</p>' +
    '<div id="psychNoDesc" class="psych-help"' + (ps.ids.length ? ' hidden' : '') + '>בחרו דיירים כדי למלא לכל אחד תיאור מצב.</div>';
  list.forEach(function (r) {
    var selected = ps.ids.indexOf(r.id) >= 0;
    out += '<div class="psych-desc"' + (selected ? '' : ' hidden') + ' data-desc-for="' + esc(r.id) + '">' +
      '<label for="psych-desc-' + esc(r.id) + '">' + esc(r.name) + '</label>' +
      '<textarea class="status-textarea" id="psych-desc-' + esc(r.id) + '" dir="rtl" rows="3" data-psych-desc="' + esc(r.id) + '" placeholder="כתיבת תיאור המצב">' +
      escDesc(psychDescriptions[r.id] || '') + '</textarea></div>';
  });
  out += '<div class="psych-actions"><button class="btn primary psych-make" data-act="psychMake">הפקה/הדפסה</button><button class="btn psych-make" data-act="sharePsych">שיתוף PDF</button></div></div>';
  return out;
}

function psychWhenPreview() {
  var v = psychDateTime();
  return '<span>בטופס:</span> ' + (v ? '<span dir="ltr">' + esc(v) + '</span>' : '<span>תאריך ושעה לא נבחרו</span>');
}

function updatePsychSelection() {
  var ids = Array.prototype.map.call(document.querySelectorAll('.psychRes:checked'), function (c) { return c.value; });
  S.psych.ids = ids;
  Array.prototype.forEach.call(document.querySelectorAll('[data-desc-for]'), function (el) {
    el.hidden = ids.indexOf(el.dataset.descFor) < 0;
  });
  var none = document.getElementById('psychNoDesc');
  if (none) none.hidden = ids.length > 0;
}

document.addEventListener('input', function (e) {
  var t = e.target;
  if (!t || !S.psych) return;
  if (t.hasAttribute && t.hasAttribute('data-psych-desc')) {
    psychDescriptions[t.getAttribute('data-psych-desc')] = t.value;
    var page = t.closest('.psych');
    if (page) {
      var printed = page.querySelector('.status-text');
      if (printed) printed.innerHTML = statusPrintText(t.value);
    }
  } else if (S.view === 'psychSetup') {
    if (t.id === 'psychDate' || t.id === 'psychTime') {
      if (t.id === 'psychDate') S.psych.date = t.value;
      else S.psych.time = t.value;
      var pv = document.getElementById('psychWhenPreview');
      if (pv) pv.innerHTML = psychWhenPreview();
    } else if (t.id === 'psychPrefix') {
      S.psych.prefix = t.value;
    }
  }
});
document.addEventListener('change', function (e) {
  var t = e.target;
  if (!t || !S.psych || S.view !== 'psychSetup') return;
  if (t.classList && t.classList.contains('psychRes')) updatePsychSelection();
  if (t.id === 'psychDate' || t.id === 'psychTime') {
    if (t.id === 'psychDate') S.psych.date = t.value;
    else S.psych.time = t.value;
    var pv = document.getElementById('psychWhenPreview');
    if (pv) pv.innerHTML = psychWhenPreview();
  }
});

function renderLog(rows) {
  var out = bar('<button class="btn" data-act="home">→ חזרה</button><b>יומן שינויים</b>');
  out += '<div class="wrap" style="max-width:1200px"><table class="logtable"><thead><tr><th>זמן (שעון ישראל)</th><th>משתמש</th><th>בית</th><th>דייר</th><th>פריט</th><th>שדה</th><th>ערך קודם</th><th>ערך חדש</th><th>פעולה</th></tr></thead><tbody>';
  rows.forEach(function (r) { out += '<tr>' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>'; });
  if (!rows.length) out += '<tr><td colspan="9">אין עדיין שינויים</td></tr>';
  out += '</tbody></table></div>';
  return out;
}

function render() {
  if (!S.data) return;
  if (document.body.getAttribute('data-fallback-finished') === '1') clearFallbackPrint();
  if (S.view === 'home') app.innerHTML = renderHome();
  else if (S.view === 'house') app.innerHTML = renderHouse();
  else if (S.view === 'resident') app.innerHTML = renderResident();
  else if (S.view === 'stock') app.innerHTML = renderStock();
  else if (S.view === 'rx') app.innerHTML = renderRx();
  else if (S.view === 'psychSetup') app.innerHTML = renderPsychSetup();
  else if (S.view === 'print' && S.print) app.innerHTML = renderPsychPreview();
  prepareSheets();
  decorateNavigation();
  decorateSignedForms();
  decorateUiIcons(app);
  window.scrollTo(0, 0);
}

// Color and branding for navigation screens only; never applied to A4 sheets.
function addSheetScreenBanner() {
  var toolbar = app.querySelector(':scope > .bar');
  if (!toolbar || app.querySelector('.sheet-banner')) return;
  var h = null, title = '', subtitle = '';
  if (S.view === 'resident') {
    h = house(S.houseId);
    var r = currentResident();
    title = r ? (S.editing ? 'עריכה: ' : '') + r.name : '';
    subtitle = h ? h.name : '';
  } else if (S.view === 'print' && S.print) {
    h = house(S.print.houseId);
    if (S.print.kind === 'resident') {
      var pr = resident(S.print.houseId, S.print.residentId);
      title = pr ? pr.name : '';
      subtitle = (h ? h.name + ' · ' : '') + 'תצוגת הדפסה';
    } else {
      title = h ? h.name : '';
      subtitle = S.print.kind === 'psych' ? 'טפסים לביקור פסיכיאטר' : 'תצוגת הדפסה';
    }
  }
  if (!h) return;
  var banner = document.createElement('div');
  banner.className = 'nav-banner sheet-banner noprint';
  banner.innerHTML = '<div class="nav-banner-inner"><div class="nav-logo"><img alt="" src="' + logo(h.logo) + '"></div>' +
    '<div><div class="nav-banner-title">' + esc(title) + '</div><div class="nav-banner-sub">' + esc(subtitle) + '</div></div></div>';
  app.insertBefore(banner, toolbar);
  toolbar.classList.add(S.view === 'resident' && S.editing ? 'sheet-edit-bar' : 'sheet-view-bar');
}

function decorateNavigation(isLog) {
  var active = !!isLog || S.view === 'stock' || S.view === 'rx' || S.view === 'home' || S.view === 'house' || S.view === 'psychSetup';
  if (app.querySelector('section.page')) active = false;
  app.classList.toggle('ui-color', active);
  if (!active) {
    app.classList.remove('ui-log');
    if (!isLog && app.querySelector('section.page')) addSheetScreenBanner();
    return;
  }
  var toolbar = app.querySelector('.bar');
  if (!toolbar || app.querySelector('.nav-banner')) return;
  app.classList.toggle('ui-log', !!isLog);

  var h = (!isLog && S.view === 'house') || (!isLog && S.view === 'psychSetup') ? house(S.houseId) : null;
  var logoKey = h ? h.logo : 'ofek';
  var title = h ? h.name : 'קרדקס תרופות';
  var subtitle = h ? h.framework : 'אופק בכפר';
  if (!isLog && S.view === 'psychSetup') subtitle = (h ? h.framework + ' · ' : '') + 'טפסים לביקור פסיכיאטר';
  if (isLog) {
    title = 'יומן שינויים';
    subtitle = 'קרדקס תרופות';
  }
  var banner = document.createElement('div');
  banner.className = 'nav-banner noprint';
  banner.innerHTML = '<div class="nav-banner-inner"><div class="nav-logo"><img alt="" src="' + logo(logoKey) + '"></div>' +
    '<div><div class="nav-banner-title">' + esc(title) + '</div><div class="nav-banner-sub">' + esc(subtitle) + '</div></div></div>';
  toolbar.parentNode.insertBefore(banner, toolbar);
  var inner = document.createElement('div');
  inner.className = 'nav-bar-inner';
  while (toolbar.firstChild) inner.appendChild(toolbar.firstChild);
  toolbar.appendChild(inner);
  var titleEl = inner.querySelector(':scope > b');
  if (titleEl) titleEl.classList.add('nav-duplicate-title');
  var buttons = Array.prototype.filter.call(inner.children, function (el) { return el.matches('button') || el.matches('.house-print-options'); });
  if (buttons.length % 2 === 1) buttons[buttons.length - 1].classList.add('nav-full-row');

  var printHouse = !isLog && S.view === 'house' ? toolbar.querySelector('[data-act="printHouse"]') : null;
  if (printHouse) printHouse.classList.add('primary');
}

// ------------------------------------------------------------ on-screen A4 sheets
var sheetObserver = window.ResizeObserver ? new ResizeObserver(function () { fitSheets(); }) : null;
var fittingSheets = false;

function prepareSheets() {
  if (sheetObserver) sheetObserver.disconnect();
  Array.prototype.forEach.call(app.querySelectorAll('section.page'), function (page) {
    var frame = document.createElement('div');
    frame.className = 'sheet-frame';
    page.parentNode.insertBefore(frame, page);
    frame.appendChild(page);
    if (page.classList.contains('psych')) {
      var box = page.querySelector('.status-box');
      if (box) {
        box.setAttribute('role', 'button');
        box.setAttribute('tabindex', '0');
        box.setAttribute('aria-label', 'עריכת תיאור מצב');
        box.title = 'לחיצה לעריכת תיאור המצב';
      }
    }
    if (sheetObserver) sheetObserver.observe(page);
  });
  fitSheets();
}

function fitSheets() {
  if (fittingSheets) return;
  fittingSheets = true;
  try {
    var available = document.documentElement.clientWidth || window.innerWidth;
    var mobile = available <= 820;
    var sheetArea = window.getComputedStyle(app);
    var safeLeft = parseFloat(sheetArea.paddingLeft) || 0;
    var safeRight = parseFloat(sheetArea.paddingRight) || 0;

    Array.prototype.forEach.call(app.querySelectorAll('.sheet-frame'), function (frame) {
      var page = frame.querySelector(':scope > .page');
      if (!page) return;
      var mobileEdit = mobile && page.classList.contains('editing');
      var mobileView = mobile && !page.classList.contains('editing');
      frame.classList.toggle('mobile-edit', mobileEdit);
      frame.classList.toggle('mobile-view', mobileView);
      if (mobileEdit || mobileView) {
        page.style.removeProperty('transform');
        frame.style.removeProperty('width');
        frame.style.removeProperty('height');
        return;
      }
      var side = mobile ? 6 : 16;
      var scale = Math.min(1, (available - side * 2 - safeLeft - safeRight) / page.offsetWidth);
      page.style.transform = 'scale(' + scale + ')';
      frame.style.width = (page.offsetWidth * scale) + 'px';
      frame.style.height = (page.offsetHeight * scale) + 'px';
    });
  } finally {
    fittingSheets = false;
  }
}
window.addEventListener('resize', fitSheets);
window.addEventListener('orientationchange', function () { fitSheets(); setTimeout(fitSheets, 250); });
if (window.visualViewport) window.visualViewport.addEventListener('resize', fitSheets);
if (document.fonts) {
  if (document.fonts.ready) document.fonts.ready.then(fitSheets);
  if (document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', fitSheets);
}
app.addEventListener('load', fitSheets, true);
app.addEventListener('input', function () { fitSheets(); });

// Edit the psychiatrist-form description in a full-size dialog, while the sheet
// itself shows the description exactly as it will print.
function openDescriptionEditor(box) {
  if (document.querySelector('.description-dialog')) return;
  var page = box.closest('.psych');
  var source = page.querySelector('textarea[data-psych-desc]');
  if (!source) return;
  var id = source.getAttribute('data-psych-desc');
  var nameEl = page.querySelector('[data-rf="name"]');
  var overlay = document.createElement('div');
  overlay.className = 'description-dialog noprint';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'תיאור מצב');
  overlay.innerHTML = '<div class="description-panel"><label for="description-dialog-text">' + esc((nameEl ? nameEl.textContent + ' - ' : '') + 'תיאור מצב') + '</label>' +
    '<textarea id="description-dialog-text" class="status-textarea" dir="rtl" rows="6" data-psych-desc="' + esc(id) + '"></textarea>' +
    '<p class="psych-help">התיאור מודפס בטופס ואינו נשמר בגיליון.</p>' +
    '<button type="button" class="btn primary">סיום</button></div>';
  document.body.appendChild(overlay);
  var area = overlay.querySelector('textarea');
  area.value = psychDescriptions[id] || '';
  function sync() {
    source.value = area.value;
    page.querySelector('.status-text').innerHTML = statusPrintText(area.value);
    psychDescriptions[id] = area.value;
    fitSheets();
  }
  function close() {
    sync();
    overlay.remove();
    box.focus({ preventScroll: true });
    fitSheets();
  }
  area.addEventListener('input', sync);
  overlay.querySelector('button').addEventListener('click', close);
  overlay.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  area.focus();
}
app.addEventListener('click', function (e) {
  var box = e.target.closest('.psych .status-box');
  if (box) openDescriptionEditor(box);
});
app.addEventListener('keydown', function (e) {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.psych .status-box')) {
    e.preventDefault();
    openDescriptionEditor(e.target);
  }
});

// ------------------------------------------------------------ add resident
function addResidentHouseSnapshot(hid) {
  var h = house(hid);
  return h ? h.residents.map(function (r) { return String(r.id); }).sort().join('|') : '';
}

function openAddResident() {
  if (!S.canEdit || S.view !== 'house' || document.getElementById('add-resident-dialog')) return;
  var h = house(S.houseId);
  if (!h) return;
  var hid = h.id;
  var snapshot = addResidentHouseSnapshot(hid);
  var requestId = 'r' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  var duplicateKey = '';
  var saving = false;
  var overlay = document.createElement('div');
  overlay.id = 'add-resident-dialog';
  overlay.className = 'add-resident-dialog noprint';
  overlay.innerHTML =
    '<form class="add-resident-panel" role="dialog" aria-modal="true" aria-labelledby="add-resident-title" novalidate>' +
    '<h2 id="add-resident-title">הוספת דייר - ' + esc(h.name) + '</h2>' +
    '<label for="new-res-name">שם (חובה)</label><input id="new-res-name" name="name" type="text" maxlength="200" required autocomplete="off">' +
    '<label for="new-res-id">ת.ז. (חובה, 9 ספרות)</label><input id="new-res-id" name="idNumber" type="text" inputmode="numeric" maxlength="9" pattern="[0-9]{9}" dir="ltr" required autocomplete="off">' +
    '<div id="new-res-duplicate" class="add-resident-warning" hidden role="alert"></div>' +
    '<label for="new-res-birth">ת.לידה</label><input id="new-res-birth" name="birthDate" type="date" value="">' +
    '<label for="new-res-date">תאריך</label><input id="new-res-date" name="date" type="date" value="">' +
    '<label for="new-res-health">קופת חולים</label>' + healthFundControls({ healthFund: '' }).replace('<select ', '<select id="new-res-health" ') +
    '<div id="new-res-error" class="add-resident-error" hidden role="alert"></div>' +
    '<div class="add-resident-actions"><button type="submit" class="btn primary" id="new-res-save">שמירה והמשך להוספת תרופות</button>' +
    '<button type="button" class="btn" id="new-res-cancel">ביטול</button></div></form>';
  document.body.appendChild(overlay);
  var form = overlay.querySelector('form');
  var nameEl = overlay.querySelector('#new-res-name');
  var idEl = overlay.querySelector('#new-res-id');
  var warning = overlay.querySelector('#new-res-duplicate');
  var errorEl = overlay.querySelector('#new-res-error');
  var saveBtn = overlay.querySelector('#new-res-save');
  var cancelBtn = overlay.querySelector('#new-res-cancel');
  var healthControls = overlay.querySelector('.health-fund-controls');
  healthControls.querySelector('[data-health-select]').addEventListener('change', function () { updateHealthFundControl(healthControls); });

  function setBusy(b) {
    saving = b;
    Array.prototype.forEach.call(form.querySelectorAll('input,select,button'), function (el) { el.disabled = b; });
  }
  function close() { if (!saving) overlay.remove(); }
  function showError(message) { errorEl.textContent = message; errorEl.hidden = !message; }
  function showDuplicates(list) {
    if (!list.length) { warning.hidden = true; warning.innerHTML = ''; saveBtn.textContent = 'שמירה והמשך להוספת תרופות'; return; }
    warning.innerHTML = '<strong>אזהרה: תעודת הזהות כבר קיימת במערכת.</strong>' +
      list.map(function (d) { return '<div>' + esc(d.name) + ' - ' + esc(d.house) + (d.removed ? ' (הוסר)' : '') + '</div>'; }).join('') +
      '<div>בדקו את מספר הזהות. לחיצה על "הוספה למרות הכפילות" תוסיף דייר נוסף.</div>';
    warning.hidden = false;
    saveBtn.textContent = 'הוספה למרות הכפילות';
  }
  function showServerDuplicates(res) {
    showDuplicates(res.duplicates);
    duplicateKey = res.duplicateKey;
  }
  idEl.addEventListener('input', function () {
    duplicateKey = '';
    var id = idEl.value.trim();
    var found = [];
    if (/^[0-9]{9}$/.test(id)) {
      houses().forEach(function (hh) {
        hh.residents.forEach(function (r) {
          var existing = String(r.idNumber || '').trim();
          if (existing === id || existing.replace(/[^0-9]/g, '') === id)
            found.push({ id: r.id, name: r.name, house: hh.name, removed: r.removed });
        });
      });
    }
    showDuplicates(found);
    if (found.length) duplicateKey = found.map(function (d) { return d.id; }).sort().join('|');
  });

  function formatDate(input, shortYear) {
    var v = input.value;
    if (!v) return '';
    var p = v.split('-');
    return p[2] + '/' + p[1] + '/' + (shortYear ? p[0].slice(-2) : p[0]);
  }
  cancelBtn.addEventListener('click', close);
  overlay.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); close(); } });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (saving) return;
    showError('');
    var name = nameEl.value.trim(), id = idEl.value.trim();
    if (!name) { showError('יש להזין שם דייר.'); nameEl.focus(); return; }
    if (!/^[0-9]{9}$/.test(id)) { showError('ת.ז. חייבת להכיל 9 ספרות.'); idEl.focus(); return; }
    var birth = overlay.querySelector('#new-res-birth'), date = overlay.querySelector('#new-res-date');
    if (!birth.validity.valid || !date.validity.valid ||
        (birth.value && !/^\d{4}-\d{2}-\d{2}$/.test(birth.value)) ||
        (date.value && !/^\d{4}-\d{2}-\d{2}$/.test(date.value))) {
      showError('התאריך שהוזן אינו תקין.'); return;
    }
    if (healthFundInvalid(healthControls)) {
      showError('יש להזין את שם קופת החולים.');
      healthControls.querySelector('[data-health-other]').focus();
      return;
    }
    var payload = {
      houseId: hid, name: name, idNumber: id,
      healthFund: readHealthFund(healthControls),
      birthDate: formatDate(birth, false), date: formatDate(date, true),
      requestId: requestId, houseSnapshot: snapshot, duplicateKey: duplicateKey
    };
    setBusy(true);
    call('apiAddResident', payload).then(function (res) {
      setBusy(false);
      if (!res.ok) {
        if (res.error === 'denied') { overlay.remove(); denied(); return; }
        if (res.error === 'duplicate') {
          showServerDuplicates(res);
          showError('הדייר עדיין לא נוסף. יש לבדוק את אזהרת הכפילות.');
          return;
        }
        if (res.error === 'conflict' && res.houses) {
          S.data.houses = res.houses;
          snapshot = addResidentHouseSnapshot(hid);
          showError(res.message);
          return;
        }
        showError(res.error === 'busy' ? 'מישהו אחר שומר כרגע. נסו שוב בעוד רגע.' :
          'השמירה נכשלה: ' + (res.message || res.error));
        return;
      }
      S.data.houses = res.houses;
      S.data.loadedAt = res.loadedAt || S.data.loadedAt;
      overlay.remove();
      S.houseId = res.houseId;
      S.residentId = res.residentId;
      S.view = 'resident';
      startEdit();
      toast('הדייר נוסף');
    }).catch(function (e) {
      setBusy(false);
      showError('השמירה נכשלה: ' + String(e && e.message || e));
    });
  });
  nameEl.focus();
}

// ------------------------------------------------------------ editing
function startEdit() {
  var r = resident(S.houseId, S.residentId);
  S.draft = clone(r);
  S.baseVersion = r.version;
  S.editing = true; S.dirty = false; S.showRemoved = false;
  render();
}
function findMed(k) { return S.draft.medications.filter(function (m) { return (m.id || m.tmp) === k; })[0]; }
function findNote(k) { return allNotes(S.draft).filter(function (n) { return (n.id || n.tmp) === k; })[0]; }
function markDirty() { S.dirty = true; var b = document.querySelector('[data-act="save"]'); if (b) b.disabled = false; var s = document.querySelector('.status'); if (s) { s.textContent = 'יש שינויים שלא נשמרו'; s.className = 'status dirty'; } }
var tmpSeq = 0;

app.addEventListener('input', function (e) {
  if (!S.editing) return;
  var t = e.target;
  if (t.hasAttribute('contenteditable')) {
    var txt = t.innerText.replace(/\n$/, '');
    if (t.dataset.rf) S.draft[t.dataset.rf] = txt;
    else if (t.dataset.mid) { var m = findMed(t.dataset.mid); if (m) m[t.dataset.mf] = txt; }
    else if (t.dataset.nid) {
      var n = findNote(t.dataset.nid);
      if (n) n.text = txt;
      if (String(txt || '').trim()) t.removeAttribute('data-empty');
      else t.setAttribute('data-empty', '1');
    }
    markDirty();
  }
});
function syncHealthFundEdit(t, changedSelect) {
  if (!S.editing || !S.draft || !t || !t.closest) return;
  var container = t.closest('.health-fund-controls');
  if (!container) return;
  var sel = container.querySelector('[data-health-select]');
  if (changedSelect) updateHealthFundControl(container);
  S.draft._healthOther = sel.value === '__other__';
  S.draft.healthFund = readHealthFund(container);
  var printed = container.closest('.health-fund').querySelector('.health-fund-print');
  if (printed) printed.innerHTML = S.draft.healthFund ? '<bdi>' + esc(S.draft.healthFund) + '</bdi>' :
    '<span class="health-fund-blank" aria-label="מקום למילוי ידני">______________</span>';
  markDirty();
}
app.addEventListener('change', function (e) {
  if (e.target.matches && e.target.matches('[data-health-select]')) syncHealthFundEdit(e.target, true);
});
app.addEventListener('input', function (e) {
  if (e.target.matches && e.target.matches('[data-health-other]')) syncHealthFundEdit(e.target, false);
});
// paste as plain text only
app.addEventListener('paste', function (e) {
  var t = e.target;
  if (t.hasAttribute && t.hasAttribute('contenteditable')) {
    e.preventDefault();
    var text = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, text);
  }
});

function syncPsychForm() {
  var d = document.getElementById('psychDate'), p = document.getElementById('psychPrefix');
  if (d) S.psych.date = d.value;
  var tm = document.getElementById('psychTime');
  if (tm) S.psych.time = tm.value;
  if (p) S.psych.prefix = p.value;
  S.psych.ids = Array.prototype.map.call(document.querySelectorAll('.psychRes:checked'), function (c) { return c.value; });
}

app.addEventListener('click', function (e) {
  var b = e.target.closest('[data-act]');
  if (!b) return;
  var act = b.dataset.act, k = b.dataset.k;
  if (S.editing && b.tagName === 'INPUT' && b.type === 'checkbox' && act !== 'toggleRemoved') return;
  switch (act) {
    case 'showCardex': if (leaveOk()) { S.view = 'resident'; render(); } break;
    case 'showStock': if (!S.editing && leaveOk()) { S.view = 'stock'; stockDirty = false; render(); } break;
    case 'saveStock': saveStock(k); break;
    case 'showRx': if (!S.editing && leaveOk()) { S.view = 'rx'; rxDirty = false; render(); } break;
    case 'saveRx': saveRx(k); break;
    case 'alertStock': S.houseId = b.dataset.h; S.residentId = k; S.view = 'stock'; stockDirty = false; render(); break;
    case 'alertRx': S.houseId = b.dataset.h; S.residentId = k; S.view = 'rx'; rxDirty = false; render(); break;
    case 'alertResident': S.houseId = b.dataset.h; S.residentId = k; S.view = 'resident'; render(); break;
    case 'home': if (leaveOk()) { S.view = 'home'; render(); } break;
    case 'house': if (leaveOk()) { S.houseId = k; S.view = 'house'; render(); } break;
    case 'resident': S.residentId = k; S.view = 'resident'; render(); break;
    case 'reload': if (leaveOk()) reload(true); break;
    case 'signOut': signOut(); break;
    case 'edit': startEdit(); break;
    case 'cancelEdit': if (!S.dirty || confirm('לבטל את השינויים שלא נשמרו?')) { S.editing = false; S.draft = null; S.dirty = false; render(); } break;
    case 'save': save(); break;
    case 'addMed': {
      var meds = S.draft.medications;
      var last = meds.filter(function (m) { return !m.removed; }).slice(-1)[0];
      meds.push({ id: null, tmp: 't' + (++tmpSeq), order: maxOrder(meds) + 1, partOfDay: last ? last.partOfDay : '', time: last ? last.time : '', drug: '', dose: '', removed: false });
      S.dirty = true; render(); break;
    }
    case 'addSos': case 'addNote': {
      var all = allNotes(S.draft);
      var item = { id: null, tmp: 't' + (++tmpSeq), order: maxOrder(all) + 1, kind: act === 'addSos' ? 'sos' : 'note', text: '', removed: false };
      if (item.kind === 'sos') S.draft.sos.push(item); else S.draft.notes.push(item);
      S.dirty = true; render(); break;
    }
    case 'removeMed': findMed(k).removed = true; S.dirty = true; render(); break;
    case 'restoreMed': findMed(k).removed = false; S.dirty = true; render(); break;
    case 'removeNote': findNote(k).removed = true; S.dirty = true; render(); break;
    case 'restoreNote': findNote(k).removed = false; S.dirty = true; render(); break;
    case 'toggleKind': { var n = findNote(k); n.kind = n.kind === 'sos' ? 'note' : 'sos'; S.dirty = true; render(); break; }
    case 'toggleRemoved': S.showRemoved = b.checked; render(); break;
    case 'printResident': printDirect({ kind: 'resident', houseId: S.houseId, residentId: S.residentId }); break;
    case 'printHouse':
      var coverInput = document.getElementById('houseCover');
      printDirect({ kind: 'house', houseId: S.houseId, cover: !!(coverInput && coverInput.checked) }); break;
    case 'psychSetup': S.psych = S.psych && S.psych.houseId === S.houseId ? S.psych : { houseId: S.houseId, date: '', time: '', prefix: 'ביקור פסיכיאטר', ids: [] }; S.view = 'psychSetup'; render(); break;
    case 'psychAll': syncPsychForm(); S.psych.ids = house(S.houseId).residents.filter(function (r) { return !r.removed; }).map(function (r) { return r.id; }); render(); break;
    case 'psychNone': syncPsychForm(); S.psych.ids = []; render(); break;
    case 'psychMake':
      syncPsychForm();
      if (!S.psych.ids.length) { toast('לא נבחרו דיירים', true); break; }
      printDirect({ kind: 'psych', houseId: S.houseId, ids: S.psych.ids.slice() }); break;
    case 'shareResident': shareCurrentPdf('resident'); break;
    case 'sharePsych': shareCurrentPdf('psych'); break;
    case 'printAgain': if (S.print) printDirect(clone(S.print)); break;
    case 'closePrint':
      clearFallbackPrint();
      if (S.print) S.houseId = S.print.houseId;
      S.print = null;
      S.view = 'psychSetup';
      render();
      break;
    case 'addResident': openAddResident(); break;
    case 'log':
      if (!leaveOk()) break;
      call('apiLog', 300).then(function (res) { if (!res.ok) return denied(); app.innerHTML = renderLog(res.rows); decorateNavigation(true); }).catch(fail);
      break;
  }
});
app.addEventListener('change', function (e) {
  if (e.target.dataset && e.target.dataset.act === 'toggleRemoved') { S.showRemoved = e.target.checked; render(); }
  if (e.target.id === 'houseCover') { houseCovers[S.houseId] = e.target.checked; }
});

function maxOrder(list) { return list.reduce(function (a, x) { return Math.max(a, Number(x.order) || 0); }, 0); }
function leaveOk() {
  if (stockSaving) { toast('המלאי נשמר כעת. נסו שוב בעוד רגע.'); return false; }
  if (S.view === 'stock' && stockDirty && !confirm('יש שינויים במלאי שלא נשמרו. לצאת בלי לשמור?')) return false;
  if (S.view === 'rx' && rxDirty && !confirm('יש שינויים במרשמים שלא נשמרו. לצאת בלי לשמור?')) return false;
  stockDirty = false;
  if (S.editing && S.dirty && !confirm('יש שינויים שלא נשמרו. לצאת בלי לשמור?')) return false;
  S.editing = false; S.draft = null; S.dirty = false;
  return true;
}
window.addEventListener('beforeunload', function (e) { if (S.editing && S.dirty) { e.preventDefault(); e.returnValue = ''; } });

function save() {
  var d = S.draft;
  var healthControls = app.querySelector('.health-fund-controls');
  if (healthFundInvalid(healthControls)) {
    toast('יש להזין את שם קופת החולים.', true);
    healthControls.querySelector('[data-health-other]').focus();
    return;
  }
  var reasonEl = document.getElementById('reason');
  var payload = {
    residentId: d.id, baseVersion: S.baseVersion,
    resident: { date: d.date, name: d.name, birthDate: d.birthDate, idNumber: d.idNumber },
    meds: d.medications.map(function (m) { return { id: m.id, order: m.order, partOfDay: m.partOfDay, time: m.time, drug: m.drug, dose: m.dose, removed: !!m.removed }; }),
    notes: allNotes(d).map(function (n) { return { id: n.id, order: n.order, kind: n.kind, text: n.text, removed: !!n.removed }; }),
    reason: reasonEl ? reasonEl.value : ''
  };
  var originalResident = resident(S.houseId, d.id);
  var healthFund = String(d.healthFund || '').trim();
  if (originalResident && healthFund !== String(originalResident.healthFund || '').trim()) {
    payload.resident.healthFund = healthFund;
  }
  if (originalResident && String(d.receivedDate || '') !== String(originalResident.receivedDate || '')) {
    payload.resident.receivedDate = String(d.receivedDate || '');
  }
  var btn = document.querySelector('[data-act="save"]'); if (btn) btn.disabled = true;
  call('apiSave', payload).then(function (res) {
    if (!res.ok && res.error === 'conflict') {
      S.data.houses = res.houses;
      alert('מישהו אחר שמר שינוי אצל הדייר הזה בזמן שערכת. השינויים שלך לא נשמרו, כדי לא לדרוס את השינוי שלו.\nהעמוד יציג עכשיו את הגרסה העדכנית. אפשר לערוך שוב.');
      S.editing = false; S.draft = null; S.dirty = false; render();
      return;
    }
    if (!res.ok && res.error === 'denied') return denied();
    if (!res.ok && res.error === 'busy') { toast('מישהו אחר שומר כרגע. נסו שוב בעוד רגע.', true); if (btn) btn.disabled = false; return; }
    if (!res.ok) { toast('השמירה נכשלה: ' + (res.message || res.error), true); if (btn) btn.disabled = false; return; }
    S.data.houses = res.houses;
    S.editing = false; S.draft = null; S.dirty = false;
    toast(res.changed ? 'נשמר (' + res.changed + ' שינויים נרשמו ביומן)' : 'לא היו שינויים לשמירה');
    render();
  }).catch(fail);
}

function sessionEnded(res) {
  return !!(res && !res.ok && (res.reason === 'expired' || res.reason === 'revoked' || res.reason === 'no_access' ||
    res.reason === 'bad_signature' || res.reason === 'malformed_session'));
}
function screenHeaderHtml() {
  return '<div class="nav-banner noprint"><div class="nav-banner-inner"><div class="nav-logo"><img alt="" src="' + logo('ofek') + '"></div>' +
    '<div><div class="nav-banner-title">קרדקס תרופות</div><div class="nav-banner-sub">אופק בכפר</div></div></div></div>';
}
function denied(email) {
  S.data = null;
  if (LOCAL) {
    app.innerHTML = screenHeaderHtml() + '<div class="msg denied">אין לחשבון הזה הרשאה לקרדקס התרופות.<br>אם צריך גישה, יש לפנות למשה אלמליח.</div>';
    return;
  }
  clearToken();
  clearSession();
  renderSignIn('אין לחשבון ' + (email ? '(' + email + ') ' : '') + 'הרשאה לקרדקס התרופות. אם צריך גישה, יש לפנות למשה אלמליח.');
}
function fail(e) { toast('שגיאה: ' + (e && e.message || e), true); }

function reload(manual) {
  return call('apiRefresh').then(function (res) {
    if (!res.ok) { if (res.error === 'auth' || sessionEnded(res)) return; return denied(res.email); }
    S.data.houses = res.houses; S.data.loadedAt = res.loadedAt; S.canEdit = res.canEdit;
    S.data.signedFormsEnabled = !!res.signedFormsEnabled;
    S.data.autoCardexDateEnabled = !!res.autoCardexDateEnabled;
    S.data.signedStorageConfigured = !!res.signedStorageConfigured;
    if (manual) toast('רוענן');
    if (!(S.editing && S.dirty) && !S.editing) render();
  }).catch(function (e) { if (manual) fail(e); });
}

// auto refresh every 45 seconds, only when not editing
function autoRefreshAllowed() {
  return !!(S.data && !S.editing && !(S.view === 'stock' && (stockDirty || stockSaving)) && !(S.view === 'rx' && (rxDirty || rxSaving)) && !document.getElementById('add-resident-dialog') && !document.getElementById('signed-dialog') && S.view !== 'print' && S.view !== 'psychSetup');
}
setInterval(function () { if (!document.hidden && autoRefreshAllowed()) reload(false); }, 45000);
document.addEventListener('visibilitychange', function () { if (!document.hidden && autoRefreshAllowed()) reload(false); });

function bootstrapApp() {
  app.innerHTML = loadingUiHtml();
  call('apiBootstrap').then(function (res) {
    if (!res.ok) {
      if (sessionEnded(res)) return; // sign-in screen with the reason is already shown
      if (res.error === 'auth') return renderSignIn();
      return denied(res.email);
    }
    S.data = res; S.email = res.email || ''; S.canEdit = res.canEdit !== false;
    preloadPrintAssetsOnce();
    if (window.LOCAL_START) window.LOCAL_START(S, render);
    render();
  }).catch(function (e) {
    if (LOCAL) {
      app.innerHTML = screenHeaderHtml() + '<div class="msg denied">שגיאה בטעינה: ' + esc(e && e.message || e) + '</div>';
    } else {
      renderSignIn('שגיאה בטעינת הנתונים: ' + (e && e.message || e));
    }
  });
}

if (LOCAL) {
  bootstrapApp();
} else {
  consumeHashToken();
  var hadStored = false;
  try { hadStored = !!localStorage.getItem(SESSION_KEY); } catch (e) {}
  var savedSession = getSession();
  if (savedSession) {
    bootstrapApp(); // straight into the app, no Google prompt
  } else if (getValidToken()) {
    scheduleTokenRefresh();
    bootstrapApp();
  } else if (hadStored) {
    renderSignIn(sessionEndMessage('expired'));
  } else {
    renderSignIn();
  }
}


// ------------------------------------------------------------ signed psychiatrist forms
var signedDialog = null;
var signedLists = Object.create(null);
var signedVisitRid = null; // resident whose signed-forms list was requested for the current visit
var signedUrls = [];

function signedEnabled() { return !!(S.data && S.data.signedFormsEnabled); }
function signedMobile() {
  return isIOS() || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
}
function signedToday() {
  var p = {};
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).forEach(function (x) { p[x.type] = x.value; });
  return p.year + '-' + p.month + '-' + p.day;
}
function signedEl(tag, text, cls) {
  var e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
function signedButton(text, fn, cls) {
  var b = signedEl('button', text, cls || 'btn');
  b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}
function signedUrl(blob) {
  var u = URL.createObjectURL(blob);
  signedUrls.push(u);
  return u;
}
function signedRevoke(u) {
  if (!u) return;
  URL.revokeObjectURL(u);
  signedUrls = signedUrls.filter(function (x) { return x !== u; });
}
function closeSignedDialog(force) {
  if (!signedDialog) return true;
  if (signedDialog.busy && !force) return false;
  var d = signedDialog;
  signedDialog = null;
  d.closed = true;
  var scanEditor = document.getElementById('scan-editor');
  if (scanEditor) scanEditor.remove();
  d.pages = [];
  d.file = null;
  d.overlay.remove();
  signedUrls.forEach(function (u) { URL.revokeObjectURL(u); });
  signedUrls = [];
  return true;
}
function clearSignedPrivate() {
  closeSignedDialog(true);
  signedLists = Object.create(null);
}
function signedOpenDialog(title) {
  closeSignedDialog(true);
  var overlay = signedEl('div', null, 'signed-overlay noprint');
  overlay.id = 'signed-dialog';
  overlay.setAttribute('dir', 'rtl');
  var panel = signedEl('div', null, 'signed-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', title);
  var head = signedEl('div', null, 'signed-head');
  head.appendChild(signedEl('h2', title));
  var close = signedButton('סגירה', function () {
    if (signedDialog && signedDialog.pages.length && !signedDialog.busy &&
        !confirm('לסגור בלי להעלות את הטופס?')) return;
    closeSignedDialog(false);
  });
  head.appendChild(close);
  panel.appendChild(head);
  var body = signedEl('div', null);
  panel.appendChild(body);
  var status = signedEl('div', null, 'signed-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  panel.appendChild(status);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  signedDialog = { overlay: overlay, panel: panel, body: body, status: status, close: close,
                   pages: [], busy: false, closed: false, file: null };
  close.focus();
  return signedDialog;
}
function signedAlive(d) { return signedDialog === d && !d.closed; }
function signedMessage(res) {
  if (!res) return 'לא התקבלה תשובה מהשרת.';
  if (res.error === 'unknown_action') return 'השרת עדיין לא עודכן לתמיכה בטפסים חתומים.';
  if (res.error === 'denied') return 'אין הרשאה לפעולה זו.';
  if (res.error === 'busy') return 'המערכת עסוקה. נסו שוב בעוד רגע.';
  if (res.error === 'auth') return 'יש להתחבר מחדש.';
  return res.message || ('הפעולה נכשלה: ' + (res.error || ''));
}
function signedSetStatus(d, text, error) {
  if (!signedAlive(d)) return;
  d.status.textContent = text || '';
  d.status.className = 'signed-status' + (error ? ' signed-error' : '');
}

function signedScanUnavailable(button) {
  if (S.data && S.data.signedStorageConfigured) return false;
  button.textContent = 'שמירת טפסים עוד לא הוגדרה';
  return true;
}
function signedConfigureButton(button) {
  if (!(S.data && S.data.signedStorageConfigured)) button.textContent = 'שמירת טפסים עוד לא הוגדרה';
  return button;
}
function signedScanButton(hid, rid, date) {
  var button = signedButton('סריקת טופס חתום', function () {
    if (signedScanUnavailable(button)) return;
    var resolvedDate = date;
    if (S.view === 'psychSetup') {
      var input = document.getElementById('psychDate');
      if (input && input.value) resolvedDate = input.value;
      if (!rid) {
        var selected = Array.prototype.map.call(document.querySelectorAll('.psychRes:checked'), function (c) { return c.value; });
        if (selected.length === 1) { openSignedScan(hid, selected[0], resolvedDate); return; }
        signedChooseResident(hid, selected.length ? selected : null, resolvedDate);
        return;
      }
    }
    if (rid) openSignedScan(hid, rid, resolvedDate);
    else signedChooseResident(hid, null, resolvedDate);
  }, 'btn signed-scan');
  return signedConfigureButton(button);
}
function signedChooseResident(hid, allowed, date) {
  var h = house(hid);
  if (!h) return;
  var d = signedOpenDialog('סריקת טופס חתום — בחירת דייר');
  var label = signedEl('label', 'דייר');
  var select = signedEl('select', null, 'signed-select');
  select.id = 'signed-resident-select';
  label.htmlFor = select.id;
  var empty = signedEl('option', 'בחרו דייר');
  empty.value = '';
  select.appendChild(empty);
  h.residents.filter(function (r) { return !r.removed && (!allowed || allowed.indexOf(r.id) >= 0); }).forEach(function (r) {
    var o = signedEl('option', r.name);
    o.value = r.id;
    select.appendChild(o);
  });
  d.body.appendChild(label);
  d.body.appendChild(select);
  d.body.appendChild(signedButton('המשך', function () {
    if (!select.value) { signedSetStatus(d, 'בחרו דייר.', true); return; }
    openSignedScan(hid, select.value, date);
  }, 'btn primary'));
}

function signedBlobData(blob) {
  return new Promise(function (resolve, reject) {
    var reader = new FileReader();
    reader.onload = function () { resolve(String(reader.result)); };
    reader.onerror = function () { reject(new Error('לא ניתן לקרוא את הקובץ.')); };
    reader.readAsDataURL(blob);
  });
}
function signedLoadImage(url) {
  return new Promise(function (resolve, reject) {
    var img = new Image();
    img.onload = function () { resolve(img); };
    img.onerror = function () { reject(new Error('לא ניתן לקרוא את התמונה. נסו לצלם שוב או לבחור תמונת JPG או PNG.')); };
    img.src = url;
  });
}
async function signedKind(file) {
  var head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  var magic = String.fromCharCode.apply(null, Array.from(head));
  if (magic === '%PDF-') return 'pdf';
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) throw new Error('קובץ ה-PDF אינו תקין.');
  if (/^image\//.test(file.type || '') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name || '')) return 'image';
  throw new Error('ניתן לבחור תמונות או קובץ PDF בלבד.');
}
function signedCanvasBlob(canvas, quality) {
  return new Promise(function (resolve, reject) {
    canvas.toBlob(function (b) {
      if (b) resolve(b); else reject(new Error('לא ניתן ליצור את קובץ ה-PDF.'));
    }, 'image/jpeg', quality);
  });
}
function signedIsRgbJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  for (var i = 2; i + 9 < bytes.length;) {
    if (bytes[i] !== 0xff) return false;
    var marker = bytes[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) return bytes[i + 9] === 3;
    if (marker === 0xda || marker === 0xd9) return false;
    var len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (len < 2) return false;
    i += 2 + len;
  }
  return false;
}
async function signedMakePdf(pages) {
  await loadPdfScript();
  var limit = 4800000;
  if (pages.length === 1 && pages[0].pdf) {
    if (pages[0].file.size > 5 * 1024 * 1024) throw new Error('קובץ ה-PDF גדול מ-5MB. בחרו קובץ קטן יותר או צלמו את העמודים.');
    return pages[0].file;
  }
  // Keep the original high-quality scan unless the upload limit requires compression.
  // 1756 px on the long side of A4 is just over 150 DPI.
  var levels = [[3000, .85], [3000, .78], [3000, .70], [2500, .75], [2339, .70], [2100, .68], [1900, .68], [1756, .68], [1756, .58], [1756, .50]];
  for (var l = 0; l < levels.length; l++) {
    var output = [], total = 0;
    for (var i = 0; i < pages.length; i++) {
      var img = await signedLoadImage(pages[i].url);
      var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
      if (!iw || !ih) throw new Error('לא ניתן לקרוא את התמונה.');
      var target = levels[l][0];
      var bytes, width, height, box;
      var canvas = null;
      try {
        if (l === 0 && pages[i].scanned && pages[i].file && pages[i].file.type === 'image/jpeg') {
          var original = new Uint8Array(await pages[i].file.arrayBuffer());
          if (signedIsRgbJpeg(original)) {
            bytes = original; width = iw; height = ih;
          }
        }
        if (!bytes) {
          // Fill a portrait PDF canvas only as needed; preserve the image's own placement.
          var aspect = iw / ih;
          var maxLong = target;
          var ratio = Math.min(1, maxLong / Math.max(iw, ih));
          width = Math.max(1, Math.round(iw * ratio));
          height = Math.max(1, Math.round(ih * ratio));
          canvas = document.createElement('canvas');
          canvas.width = width; canvas.height = height;
          var c = canvas.getContext('2d');
          c.fillStyle = '#fff';
          c.fillRect(0, 0, width, height);
          c.imageSmoothingEnabled = true;
          c.imageSmoothingQuality = 'high';
          c.drawImage(img, 0, 0, width, height);
          var jpeg = await signedCanvasBlob(canvas, levels[l][1]);
          bytes = new Uint8Array(await jpeg.arrayBuffer());
        }
        var pw = 595.2756, ph = 841.8898;
        var fit = Math.min(pw / iw, ph / ih);
        // Correct tiny rounding differences between the rendered page and A4.
        if (Math.abs((iw / ih) / (pw / ph) - 1) < 0.003) box = [pw, ph, 0, 0];
        else box = [iw * fit, ih * fit, (pw - iw * fit) / 2, (ph - ih * fit) / 2];
        output.push({ width: width, height: height, bytes: bytes, text: [], box: box });
        total += bytes.length;
      } finally {
        if (canvas) { canvas.width = 0; canvas.height = 0; }
      }
      if (total > limit) break;
    }
    if (output.length === pages.length && total <= limit) {
      var pdf = window.OFEK_PDF.fromImages(output, 'ביקור פסיכיאטר חתום');
      if (pdf.size <= limit) return pdf;
    }
  }
  throw new Error('הקובץ גדול מדי גם לאחר דחיסה. העלו פחות עמודים בכל פעם.');
}

var pdfScriptPromise = null;
function loadPdfScript() {
  if (window.OFEK_PDF) return Promise.resolve(window.OFEK_PDF);
  if (pdfScriptPromise) return pdfScriptPromise;
  pdfScriptPromise = new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = './pdf.js?v=13';
    s.async = true;
    s.onload = function () { window.OFEK_PDF ? resolve(window.OFEK_PDF) : reject(new Error('רכיב ההדפסה לא נטען')); };
    s.onerror = function () { pdfScriptPromise = null; reject(new Error('רכיב ההדפסה לא נטען')); };
    document.head.appendChild(s);
  });
  return pdfScriptPromise;
}

var scanScriptPromise = null;
function loadScanScript() {
  if (window.OFEK_SCAN) return Promise.resolve(window.OFEK_SCAN);
  if (scanScriptPromise) return scanScriptPromise;
  scanScriptPromise = new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = './scan.js?v=13';
    s.async = true;
    s.onload = function () { window.OFEK_SCAN ? resolve(window.OFEK_SCAN) : reject(new Error('רכיב הסריקה לא נטען.')); };
    s.onerror = function () { scanScriptPromise = null; reject(new Error('לא ניתן לטעון את רכיב הסריקה. בדקו את החיבור לאינטרנט.')); };
    document.head.appendChild(s);
  });
  return scanScriptPromise;
}

function openSignedScan(hid, rid, initialDate) {
  if (!S.data || !S.data.signedStorageConfigured) { toast('שמירת טפסים עוד לא הוגדרה'); return; }
  var r = resident(hid, rid);
  if (!r || r.removed || !S.canEdit || !signedEnabled()) return;
  var d = signedOpenDialog('סריקת טופס חתום — ' + r.name);
  var label = signedEl('label', 'תאריך הביקור', 'signed-label');
  var date = signedEl('input', null, 'signed-date');
  date.type = 'date';
  date.id = 'signed-visit-date';
  date.required = true;
  date.value = /^\d{4}-\d{2}-\d{2}$/.test(initialDate || '') ? initialDate : signedToday();
  label.htmlFor = date.id;
  d.body.appendChild(label);
  d.body.appendChild(date);

  var mobile = signedMobile();
  var camera = signedEl('input');
  camera.type = 'file';
  camera.accept = 'image/*,application/pdf';
  camera.setAttribute('capture', 'environment');
  camera.hidden = true;
  camera.id = 'signed-camera';
  var picker = signedEl('input');
  picker.type = 'file';
  picker.accept = 'image/*,application/pdf';
  picker.multiple = true;
  picker.hidden = true;
  picker.id = 'signed-picker';
  d.body.appendChild(camera);
  d.body.appendChild(picker);

  var target = -1;
  var controls = signedEl('div', null, 'signed-actions');
  var list = signedEl('div', null, 'signed-pages');
  var add = signedButton(mobile ? 'צילום עמוד' : 'הוספת עמוד', function () {
    target = -1;
    if (mobile) camera.click(); else picker.click();
  });
  var choose = signedButton('בחירת תמונה או PDF קיימים', function () { target = -1; picker.click(); });
  controls.appendChild(add);
  controls.appendChild(choose);
  d.body.appendChild(controls);
  var pageCount = signedEl('div', null, 'signed-page-count');
  pageCount.setAttribute('role', 'status');
  pageCount.setAttribute('aria-live', 'polite');
  d.body.appendChild(pageCount);
  d.body.appendChild(list);
  var upload = signedButton('סיום והעלאה', function () { submit(); }, 'btn primary signed-upload');
  d.body.appendChild(upload);

  var pending = null;
  var pagesRemoved = false;
  function resetPending() { pending = null; }

  function renderPages() {
    if (!signedAlive(d)) return;
    list.textContent = '';
    var countText = d.pages.some(function (p) { return p.pdf; }) ?
      'מספר קבצים: ' + d.pages.length : 'מספר דפים: ' + d.pages.length;
    if (pageCount.textContent !== countText) pageCount.textContent = countText;
    pageCount.hidden = !d.pages.length && !pagesRemoved;
    d.pages.forEach(function (p, i) {
      var row = signedEl('div', null, 'signed-page');
      row.appendChild(signedEl('div', p.pdf ? 'PDF — ' + p.file.name : 'עמוד ' + (i + 1)));
      if (!p.pdf) {
        var img = signedEl('img');
        img.src = p.url;
        img.alt = 'עמוד ' + (i + 1);
        row.appendChild(img);
      }
      var actions = signedEl('div', null, 'signed-actions');
      if (p.scanned && p.source) {
        actions.appendChild(signedButton('עריכת סריקה', function () {
          if (d.busy) return;
          editScanned(i);
        }, 'btn small signed-edit'));
      }
      var retake = signedButton(p.pdf ? 'החלפת קובץ' : (mobile ? 'צילום מחדש' : 'החלפת עמוד'), function () {
        target = i;
        if (mobile && !p.pdf) camera.click(); else picker.click();
      }, 'btn small signed-retake');
      actions.appendChild(retake);
      if (mobile && !p.pdf) {
        actions.appendChild(signedButton('החלפה מקובץ', function () { target = i; picker.click(); }, 'btn small'));
      }
      var removeLabel = p.pdf ? 'הסר קובץ' : 'הסר דף';
      var remove = signedButton(removeLabel, function () {
        if (!signedAlive(d) || d.busy || scanRunning) return;
        var current = d.pages.indexOf(p);
        if (current < 0) return;
        var question = p.pdf ? 'להסיר את קובץ ה-PDF?' : 'להסיר את דף ' + (current + 1) + '?';
        if (!window.confirm(question)) return;
        if (!signedAlive(d) || d.busy || scanRunning) return;
        current = d.pages.indexOf(p);
        if (current < 0) return;
        signedRevoke(p.url);
        d.pages.splice(current, 1);
        // Any previously selected replacement index may now refer to another page.
        target = -1;
        retakeTarget = -1;
        pagesRemoved = true;
        resetPending();
        signedSetStatus(d, '');
        renderPages();
      }, 'btn small warn signed-remove');
      remove.setAttribute('aria-label', p.pdf ? 'הסר קובץ PDF' : 'הסר דף ' + (i + 1));
      actions.appendChild(remove);
      row.appendChild(actions);
      if (!p.pdf && d.pages.length > 1) {
        row.dataset.index = String(i);
        enableReorder(row, i);
      }
      list.appendChild(row);
    });
    if (d.pages.length > 1 && !d.pages.some(function (p) { return p.pdf; })) {
      list.appendChild(signedEl('div', 'לשינוי סדר העמודים: לחצו לחיצה ארוכה על עמוד וגררו אותו.', 'signed-reorder-hint'));
    }
    add.textContent = d.pages.length ? (mobile ? 'הוספת עמוד (צילום)' : 'הוספת עמוד') : (mobile ? 'צילום עמוד' : 'הוספת עמוד');
    if (!mobile && !d.pages.length) add.textContent = 'בחירת קבצים';
    choose.hidden = !mobile && !d.pages.length;
    setBusy(d.busy);
  }

  function setBusy(b) {
    d.busy = b;
    d.overlay.querySelectorAll('button, input, select').forEach(function (el) { el.disabled = b; });
    upload.disabled = b || !d.pages.length;
  }

  // ---- document scanning
  var scanQueue = [];
  var scanReplace = -1;
  var scanRunning = false;

  function pageCountAfter() {
    return d.pages.length + (scanReplace >= 0 ? 0 : scanQueue.length);
  }

  async function editScanned(i) {
    var p = d.pages[i];
    if (!p || !p.source) return;
    setBusy(true);
    try {
      var scan = await loadScanScript();
      if (!signedAlive(d)) return;
      setBusy(false);
      await scan.editPage({
        blob: p.source,
        label: 'עריכת סריקה — עמוד ' + (i + 1),
        mobile: mobile,
        onDone: function (page) {
          if (!signedAlive(d)) { URL.revokeObjectURL(page.url); return; }
          signedRevoke(p.url);
          d.pages[i] = { file: page.blob, pdf: false, url: page.url, scanned: true, source: p.source };
          signedUrls.push(page.url);
          resetPending();
          renderPages();
        }
      });
    } catch (e) {
      signedSetStatus(d, e && e.message || String(e), true);
    } finally {
      if (signedAlive(d)) { setBusy(false); renderPages(); }
    }
  }

  async function runScanQueue() {
    if (scanRunning) return;
    scanRunning = true;
    try {
      var scan;
      try {
        scan = await loadScanScript();
      } catch (e) {
        scanQueue = [];
        signedSetStatus(d, e && e.message || String(e), true);
        return;
      }
      while (scanQueue.length && signedAlive(d)) {
        var src = scanQueue.shift();
        var replace = scanReplace;
        var position = replace >= 0 ? replace : d.pages.length;
        setBusy(false);
        var outcome = await new Promise(function (resolve) {
          scan.editPage({
            blob: src,
            label: 'סריקת עמוד ' + (position + 1),
            mobile: mobile,
            onDone: function (page) {
              if (!signedAlive(d)) { URL.revokeObjectURL(page.url); resolve('done'); return; }
              var item = { file: page.blob, pdf: false, url: page.url, scanned: true, source: src };
              signedUrls.push(page.url);
              if (replace >= 0 && replace < d.pages.length) {
                signedRevoke(d.pages[replace].url);
                d.pages[replace] = item;
              } else {
                d.pages.push(item);
              }
              resetPending();
              resolve('done');
            },
            onRetake: function () { resolve('retake'); },
            onCancel: function () { resolve('cancel'); }
          });
        });
        if (!signedAlive(d)) return;
        if (replace >= 0) scanReplace = -1;
        if (outcome === 'retake') {
          scanReplace = replace >= 0 ? replace : -1;
          scanQueue = [];
          retakeTarget = replace;
          if (mobile) camera.click(); else picker.click();
          renderPages();
          return;
        }
        if (outcome === 'cancel') {
          scanQueue = [];
          renderPages();
          return;
        }
        signedSetStatus(d, '');
        renderPages();
      }
    } finally {
      scanRunning = false;
      if (signedAlive(d)) { setBusy(false); renderPages(); }
    }
  }
  var retakeTarget = -1;

  // ---- reorder by long press + drag
  function enableReorder(row, index) {
    var timer = null, dragging = false, startX = 0, startY = 0, pointerId = null, lastOver = null;
    function clearTimer() { if (timer) { clearTimeout(timer); timer = null; } }
    row.addEventListener('pointerdown', function (ev) {
      if (d.busy || ev.target.closest('button')) return;
      startX = ev.clientX; startY = ev.clientY; pointerId = ev.pointerId;
      clearTimer();
      timer = setTimeout(function () {
        dragging = true;
        row.classList.add('signed-dragging');
        try { row.setPointerCapture(pointerId); } catch (e) {}
      }, 350);
    });
    row.addEventListener('pointermove', function (ev) {
      if (!dragging) {
        if (timer && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 10) clearTimer();
        return;
      }
      ev.preventDefault();
      var el = document.elementFromPoint(ev.clientX, ev.clientY);
      var over = el && el.closest ? el.closest('.signed-page') : null;
      list.querySelectorAll('.signed-drop').forEach(function (x) { x.classList.remove('signed-drop'); });
      if (over && over !== row) { over.classList.add('signed-drop'); lastOver = over; }
      else if (!over || over === row) lastOver = null;
    });
    function finish(ev) {
      clearTimer();
      if (!dragging) return;
      dragging = false;
      row.classList.remove('signed-dragging');
      var el = document.elementFromPoint(ev.clientX, ev.clientY);
      var over = el && el.closest ? el.closest('.signed-page') : null;
      if ((!over || !list.contains(over)) && lastOver && list.contains(lastOver)) over = lastOver;
      lastOver = null;
      list.querySelectorAll('.signed-drop').forEach(function (x) { x.classList.remove('signed-drop'); });
      try { row.releasePointerCapture(ev.pointerId); } catch (e) {}
      if (!over || over === row || over.dataset.index == null) return;
      var to = Number(over.dataset.index);
      var from = index;
      if (to === from || !(to >= 0 && to < d.pages.length)) return;
      var moved = d.pages.splice(from, 1)[0];
      d.pages.splice(to, 0, moved);
      resetPending();
      renderPages();
    }
    row.addEventListener('pointerup', finish);
    row.addEventListener('pointercancel', function () { clearTimer(); dragging = false; row.classList.remove('signed-dragging'); });
  }

  async function receive(input) {
    var files = Array.prototype.slice.call(input.files || []);
    input.value = '';
    if (!files.length || !signedAlive(d)) return;
    var replace = target;
    target = -1;
    if (retakeTarget !== -1 && replace < 0) { replace = retakeTarget; }
    retakeTarget = -1;
    setBusy(true);
    var added = [];
    try {
      if (replace >= 0 && files.length !== 1) throw new Error('להחלפת עמוד יש לבחור קובץ אחד.');
      var next = d.pages.slice();
      if (replace >= 0) next.splice(replace, 1);
      var images = [];
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        if (f.size > 40 * 1024 * 1024) throw new Error('הקובץ שנבחר גדול מדי.');
        var kind = await signedKind(f);
        if (!signedAlive(d)) throw new Error('החלון נסגר.');
        if (kind === 'pdf') {
          if (f.size > 5 * 1024 * 1024) throw new Error('קובץ ה-PDF גדול מ-5MB. בחרו קובץ קטן יותר או צלמו את העמודים.');
          added.push({ file: f, pdf: true, url: null });
        } else {
          images.push(f);
        }
      }
      if (added.length) {
        next = next.concat(added);
        if (next.some(function (p) { return p.pdf; }) && (next.length > 1 || images.length)) {
          throw new Error('ניתן להעלות קובץ PDF אחד בלבד, או מספר תמונות. הסירו את העמודים הקיימים כדי להחליף את סוג הקובץ.');
        }
        if (replace >= 0) signedRevoke(d.pages[replace].url);
        d.pages = next;
        resetPending();
        signedSetStatus(d, '');
        return;
      }
      if (d.pages.some(function (p) { return p.pdf; })) {
        throw new Error('ניתן להעלות קובץ PDF אחד בלבד, או מספר תמונות. הסירו את העמודים הקיימים כדי להחליף את סוג הקובץ.');
      }
      if (d.pages.length - (replace >= 0 ? 1 : 0) + images.length > 20) throw new Error('ניתן להעלות עד 20 עמודים בכל טופס.');
      signedSetStatus(d, 'פותח את הסריקה…');
      scanReplace = replace;
      scanQueue = images;
      setBusy(false);
      await runScanQueue();
    } catch (e) {
      added.forEach(function (p) { signedRevoke(p.url); });
      signedSetStatus(d, e && e.message || String(e), true);
    } finally {
      if (signedAlive(d) && !scanRunning) { setBusy(false); renderPages(); }
    }
  }
  camera.addEventListener('change', function () { receive(camera); });
  picker.addEventListener('change', function () { receive(picker); });
  date.addEventListener('change', resetPending);

  async function submit() {
    if (!signedAlive(d) || d.busy || !d.pages.length) return;
    if (!date.value || !date.validity.valid) { signedSetStatus(d, 'בחרו תאריך ביקור תקין.', true); return; }
    if (!S.canEdit) { signedSetStatus(d, 'אין הרשאה להעלאה.', true); return; }
    setBusy(true);
    signedSetStatus(d, 'מכין את קובץ ה-PDF…');
    try {
      if (!pending) {
        var pdf = await signedMakePdf(d.pages);
        var data = await signedBlobData(pdf);
        if (!signedAlive(d)) return;
        pending = { residentId: r.id, visitDate: date.value, mimeType: 'application/pdf',
                    base64: data.slice(data.indexOf(',') + 1), requestId: randomHex(16) };
      }
      signedSetStatus(d, 'מעלה את הטופס…');
      var res = await call('apiSignedUpload', pending);
      if (!signedAlive(d)) return;
      if (!res || !res.ok) {
        if (res && res.error === 'not_configured') {
          S.data.signedStorageConfigured = false;
          upload.textContent = 'שמירת טפסים עוד לא הוגדרה';
          signedSetStatus(d, 'שמירת טפסים עוד לא הוגדרה');
          return;
        }
        signedSetStatus(d, signedMessage(res), true);
        return;
      }
      closeSignedDialog(true);
      delete signedLists[r.id];
      toast('הטופס החתום הועלה');
      if (S.data && S.view === 'resident' && S.residentId === r.id && !S.editing) loadSignedList(hid, r.id, true);
    } catch (e) {
      signedSetStatus(d, (e && e.message || 'ההעלאה נכשלה.') + ' אפשר לנסות שוב.', true);
    } finally {
      if (signedAlive(d)) { setBusy(false); renderPages(); }
    }
  }
  renderPages();
}

function loadSignedList(hid, rid, force) {
  var entry = signedLists[rid];
  if (!entry || force) {
    entry = signedLists[rid] = { loading: true, forms: [], error: '' };
    var owner = signedLists;
    call('apiSignedList', { residentId: rid }).then(function (res) {
      if (signedLists !== owner || signedLists[rid] !== entry) return;
      entry.loading = false;
      if (res && res.ok) {
        entry.forms = res.forms || [];
        entry.canUpload = res.canUpload;
        if (S.data && typeof res.signedStorageConfigured === 'boolean') {
          S.data.signedStorageConfigured = res.signedStorageConfigured;
          Array.prototype.forEach.call(app.querySelectorAll('.signed-scan'), function (b) {
            b.textContent = res.signedStorageConfigured ? 'סריקת טופס חתום' : 'שמירת טפסים עוד לא הוגדרה';
          });
        }
      } else entry.error = signedMessage(res);
      drawSignedList(hid, rid);
    }).catch(function (e) {
      if (signedLists !== owner || signedLists[rid] !== entry) return;
      entry.loading = false;
      entry.error = e && e.message || 'לא ניתן לטעון את הטפסים.';
      drawSignedList(hid, rid);
    });
  }
  drawSignedList(hid, rid);
}

function drawSignedList(hid, rid) {
  var panel = document.getElementById('signed-forms');
  if (!panel || panel.dataset.resident !== rid) return;
  var box = panel.querySelector('.signed-list');
  var entry = signedLists[rid];
  box.textContent = '';
  if (!entry || entry.loading) { box.className='signed-list ui-inline-loading'; box.textContent = 'טוען טפסים חתומים…'; return; }
  box.className='signed-list';
  if (entry.error) { box.textContent = entry.error; return; }
  if (!entry.forms.length) { box.appendChild(signedEl('div', 'אין עדיין טפסים חתומים.', 'ui-empty')); return; }
  entry.forms.forEach(function (f) {
    var b = signedButton('', function () { openSignedForm(rid, f); }, 'btn signed-item');
    var dt = signedEl('span', 'תאריך ביקור: ' + f.visitDate);
    var by = signedEl('span', 'הועלה על ידי: ' + f.uploadedBy);
    b.appendChild(dt); b.appendChild(by);
    box.appendChild(b);
  });
}

function openSignedForm(rid, f) {
  var d = signedOpenDialog('טופס חתום — ' + f.visitDate);
  signedSetStatus(d, 'טוען את הטופס…');
  call('apiSignedView', { residentId: rid, id: f.id }).then(function (res) {
    if (!signedAlive(d)) return;
    if (!res || !res.ok) { signedSetStatus(d, signedMessage(res), true); return; }
    if (res.mimeType !== 'application/pdf' || typeof res.base64 !== 'string') throw new Error('הקובץ שהתקבל אינו תקין.');
    var binary = atob(res.base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    var file = new File([bytes], res.fileName, { type: 'application/pdf' });
    d.file = file;
    var url = signedUrl(file);
    signedSetStatus(d, '');
    var actions = signedEl('div', null, 'signed-actions');
    var open = signedEl('a', 'פתיחת PDF', 'btn primary signed-open');
    open.href = url;
    open.target = '_blank';
    open.rel = 'noopener';
    actions.appendChild(open);
    if (canSharePdf(file)) {
      actions.appendChild(signedButton('שיתוף PDF', function () {
        try {
          Promise.resolve(navigator.share({ files: [file], title: file.name })).catch(function (e) {
            if (!e || e.name !== 'AbortError') signedSetStatus(d, 'לא ניתן לשתף את הקובץ. אפשר להוריד אותו.', true);
          });
        } catch (e) { signedSetStatus(d, 'לא ניתן לשתף את הקובץ. אפשר להוריד אותו.', true); }
      }));
    }
    var download = signedEl('a', 'הורדת PDF', 'btn signed-download');
    download.href = url;
    download.download = file.name;
    actions.appendChild(download);
    d.body.appendChild(actions);
    if (!signedMobile()) {
      var frame = signedEl('iframe', null, 'signed-preview');
      frame.title = 'טופס חתום';
      frame.src = url;
      d.body.appendChild(frame);
    }
  }).catch(function (e) { signedSetStatus(d, e && e.message || 'לא ניתן לפתוח את הטופס.', true); });
}

function decorateSignedForms() {
  if (!signedEnabled() || S.directPrint) return;
  if (document.body.classList.contains('direct-print-window')) return;
  if (S.view === 'resident' && !S.editing) {
    var h = house(S.houseId), r = resident(S.houseId, S.residentId);
    if (!h || !r) return;
    var panel = signedEl('section', null, 'panel signed-forms noprint');
    panel.id = 'signed-forms';
    panel.dataset.resident = r.id;
    panel.setAttribute('dir', 'rtl');
    panel.appendChild(signedEl('h2', 'טפסים חתומים'));
    var actions = signedEl('div', null, 'signed-actions');
    // Put the scan action above the cardex as well, so it is easy to find.
    if (S.canEdit && !r.removed) {
      var top = signedEl('div', null, 'signed-top noprint');
      top.appendChild(signedScanButton(h.id, r.id, ''));
      var toolbar = app.querySelector('.bar');
      if (toolbar && toolbar.parentNode) toolbar.parentNode.insertBefore(top, toolbar.nextSibling);
      else app.insertBefore(top, app.firstChild);
    }
    actions.appendChild(signedButton('רענון רשימה', function () { loadSignedList(h.id, r.id, true); }, 'btn small'));
    panel.appendChild(actions);
    panel.appendChild(signedEl('div', null, 'signed-list'));
    app.appendChild(panel);
    // Cached only in memory; requested once per visit to the resident (not on every redraw,
    // e.g. the 45-second auto refresh). "רענון רשימה" and upload completion still force a reload.
    var newVisit = signedVisitRid !== r.id;
    signedVisitRid = r.id;
    loadSignedList(h.id, r.id, newVisit);
  }
  if (S.view !== 'resident' || S.editing) signedVisitRid = null;
  if (S.view === 'resident' && !S.editing) {
    // resident panel handled above
  } else if ((S.view === 'psychSetup' || (S.view === 'print' && S.print && S.print.kind === 'psych')) && S.canEdit) {
    var ph = S.view === 'print' ? S.print.houseId : S.houseId;
    var box = signedEl('div', null, 'signed-top noprint');
    if (S.view === 'print') {
      var ids = S.print.ids || [];
      var previewButton = signedButton('סריקת טופס חתום', function () {
        if (signedScanUnavailable(previewButton)) return;
        var pd = S.psych && S.psych.date || '';
        if (ids.length === 1) openSignedScan(ph, ids[0], pd);
        else signedChooseResident(ph, ids, pd);
      }, 'btn signed-scan');
      box.appendChild(signedConfigureButton(previewButton));
    } else {
      box.appendChild(signedScanButton(ph, null, S.psych && S.psych.date || ''));
    }
    var barEl = app.querySelector('.bar');
    if (barEl && barEl.parentNode) barEl.parentNode.insertBefore(box, barEl.nextSibling);
    else app.insertBefore(box, app.firstChild);
  }
}

// Screen-only visual enhancements. Printable pages are generated separately.
var UI_ICONS = {
  print: '<path d="M6 9V3h12v6"/><path d="M6 17H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v7H6z"/>',
  share: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M12 17v-5M9.5 14.5 12 12l2.5 2.5"/>',
  scan: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M3 16v3a2 2 0 0 0 2 2h3M7 12h10"/>',
  stock: '<path d="m12 3 9 5-9 5-9-5 9-5z"/><path d="M3 8v9l9 5 9-5V8M12 13v9"/>',
  cardex: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6"/>',
  edit: '<path d="m16 3 5 5-12 12-6 1 1-6L16 3zM13 6l5 5"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  log: '<path d="M5 3h10l4 4v14H5zM9 11h6M9 15h6M9 7h3"/>',
  reload: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.6-2L20 8M4 16l2.3 3A7 7 0 0 0 18 17"/>',
  save: '<path d="M5 3h12l4 4v14H3V3h2zM7 3v6h10V3M7 21v-8h10v8"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  psych: '<path d="M20 12a7 7 0 0 1-7 7H8l-5 2 1.5-5A7 7 0 1 1 20 12z"/><path d="M9 11h.01M12 11h.01M15 11h.01"/>',
  rx: '<path d="M9 3h6l1 3h3a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3l1-3z"/><path d="M9 12h6M12 9v6"/>'
};
function uiIcon(name) {
  var span = document.createElement('span');
  span.className = 'ui-icon noprint';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" focusable="false">' + UI_ICONS[name] + '</svg>';
  return span;
}
var UI_ACTIONS = {
  printResident:'print', printHouse:'print', printAgain:'print', psychMake:'print',
  shareResident:'share', sharePsych:'share', showStock:'stock', showRx:'rx', showCardex:'cardex',
  edit:'edit', signOut:'logout', log:'log', reload:'reload', save:'save', saveStock:'save', saveRx:'save',
  cancelEdit:'close', psychSetup:'psych'
};
function decorateUiIcons(root) {
  if (!root || !root.querySelectorAll) return;
  var list = Array.prototype.slice.call(root.querySelectorAll('button'));
  if (root.matches && root.matches('button')) list.unshift(root);
  list.forEach(function (b) {
    if (b.closest('.page,#direct-print-fallback,#pdf-stage') || b.querySelector('.ui-icon')) return;
    var name = UI_ACTIONS[b.dataset.act];
    if (!name && b.classList.contains('signed-scan')) name = 'scan';
    if (name) b.insertBefore(uiIcon(name), b.firstChild);
  });
  Array.prototype.forEach.call(root.querySelectorAll('[data-act="house"]:not(button),[data-act="resident"],[data-act="alertStock"],[data-act="alertRx"],[data-act="alertResident"]'), function (el) {
    if (!el.closest('.page')) el.setAttribute('tabindex', '0');
  });
}
function loadingUiHtml() {
  return '<div class="ui-loading" role="status" aria-live="polite"><div class="ui-loading-head"><div class="nav-banner-title">קרדקס תרופות</div></div><div class="ui-loading-body">' +
    '<div class="msg">טוען…</div><div class="ui-skeleton" aria-hidden="true"></div>' +
    '<div class="ui-skeleton" aria-hidden="true"></div><div class="ui-skeleton" aria-hidden="true"></div></div></div>';
}
function houseAlertBadges(h) {
  var low = 0, due = 0, soon = 0;
  h.residents.forEach(function (r) {
    if (r.removed) return;
    low += lowStock(r).length;
    var medRx = residentRxAlerts(r);
    if (medRx.length) {
      medRx.forEach(function (g) {
        if (g.status.level === 'overdue' || g.status.level === 'due') due++;
        else soon++;
      });
    } else {
      var rx = rxAlert(r);
      if (rx) { if (rx.level === 'due') due++; else soon++; }
    }
  });
  var out = '';
  if (low) out += '<span class="care-badge care-red">מלאי נמוך (' + low + ')</span>';
  if (due) out += '<span class="care-badge care-red">חידוש מרשם (' + due + ')</span>';
  if (soon) out += '<span class="care-badge care-orange">חידוש בקרוב (' + soon + ')</span>';
  return out;
}
var uiObserver = new MutationObserver(function (records) {
  for (var i = 0; i < records.length; i++) {
    var t = records[i].target;
    if (t.nodeType === 1 && t.matches && t.matches('button.signed-scan')) decorateUiIcons(t);
    var added = records[i].addedNodes;
    for (var j = 0; j < added.length; j++) {
      if (added[j].nodeType === 1) decorateUiIcons(added[j]);
    }
  }
});
uiObserver.observe(document.body, { childList: true, subtree: true });
app.addEventListener('keydown', function (e) {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.house-card,.ritem[data-act="resident"]')) {
    e.preventDefault();
    e.target.click();
  }
});

window.__S = S;
})();
