'use strict';

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}

function nowJerusalem(date) {
  const d = date || new Date();
  const parts = {};
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jerusalem',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(d).forEach((p) => { parts[p.type] = p.value; });
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return parts.day + '/' + parts.month + '/' + parts.year + ' ' + hour + ':' + parts.minute + ':' + parts.second;
}

function validNewResidentDate(s, yearDigits) {
  if (s === '') return true;
  const m = /^(\d{2})\/(\d{2})\/(\d+)$/.exec(s);
  if (!m || m[3].length !== yearDigits) return false;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y % 4 === 0 && (yearDigits === 2 || y % 100 !== 0 || y % 400 === 0)) days[1] = 29;
  return d <= days[mo - 1];
}

function rxNormCycle(v) {
  const s = String(v == null ? '' : v).trim();
  if (s === '30d' || s === '30 יום') return '30d';
  if (s === '3m' || s === '3 חודשים') return '3m';
  return '';
}

function rxCycleLabel(c) {
  const n = rxNormCycle(c);
  if (n === '30d') return '30 יום';
  if (n === '3m') return '3 חודשים';
  return '';
}

function rxParseDate(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(String(s == null ? '' : s).trim());
  if (!m) return null;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = 2000 + Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt;
}

function rxFormatDate(d) {
  return pad2(d.getUTCDate()) + '/' + pad2(d.getUTCMonth() + 1) + '/' + String(d.getUTCFullYear()).slice(-2);
}

function rxCalcDue(receivedStr, cycle) {
  const d = rxParseDate(receivedStr);
  const c = rxNormCycle(cycle);
  if (!d || !c) return '';
  if (c === '30d') {
    return rxFormatDate(new Date(d.getTime() + 30 * 86400000));
  }
  const totalMonths = d.getUTCFullYear() * 12 + d.getUTCMonth() + 3;
  const y = Math.floor(totalMonths / 12);
  const mo = totalMonths % 12;
  const lastDay = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return rxFormatDate(new Date(Date.UTC(y, mo, Math.min(d.getUTCDate(), lastDay))));
}

function rxParseHistory(s) {
  try {
    const parsed = JSON.parse(String(s || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function stockNormalize(v) {
  if (v == null) return '';
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v).trim();
  if (s === '') return '';
  if (!/^\d{1,7}(\.\d{1,3})?$/.test(s)) return null;
  return String(Number(s));
}

function stockEmpty(v) {
  return v === null || v === undefined || String(v).trim() === '';
}

function stockIsLow(quantity, threshold) {
  return !stockEmpty(quantity) && !stockEmpty(threshold) && Number(quantity) <= Number(threshold);
}

function normCardexValue(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}

function cardexMedicationChanged(before, after) {
  const keys = Object.create(null);
  Object.keys(before).forEach((k) => { keys[k] = true; });
  Object.keys(after).forEach((k) => { keys[k] = true; });
  return Object.keys(keys).some((k) => {
    const a = before[k];
    const b = after[k];
    if (!a && b) {
      if (k.slice(0, 2) === 'm:' && b[2] === '' && b[3] === '') return false;
      if (k.slice(0, 2) === 's:' && b[0] === '') return false;
    }
    if (!a || !b) return true;
    return JSON.stringify(a) !== JSON.stringify(b);
  });
}

function signedDate(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const full = m[3] + '/' + m[2] + '/' + m[1];
  if (!validNewResidentDate(full, 4)) return null;
  return m[3] + '/' + m[2] + '/' + m[1].slice(-2);
}

module.exports = {
  pad2,
  nowJerusalem,
  validNewResidentDate,
  rxNormCycle,
  rxCycleLabel,
  rxParseDate,
  rxFormatDate,
  rxCalcDue,
  rxParseHistory,
  stockNormalize,
  stockEmpty,
  stockIsLow,
  normCardexValue,
  cardexMedicationChanged,
  signedDate
};
