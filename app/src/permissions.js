'use strict';

function normHouseKey(s) {
  return String(s == null ? '' : s).replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function resolveHouses(cell, houses) {
  const raw = String(cell || '').trim();
  if (!raw) return [];
  if (normHouseKey(raw) === normHouseKey('הכל')) return null;
  let out = [];
  raw.split(/[,،;]/).forEach((part) => {
    const k = normHouseKey(part);
    if (!k) return;
    if (k === normHouseKey('הכל')) { out = null; return; }
    if (out === null) return;
    houses.forEach((h) => {
      if ((normHouseKey(h.id) === k || normHouseKey(h.name) === k || normHouseKey(h.framework) === k) && out.indexOf(h.id) < 0) {
        out.push(h.id);
      }
    });
  });
  return out;
}

function combinePermissionRows(rows, houses) {
  if (!rows.length) {
    return { ok: false, error: 'denied', reason: 'not_listed' };
  }
  let canEdit = true;
  let allowed = null;
  for (let i = 0; i < rows.length; i++) {
    const role = normHouseKey(rows[i].role);
    if (role === normHouseKey('עריכה')) { /* edit */ }
    else if (role === normHouseKey('צפייה') || role === normHouseKey('צפיה')) { canEdit = false; }
    else return { ok: false, error: 'denied', reason: 'not_listed' };
    const h = resolveHouses(rows[i].houses, houses);
    if (h !== null) {
      allowed = allowed === null ? h.slice() : allowed.filter((x) => h.indexOf(x) >= 0);
    }
  }
  return { ok: true, canEdit, allowedHouses: allowed };
}

function houseAllowed(auth, hid) {
  return !auth.allowedHouses || auth.allowedHouses.indexOf(String(hid)) >= 0;
}

function filterHouses(houses, auth) {
  if (!auth.allowedHouses || !Array.isArray(houses)) return houses;
  return houses.filter((h) => houseAllowed(auth, h.id));
}

module.exports = {
  normHouseKey,
  resolveHouses,
  combinePermissionRows,
  houseAllowed,
  filterHouses
};
