'use strict';

const crypto = require('crypto');
const { DataStore } = require('./store');
const { withTransaction } = require('./db');
const calc = require('./calculations');
const perms = require('./permissions');

function text(v) { return v == null ? '' : String(v); }
function yes(v) { return v === true || v === 'כן' || v === 'true'; }

class PostgresStore extends DataStore {
  constructor(pool, options) {
    super();
    this.pool = pool;
    this.ownerEmail = String((options && options.ownerEmail) || process.env.OWNER_EMAIL || '').trim().toLowerCase();
  }

  async applySession(client, auth) {
    const email = String((auth && auth.email) || '').trim().toLowerCase();
    const isOwner = !!(auth && (auth.isOwner || (this.ownerEmail && email === this.ownerEmail)));
    await client.query('SELECT set_config($1, $2, true)', ['app.email', email]);
    await client.query('SELECT set_config($1, $2, true)', ['app.is_owner', isOwner ? '1' : '0']);
  }

  async withAuth(auth, fn) {
    return withTransaction(this.pool, async (client) => {
      await this.applySession(client, auth || {});
      return fn(client);
    });
  }

  async houseList() {
    return this.withAuth({ email: this.ownerEmail || 'owner@local', isOwner: true }, async (client) => {
      const r = await client.query(
        'SELECT id, framework, name FROM houses WHERE removed = FALSE ORDER BY sort_order, id'
      );
      return r.rows.map((h) => ({ id: h.id, framework: h.framework, name: h.name }));
    });
  }

  async authorize(email) {
    const norm = String(email || '').trim().toLowerCase();
    if (!norm) return { ok: false, error: 'denied', reason: 'not_listed' };
    if (this.ownerEmail && norm === this.ownerEmail) {
      return { ok: true, email: norm, canEdit: true, allowedHouses: null, isOwner: true };
    }
    return this.withAuth({ email: this.ownerEmail || 'owner@local', isOwner: true }, async (client) => {
      const housesR = await client.query(
        'SELECT id, framework, name FROM houses WHERE removed = FALSE ORDER BY sort_order, id'
      );
      const houses = housesR.rows.map((h) => ({ id: h.id, framework: h.framework, name: h.name }));
      const r = await client.query(
        'SELECT email, role, houses FROM permissions WHERE lower(email) = $1 AND removed = FALSE',
        [norm]
      );
      const combined = perms.combinePermissionRows(r.rows, houses);
      if (!combined.ok) return combined;
      return {
        ok: true,
        email: norm,
        canEdit: combined.canEdit,
        allowedHouses: combined.allowedHouses,
        isOwner: false
      };
    });
  }

  async logAccess(email, result, action, allowed) {
    await this.withAuth({ email: email || '', isOwner: true }, async (client) => {
      await client.query(
        'INSERT INTO access_log (at_text, actor, result, action, allowed) VALUES ($1,$2,$3,$4,$5)',
        [calc.nowJerusalem(), String(email || ''), String(result || ''), String(action || ''), !!allowed]
      );
    });
  }

  async appendLog(client, rows) {
    for (const row of rows) {
      await client.query(
        `INSERT INTO change_log (at_text, actor, house_name, resident_name, item, field, old_value, new_value, action)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        row.map((v) => text(v))
      );
    }
  }

  async readAll(auth) {
    return this.withAuth(auth, async (client) => {
      const housesR = await client.query(
        'SELECT id, framework, name, logo, date_text, sort_order FROM houses WHERE removed = FALSE ORDER BY sort_order, id'
      );
      const houses = housesR.rows.map((h) => ({
        id: h.id, framework: h.framework, name: h.name, logo: h.logo,
        date: h.date_text, order: Number(h.sort_order) || 0, residents: []
      }));
      const byHouse = {};
      houses.forEach((h) => { byHouse[h.id] = h; });
      const resR = await client.query(
        `SELECT id, house_id, sort_order, name, id_number, birth_date, cardex_date, version, removed, health_fund, received_date
           FROM residents ORDER BY sort_order, id`
      );
      const byRes = {};
      resR.rows.forEach((row) => {
        const r = {
          id: row.id, houseId: row.house_id, order: Number(row.sort_order) || 0,
          name: row.name, idNumber: row.id_number, birthDate: row.birth_date,
          date: row.cardex_date, version: Number(row.version) || 0, removed: !!row.removed,
          healthFund: row.health_fund || '', receivedDate: row.received_date || '',
          medications: [], sos: [], notes: [], stock: [], prescriptions: []
        };
        byRes[r.id] = r;
        if (byHouse[r.houseId]) byHouse[r.houseId].residents.push(r);
      });
      const medR = await client.query(
        'SELECT id, resident_id, sort_order, part_of_day, time_text, drug, dose, removed FROM medications'
      );
      medR.rows.forEach((x) => {
        const r = byRes[x.resident_id];
        if (!r) return;
        r.medications.push({
          id: x.id, order: Number(x.sort_order) || 0, partOfDay: x.part_of_day,
          time: x.time_text, drug: x.drug, dose: x.dose, removed: !!x.removed
        });
      });
      const noteR = await client.query(
        'SELECT id, resident_id, sort_order, kind, text, removed FROM notes'
      );
      noteR.rows.forEach((x) => {
        const r = byRes[x.resident_id];
        if (!r) return;
        const n = { id: x.id, order: Number(x.sort_order) || 0, kind: x.kind, text: x.text, removed: !!x.removed };
        if (n.kind === 'sos') r.sos.push(n); else r.notes.push(n);
      });
      const stockR = await client.query(
        'SELECT med_id, resident_id, quantity, unit, threshold, updated_at, updated_by FROM stock WHERE removed = FALSE'
      );
      stockR.rows.forEach((x) => {
        const r = byRes[x.resident_id];
        if (!r) return;
        r.stock.push({
          medId: x.med_id, quantity: x.quantity, unit: x.unit, threshold: x.threshold,
          updatedAt: x.updated_at, updatedBy: x.updated_by
        });
      });
      const rxR = await client.query(
        `SELECT med_id, resident_id, drug, cycle, last_received, next_due, updated_at, updated_by, history_json
           FROM prescriptions WHERE removed = FALSE`
      );
      rxR.rows.forEach((x) => {
        const r = byRes[x.resident_id];
        if (!r) return;
        r.prescriptions.push({
          medId: x.med_id, drug: x.drug, cycle: calc.rxNormCycle(x.cycle),
          lastReceived: x.last_received, nextDue: x.next_due,
          updatedAt: x.updated_at, updatedBy: x.updated_by,
          history: calc.rxParseHistory(x.history_json)
        });
      });
      houses.forEach((h) => {
        h.residents.sort((a, b) => a.order - b.order);
        h.residents.forEach((r) => {
          const byOrder = (a, b) => a.order - b.order;
          r.medications.sort(byOrder); r.sos.sort(byOrder); r.notes.sort(byOrder);
        });
      });
      return { houses: perms.filterHouses(houses, auth), loadedAt: calc.nowJerusalem() };
    });
  }

  async readLog(auth, limit) {
    return this.withAuth(auth, async (client) => {
      const lim = Math.min(Number(limit) || 300, 2000);
      const r = await client.query(
        `SELECT at_text, actor, house_name, resident_name, item, field, old_value, new_value, action
           FROM change_log ORDER BY id DESC LIMIT $1`,
        [auth.allowedHouses ? 2000 : lim]
      );
      let rows = r.rows.map((x) => [x.at_text, x.actor, x.house_name, x.resident_name, x.item, x.field, x.old_value, x.new_value, x.action]);
      if (auth.allowedHouses) {
        const houses = await client.query('SELECT id, name FROM houses');
        const allowedNames = {};
        houses.rows.forEach((h) => { if (perms.houseAllowed(auth, h.id)) allowedNames[String(h.name).trim()] = true; });
        rows = rows.filter((row) => allowedNames[String(row[2] || '').trim()] === true).slice(0, lim);
      }
      return { ok: true, rows };
    });
  }

  async cardexSnapshot(client, residentId) {
    const snapshot = Object.create(null);
    const meds = await client.query(
      'SELECT id, part_of_day, time_text, drug, dose FROM medications WHERE resident_id = $1 AND removed = FALSE',
      [residentId]
    );
    meds.rows.forEach((x) => {
      snapshot['m:' + x.id] = [x.part_of_day, x.time_text, x.drug, x.dose].map(calc.normCardexValue);
    });
    const notes = await client.query(
      "SELECT id, text FROM notes WHERE resident_id = $1 AND kind = 'sos' AND removed = FALSE",
      [residentId]
    );
    notes.rows.forEach((x) => {
      snapshot['s:' + x.id] = [calc.normCardexValue(x.text)];
    });
    return snapshot;
  }

  async saveResident(auth, payload) {
    if (!auth.canEdit) return { ok: false, error: 'denied' };
    payload = payload || {};
    return this.withAuth(auth, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['save:' + payload.residentId]);
      const rr = await client.query('SELECT * FROM residents WHERE id = $1', [payload.residentId]);
      if (!rr.rows[0]) return { ok: false, error: 'notfound' };
      const res = rr.rows[0];
      if (!perms.houseAllowed(auth, res.house_id)) return { ok: false, error: 'denied', reason: 'house_not_allowed' };
      const version = Number(res.version) || 0;
      if (Number(payload.baseVersion) !== version) {
        const data = await this.readAllIn(client, auth);
        return { ok: false, error: 'conflict', houses: data.houses };
      }
      const houseR = await client.query('SELECT name FROM houses WHERE id = $1', [res.house_id]);
      const houseName = (houseR.rows[0] && houseR.rows[0].name) || res.house_id;
      const stamp = calc.nowJerusalem();
      const reason = payload.reason ? String(payload.reason) : '';
      const log = [];
      const logRow = (item, field, oldV, newV, action) => {
        log.push([stamp, auth.email, houseName, res.name, item, field, oldV, newV, action + (reason ? ' | סיבה: ' + reason : '')]);
      };

      if (payload.resident && Object.prototype.hasOwnProperty.call(payload.resident, 'healthFund')) {
        const healthValue = String(payload.resident.healthFund == null ? '' : payload.resident.healthFund).trim();
        if (healthValue.length > 100) return { ok: false, error: 'invalid', message: 'שם קופת החולים ארוך מדי.' };
        if (healthValue !== text(res.health_fund)) {
          await client.query('UPDATE residents SET health_fund = $1 WHERE id = $2', [healthValue, res.id]);
          logRow('פרטי דייר', 'קופת חולים', text(res.health_fund), healthValue, 'שינוי');
        }
      }
      if (payload.resident && Object.prototype.hasOwnProperty.call(payload.resident, 'receivedDate')) {
        const rxValue = String(payload.resident.receivedDate == null ? '' : payload.resident.receivedDate).trim();
        if (!calc.validNewResidentDate(rxValue, 2)) return { ok: false, error: 'invalid', message: 'תאריך קבלת התרופות אינו תקין.' };
        if (rxValue !== text(res.received_date)) {
          await client.query('UPDATE residents SET received_date = $1 WHERE id = $2', [rxValue, res.id]);
          logRow('פרטי דייר', 'תאריך קבלת תרופות', text(res.received_date), rxValue, 'שינוי');
        }
      }

      const medicationBefore = await this.cardexSnapshot(client, payload.residentId);
      const fieldMap = { name: 'name', birthDate: 'birth_date', idNumber: 'id_number' };
      const labels = { date: 'תאריך', name: 'שם', birthDate: 'ת.לידה', idNumber: 'ת.ז.' };
      if (payload.resident) {
        for (const f of Object.keys(fieldMap)) {
          if (!(f in payload.resident)) continue;
          const nv = String(payload.resident[f] == null ? '' : payload.resident[f]);
          const ov = f === 'name' ? res.name : f === 'birthDate' ? res.birth_date : res.id_number;
          if (nv !== ov) {
            await client.query('UPDATE residents SET ' + fieldMap[f] + ' = $1 WHERE id = $2', [nv, res.id]);
            logRow('פרטי דייר', labels[f], ov, nv, 'שינוי');
            if (f === 'name') res.name = nv;
          }
        }
      }

      if (payload.meds) {
        const existingR = await client.query('SELECT * FROM medications WHERE resident_id = $1', [payload.residentId]);
        const existing = {};
        existingR.rows.forEach((x) => { existing[x.id] = x; });
        for (const m of payload.meds) {
          let label = 'תרופה: ' + (m.drug || '') + (m.partOfDay ? ' (' + m.partOfDay + ')' : '');
          if (m.id && existing[m.id]) {
            const x = existing[m.id];
            label = 'תרופה: ' + (x.drug || '') + (x.part_of_day ? ' (' + x.part_of_day + ')' : '');
            const pairs = [
              ['partOfDay', 'part_of_day', 'חלק ביום'],
              ['time', 'time_text', 'שעה'],
              ['drug', 'drug', 'שם התרופה'],
              ['dose', 'dose', 'מינון']
            ];
            for (const p of pairs) {
              const nv = String(m[p[0]] == null ? '' : m[p[0]]);
              if (nv !== text(x[p[1]])) {
                await client.query('UPDATE medications SET ' + p[1] + ' = $1 WHERE id = $2', [nv, x.id]);
                logRow(label, p[2], text(x[p[1]]), nv, 'שינוי');
              }
            }
            const ord = Number(m.order) || 0;
            if (ord !== (Number(x.sort_order) || 0)) {
              await client.query('UPDATE medications SET sort_order = $1 WHERE id = $2', [ord, x.id]);
            }
            if (!!m.removed !== !!x.removed) {
              await client.query('UPDATE medications SET removed = $1 WHERE id = $2', [!!m.removed, x.id]);
              logRow(label, 'הוסר', x.removed ? 'כן' : '', m.removed ? 'כן' : '', m.removed ? 'הסרה' : 'החזרה');
            }
          } else if (!m.id) {
            const nid = 'm' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
            await client.query(
              `INSERT INTO medications (id, resident_id, sort_order, part_of_day, time_text, drug, dose, removed)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [nid, payload.residentId, Number(m.order) || 0, m.partOfDay || '', m.time || '', m.drug || '', m.dose || '', !!m.removed]
            );
            logRow('תרופה: ' + (m.drug || '') + (m.partOfDay ? ' (' + m.partOfDay + ')' : ''), 'שורה חדשה', '',
              [m.partOfDay, m.time, m.drug, m.dose].map((v) => v || '').join(' | '), 'הוספה');
          }
        }
      }

      if (payload.notes) {
        const existingR = await client.query('SELECT * FROM notes WHERE resident_id = $1', [payload.residentId]);
        const exN = {};
        existingR.rows.forEach((x) => { exN[x.id] = x; });
        for (const n of payload.notes) {
          const kindLabel = n.kind === 'sos' ? 'SOS' : 'הערה';
          if (n.id && exN[n.id]) {
            const x = exN[n.id];
            const oldKind = x.kind === 'sos' ? 'SOS' : 'הערה';
            if (String(n.text == null ? '' : n.text) !== text(x.text)) {
              await client.query('UPDATE notes SET text = $1 WHERE id = $2', [String(n.text == null ? '' : n.text), x.id]);
              logRow(oldKind, 'טקסט', text(x.text), String(n.text), 'שינוי');
            }
            const newKind = n.kind === 'sos' ? 'sos' : 'note';
            if (newKind !== x.kind) {
              await client.query('UPDATE notes SET kind = $1 WHERE id = $2', [newKind, x.id]);
              logRow(oldKind, 'סוג', oldKind, kindLabel, 'שינוי');
            }
            const ord = Number(n.order) || 0;
            if (ord !== (Number(x.sort_order) || 0)) {
              await client.query('UPDATE notes SET sort_order = $1 WHERE id = $2', [ord, x.id]);
            }
            if (!!n.removed !== !!x.removed) {
              await client.query('UPDATE notes SET removed = $1 WHERE id = $2', [!!n.removed, x.id]);
              logRow(oldKind + ': ' + x.text, 'הוסר', x.removed ? 'כן' : '', n.removed ? 'כן' : '', n.removed ? 'הסרה' : 'החזרה');
            }
          } else if (!n.id) {
            const nid = 'n' + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
            await client.query(
              'INSERT INTO notes (id, resident_id, sort_order, kind, text, removed) VALUES ($1,$2,$3,$4,$5,$6)',
              [nid, payload.residentId, Number(n.order) || 0, n.kind === 'sos' ? 'sos' : 'note', n.text || '', !!n.removed]
            );
            logRow(kindLabel, 'שורה חדשה', '', n.text || '', 'הוספה');
          }
        }
      }

      const oldDate = text(res.cardex_date);
      let finalDate = oldDate;
      const suppliedDate = !!payload.resident && ('date' in payload.resident);
      if (suppliedDate) finalDate = String(payload.resident.date == null ? '' : payload.resident.date);
      if ((payload.meds || payload.notes) &&
          calc.cardexMedicationChanged(medicationBefore, await this.cardexSnapshot(client, payload.residentId))) {
        finalDate = stamp.slice(0, 6) + stamp.slice(8, 10);
      }
      if (finalDate !== oldDate) {
        await client.query('UPDATE residents SET cardex_date = $1 WHERE id = $2', [finalDate, res.id]);
        logRow('פרטי דייר', labels.date, oldDate, finalDate, 'שינוי');
      }

      if (log.length) {
        await this.appendLog(client, log);
        await client.query('UPDATE residents SET version = $1 WHERE id = $2', [version + 1, res.id]);
      }
      const out = await this.readAllIn(client, auth);
      out.ok = true;
      out.changed = log.length;
      return out;
    });
  }

  async readAllIn(client, auth) {
    // Reuse readAll logic inside an existing transaction by querying through the same client.
    const housesR = await client.query(
      'SELECT id, framework, name, logo, date_text, sort_order FROM houses WHERE removed = FALSE ORDER BY sort_order, id'
    );
    const houses = housesR.rows.map((h) => ({
      id: h.id, framework: h.framework, name: h.name, logo: h.logo,
      date: h.date_text, order: Number(h.sort_order) || 0, residents: []
    }));
    const byHouse = {};
    houses.forEach((h) => { byHouse[h.id] = h; });
    const resR = await client.query(
      `SELECT id, house_id, sort_order, name, id_number, birth_date, cardex_date, version, removed, health_fund, received_date
         FROM residents ORDER BY sort_order, id`
    );
    const byRes = {};
    resR.rows.forEach((row) => {
      const r = {
        id: row.id, houseId: row.house_id, order: Number(row.sort_order) || 0,
        name: row.name, idNumber: row.id_number, birthDate: row.birth_date,
        date: row.cardex_date, version: Number(row.version) || 0, removed: !!row.removed,
        healthFund: row.health_fund || '', receivedDate: row.received_date || '',
        medications: [], sos: [], notes: [], stock: [], prescriptions: []
      };
      byRes[r.id] = r;
      if (byHouse[r.houseId]) byHouse[r.houseId].residents.push(r);
    });
    (await client.query('SELECT id, resident_id, sort_order, part_of_day, time_text, drug, dose, removed FROM medications')).rows.forEach((x) => {
      const r = byRes[x.resident_id];
      if (!r) return;
      r.medications.push({
        id: x.id, order: Number(x.sort_order) || 0, partOfDay: x.part_of_day,
        time: x.time_text, drug: x.drug, dose: x.dose, removed: !!x.removed
      });
    });
    (await client.query('SELECT id, resident_id, sort_order, kind, text, removed FROM notes')).rows.forEach((x) => {
      const r = byRes[x.resident_id];
      if (!r) return;
      const n = { id: x.id, order: Number(x.sort_order) || 0, kind: x.kind, text: x.text, removed: !!x.removed };
      if (n.kind === 'sos') r.sos.push(n); else r.notes.push(n);
    });
    (await client.query('SELECT med_id, resident_id, quantity, unit, threshold, updated_at, updated_by FROM stock WHERE removed = FALSE')).rows.forEach((x) => {
      const r = byRes[x.resident_id];
      if (!r) return;
      r.stock.push({
        medId: x.med_id, quantity: x.quantity, unit: x.unit, threshold: x.threshold,
        updatedAt: x.updated_at, updatedBy: x.updated_by
      });
    });
    (await client.query('SELECT med_id, resident_id, drug, cycle, last_received, next_due, updated_at, updated_by, history_json FROM prescriptions WHERE removed = FALSE')).rows.forEach((x) => {
      const r = byRes[x.resident_id];
      if (!r) return;
      r.prescriptions.push({
        medId: x.med_id, drug: x.drug, cycle: calc.rxNormCycle(x.cycle),
        lastReceived: x.last_received, nextDue: x.next_due,
        updatedAt: x.updated_at, updatedBy: x.updated_by,
        history: calc.rxParseHistory(x.history_json)
      });
    });
    houses.forEach((h) => {
      h.residents.sort((a, b) => a.order - b.order);
      h.residents.forEach((r) => {
        const byOrder = (a, b) => a.order - b.order;
        r.medications.sort(byOrder); r.sos.sort(byOrder); r.notes.sort(byOrder);
      });
    });
    return { houses: perms.filterHouses(houses, auth), loadedAt: calc.nowJerusalem() };
  }

  async addResident(auth, payload) {
    if (!auth.canEdit) return { ok: false, error: 'denied' };
    payload = payload || {};
    const val = (k) => String(payload[k] == null ? '' : payload[k]).trim();
    const hid = val('houseId');
    const name = val('name');
    const idNumber = val('idNumber');
    const birthDate = val('birthDate');
    const date = val('date');
    const requestId = val('requestId');
    if (!name) return { ok: false, error: 'invalid', message: 'יש להזין שם דייר.' };
    if (!/^[0-9]{9}$/.test(idNumber)) return { ok: false, error: 'invalid', message: 'ת.ז. חייבת להכיל 9 ספרות.' };
    if (name.length > 200) return { ok: false, error: 'invalid', message: 'שם הדייר ארוך מדי.' };
    if (!calc.validNewResidentDate(birthDate, 4) || !calc.validNewResidentDate(date, 2)) {
      return { ok: false, error: 'invalid', message: 'התאריך שהוזן אינו תקין.' };
    }
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(requestId)) {
      return { ok: false, error: 'invalid', message: 'בקשת ההוספה אינה תקינה. יש לפתוח מחדש את הטופס.' };
    }
    if (!perms.houseAllowed(auth, hid)) return { ok: false, error: 'denied', reason: 'house_not_allowed' };

    return this.withAuth(auth, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['house:' + hid]);
      const houseR = await client.query('SELECT id, name FROM houses WHERE id = $1 AND removed = FALSE', [hid]);
      if (!houseR.rows[0]) return { ok: false, error: 'invalid', message: 'הבית לא נמצא.' };
      const houseNames = {};
      (await client.query('SELECT id, name FROM houses')).rows.forEach((h) => { houseNames[h.id] = h.name; });
      const rid = hid + '-' + requestId;
      const existingRequest = await client.query('SELECT id FROM residents WHERE id = $1', [rid]);
      if (existingRequest.rows[0]) {
        const data = await this.readAllIn(client, auth);
        return { ok: false, error: 'conflict', houses: data.houses, message: 'הבקשה הזו כבר נשמרה. יש לסגור את הטופס ולבדוק את רשימת הדיירים.' };
      }
      const houseRes = await client.query('SELECT id, sort_order FROM residents WHERE house_id = $1', [hid]);
      const snapshot = houseRes.rows.map((x) => String(x.id)).sort().join('|');
      if (payload.houseSnapshot !== snapshot) {
        const data = await this.readAllIn(client, auth);
        return { ok: false, error: 'conflict', houses: data.houses,
          message: 'רשימת הדיירים בבית השתנתה בזמן שהטופס היה פתוח. הדייר לא נוסף. אפשר לשמור שוב כדי להוסיף אותו בסוף הרשימה העדכנית.' };
      }
      const allRes = await client.query('SELECT id, house_id, name, id_number, removed FROM residents');
      const duplicates = [];
      allRes.rows.forEach((x) => {
        const existingId = String(x.id_number || '').trim();
        if (existingId === idNumber || existingId.replace(/[^0-9]/g, '') === idNumber) {
          duplicates.push({ id: x.id, name: x.name, house: houseNames[x.house_id] || x.house_id, removed: !!x.removed });
        }
      });
      const visibleDup = duplicates.filter((d) => {
        const hidFound = Object.keys(houseNames).find((id) => houseNames[id] === d.house || id === d.house);
        return hidFound === undefined || perms.houseAllowed(auth, hidFound);
      });
      const duplicateKey = duplicates.map((d) => d.id).sort().join('|');
      if (duplicates.length && payload.duplicateKey !== duplicateKey) {
        return { ok: false, error: 'duplicate', duplicates: visibleDup, duplicateKey };
      }
      const healthFund = val('healthFund');
      if (healthFund.length > 100) return { ok: false, error: 'invalid', message: 'שם קופת החולים ארוך מדי.' };
      let maxOrder = 0;
      houseRes.rows.forEach((x) => { maxOrder = Math.max(maxOrder, Number(x.sort_order) || 0); });
      await client.query(
        `INSERT INTO residents (id, house_id, sort_order, name, id_number, birth_date, cardex_date, version, removed, health_fund)
         VALUES ($1,$2,$3,$4,$5,$6,$7,1,FALSE,$8)`,
        [rid, hid, maxOrder + 1, name, idNumber, birthDate, date, healthFund]
      );
      await this.appendLog(client, [[
        calc.nowJerusalem(), auth.email, houseR.rows[0].name, name, 'פרטי דייר', 'דייר חדש', '',
        'שם: ' + name + ' | ת.ז.: ' + idNumber + ' | ת.לידה: ' + birthDate + ' | תאריך: ' + date + (healthFund ? ' | קופת חולים: ' + healthFund : ''),
        'הוספת דייר'
      ]]);
      const out = await this.readAllIn(client, auth);
      out.ok = true;
      out.residentId = rid;
      out.houseId = hid;
      return out;
    });
  }

  async saveStock(auth, payload) {
    if (!auth.canEdit) return { ok: false, error: 'denied' };
    if (!payload || typeof payload.residentId !== 'string' || typeof payload.medId !== 'string') {
      return { ok: false, error: 'invalid', message: 'בקשת עדכון המלאי אינה תקינה.' };
    }
    const quantity = calc.stockNormalize(payload.quantity);
    const threshold = calc.stockNormalize(payload.threshold);
    const unit = payload.unit == null ? '' : String(payload.unit);
    if (quantity === null || threshold === null) {
      return { ok: false, error: 'invalid', message: 'יש להזין כמות וסף כמספרים שאינם שליליים.' };
    }
    const units = ['כדורים', 'מ"ל', 'אחר'];
    if (unit !== '' && units.indexOf(unit) < 0) return { ok: false, error: 'invalid', message: 'יחידת המלאי אינה תקינה.' };
    if ((quantity !== '' || threshold !== '') && unit === '') {
      return { ok: false, error: 'invalid', message: 'יש לבחור יחידת מלאי.' };
    }
    return this.withAuth(auth, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['stock:' + payload.residentId]);
      const resR = await client.query('SELECT * FROM residents WHERE id = $1', [payload.residentId]);
      const res = resR.rows[0];
      if (!res || res.removed) return { ok: false, error: 'notfound', message: 'הדייר לא נמצא.' };
      if (!perms.houseAllowed(auth, res.house_id)) return { ok: false, error: 'denied', reason: 'house_not_allowed' };
      const meds = (await client.query('SELECT * FROM medications WHERE resident_id = $1', [payload.residentId])).rows;
      const med = meds.filter((x) => x.id === payload.medId && !x.removed)[0];
      if (!med || text(med.drug) === '') return { ok: false, error: 'notfound', message: 'התרופה לא נמצאה בכרדקס.' };
      const drug = text(med.drug);
      if (payload.drug !== drug) return { ok: false, error: 'conflict', message: 'שם התרופה השתנה. יש לרענן את הנתונים.' };
      const related = {};
      meds.forEach((x) => { if (text(x.drug) === drug) related[x.id] = true; });
      const found = (await client.query('SELECT * FROM stock WHERE resident_id = $1 AND removed = FALSE', [payload.residentId]))
        .rows.filter((x) => related[x.med_id] === true);
      if (found.length > 1) return { ok: false, error: 'conflict', message: 'קיימות כמה רשומות מלאי לתרופה זו.' };
      const old = found[0] || null;
      const before = {
        quantity: old ? text(old.quantity) : '',
        unit: old ? text(old.unit) : '',
        threshold: old ? text(old.threshold) : ''
      };
      const expected = payload.previous || { quantity: '', unit: '', threshold: '' };
      if (text(expected.quantity) !== before.quantity || text(expected.unit) !== before.unit || text(expected.threshold) !== before.threshold) {
        return { ok: false, error: 'conflict', message: 'המלאי עודכן על ידי משתמש אחר. יש לרענן את הנתונים.' };
      }
      const houseR = await client.query('SELECT name FROM houses WHERE id = $1', [res.house_id]);
      const houseName = (houseR.rows[0] && houseR.rows[0].name) || res.house_id;
      const stamp = calc.nowJerusalem();
      const logs = [];
      [['quantity', 'כמות במלאי', quantity], ['unit', 'יחידה', unit], ['threshold', 'סף התראה', threshold]].forEach((f) => {
        if (before[f[0]] !== f[2]) {
          logs.push([stamp, auth.email, houseName, res.name, 'מלאי: ' + drug, f[1], before[f[0]], f[2], old ? 'שינוי' : 'הוספה']);
        }
      });
      if (logs.length) {
        if (old) {
          await client.query(
            `UPDATE stock SET med_id = $1, quantity = $2, unit = $3, threshold = $4, updated_at = $5, updated_by = $6 WHERE med_id = $7`,
            [med.id, quantity, unit, threshold, stamp, auth.email, old.med_id]
          );
        } else {
          await client.query(
            `INSERT INTO stock (med_id, resident_id, quantity, unit, threshold, updated_at, updated_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [med.id, payload.residentId, quantity, unit, threshold, stamp, auth.email]
          );
        }
        await this.appendLog(client, logs);
      }
      const out = await this.readAllIn(client, auth);
      out.ok = true;
      out.changed = logs.length;
      return out;
    });
  }

  async savePrescription(auth, payload) {
    if (!auth.canEdit) return { ok: false, error: 'denied', email: auth.email };
    if (!payload || !payload.residentId || !payload.medId) return { ok: false, error: 'bad_request', message: 'חסרים נתוני מרשם.' };
    const cycle = calc.rxNormCycle(payload.cycle);
    if (!cycle) return { ok: false, error: 'bad_request', message: 'יש לבחור מחזור חידוש (30 יום או 3 חודשים).' };
    const lastReceived = text(payload.lastReceived).trim();
    if (!calc.rxParseDate(lastReceived)) {
      return { ok: false, error: 'bad_request', message: 'תאריך קבלת התרופה אינו תקין (נדרש פורמט dd/mm/yy).' };
    }
    const nextDue = calc.rxCalcDue(lastReceived, cycle);
    if (!nextDue) return { ok: false, error: 'bad_request', message: 'לא ניתן לחשב תאריך חידוש הבא.' };
    return this.withAuth(auth, async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['rx:' + payload.residentId]);
      const resR = await client.query('SELECT * FROM residents WHERE id = $1', [payload.residentId]);
      const res = resR.rows[0];
      if (!res) return { ok: false, error: 'not_found' };
      if (res.removed) return { ok: false, error: 'bad_request', message: 'לא ניתן לעדכן מרשמים לדייר שהוסר.' };
      if (!perms.houseAllowed(auth, res.house_id)) return { ok: false, error: 'denied', reason: 'house_not_allowed' };
      const meds = (await client.query('SELECT * FROM medications WHERE resident_id = $1', [payload.residentId])).rows;
      const med = meds.filter((x) => x.id === payload.medId)[0];
      if (!med || med.removed) return { ok: false, error: 'not_found', message: 'התרופה לא נמצאה.' };
      const drug = text(med.drug);
      if (!drug) return { ok: false, error: 'bad_request', message: 'לתרופה אין שם.' };
      const related = {};
      meds.forEach((x) => { if (text(x.drug) === drug) related[x.id] = true; });
      const found = (await client.query('SELECT * FROM prescriptions WHERE resident_id = $1 AND removed = FALSE', [payload.residentId]))
        .rows.filter((x) => related[x.med_id] === true || text(x.drug) === drug);
      if (found.length > 1) return { ok: false, error: 'conflict', message: 'קיימות כמה רשומות מרשם לתרופה זו.' };
      const old = found[0] || null;
      const before = {
        cycle: old ? calc.rxNormCycle(old.cycle) : '',
        lastReceived: old ? text(old.last_received) : '',
        nextDue: old ? text(old.next_due) : ''
      };
      const expected = payload.previous || { cycle: '', lastReceived: '', nextDue: '' };
      if (calc.rxNormCycle(expected.cycle) !== before.cycle ||
          text(expected.lastReceived) !== before.lastReceived ||
          text(expected.nextDue) !== before.nextDue) {
        return { ok: false, error: 'conflict', message: 'נתוני המרשם עודכנו על ידי משתמש אחר. יש לרענן את הנתונים.' };
      }
      const houseR = await client.query('SELECT name FROM houses WHERE id = $1', [res.house_id]);
      const houseName = (houseR.rows[0] && houseR.rows[0].name) || res.house_id;
      const stamp = calc.nowJerusalem();
      const logs = [];
      const action = old ? 'שינוי' : 'הוספה';
      if (calc.rxCycleLabel(before.cycle) !== calc.rxCycleLabel(cycle)) {
        logs.push([stamp, auth.email, houseName, res.name, 'מרשמים: ' + drug, 'מחזור חידוש', calc.rxCycleLabel(before.cycle), calc.rxCycleLabel(cycle), action]);
      }
      if (before.lastReceived !== lastReceived) {
        logs.push([stamp, auth.email, houseName, res.name, 'מרשמים: ' + drug, 'תאריך קבלה אחרון', before.lastReceived, lastReceived, action]);
      }
      if (before.nextDue !== nextDue) {
        logs.push([stamp, auth.email, houseName, res.name, 'מרשמים: ' + drug, 'תאריך חידוש הבא', before.nextDue, nextDue, action]);
      }
      if (logs.length) {
        const hist = old ? calc.rxParseHistory(old.history_json) : [];
        hist.unshift({ received: lastReceived, due: nextDue, cycle: cycle, by: auth.email, at: stamp });
        if (hist.length > 100) hist.splice(100);
        const histJson = JSON.stringify(hist);
        if (old) {
          await client.query(
            `UPDATE prescriptions SET med_id=$1, drug=$2, cycle=$3, last_received=$4, next_due=$5, updated_at=$6, updated_by=$7, history_json=$8
             WHERE med_id=$9`,
            [med.id, drug, calc.rxCycleLabel(cycle), lastReceived, nextDue, stamp, auth.email, histJson, old.med_id]
          );
        } else {
          await client.query(
            `INSERT INTO prescriptions (med_id, resident_id, drug, cycle, last_received, next_due, updated_at, updated_by, history_json)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [med.id, payload.residentId, drug, calc.rxCycleLabel(cycle), lastReceived, nextDue, stamp, auth.email, histJson]
          );
        }
        await this.appendLog(client, logs);
      }
      const out = await this.readAllIn(client, auth);
      out.ok = true;
      out.changed = logs.length;
      return out;
    });
  }

  signedPublic(row) {
    return { id: row.id, residentId: row.resident_id, visitDate: row.visit_date, uploadedBy: row.uploaded_by, uploadedAt: row.uploaded_at };
  }

  async residentContext(auth, residentId) {
    if (typeof residentId !== 'string' || !residentId) return { ok: false, error: 'invalid', message: 'לא נבחר דייר.' };
    return this.withAuth(auth, async (client) => {
      const r = await client.query('SELECT * FROM residents WHERE id = $1', [residentId]);
      if (!r.rows[0]) return { ok: false, error: 'notfound', message: 'הדייר לא נמצא.' };
      if (!perms.houseAllowed(auth, r.rows[0].house_id)) return { ok: false, error: 'denied', reason: 'house_not_allowed' };
      const h = await client.query('SELECT * FROM houses WHERE id = $1', [r.rows[0].house_id]);
      if (!h.rows[0]) return { ok: false, error: 'notfound', message: 'הבית לא נמצא.' };
      return {
        ok: true,
        resident: r.rows[0],
        house: h.rows[0]
      };
    });
  }

  async listSignedForms(auth, residentId) {
    const ctx = await this.residentContext(auth, residentId);
    if (!ctx.ok) return ctx;
    return this.withAuth(auth, async (client) => {
      const r = await client.query(
        `SELECT * FROM signed_forms WHERE resident_id = $1 AND house_id = $2 AND removed = FALSE ORDER BY uploaded_at DESC, id DESC`,
        [ctx.resident.id, ctx.house.id]
      );
      return {
        ok: true,
        forms: r.rows.map((row) => this.signedPublic(row)),
        canUpload: !!auth.canEdit && !ctx.resident.removed
      };
    });
  }

  async getSignedForm(auth, residentId, formId) {
    const ctx = await this.residentContext(auth, residentId);
    if (!ctx.ok) return ctx;
    return this.withAuth(auth, async (client) => {
      const r = await client.query(
        `SELECT * FROM signed_forms WHERE id = $1 AND resident_id = $2 AND house_id = $3 AND removed = FALSE`,
        [formId, ctx.resident.id, ctx.house.id]
      );
      if (!r.rows[0]) return { ok: false, error: 'notfound', message: 'הטופס לא נמצא.' };
      return { ok: true, record: r.rows[0], resident: ctx.resident, house: ctx.house };
    });
  }

  async findSignedByRequestId(auth, requestId) {
    return this.withAuth(auth, async (client) => {
      const r = await client.query('SELECT * FROM signed_forms WHERE request_id = $1', [requestId]);
      return r.rows[0] || null;
    });
  }

  async ownerResidents(auth) {
    if (!auth.isOwner) return { ok: false, error: 'denied' };
    return this.withAuth(auth, async (client) => {
      const r = await client.query(
        `SELECT id, house_id, sort_order, name, id_number, birth_date, cardex_date, version, removed
           FROM residents ORDER BY house_id, sort_order`
      );
      return {
        ok: true,
        residents: r.rows.map((x) => [x.id, x.house_id, x.sort_order, x.name, x.id_number, x.birth_date, x.cardex_date, x.version, x.removed ? 'כן' : ''])
      };
    });
  }

  async signedLookup(auth, payload) {
    if (!auth.isOwner) return { ok: false, error: 'denied' };
    return this.withAuth(auth, async (client) => {
      const r = await client.query(
        `SELECT * FROM signed_forms WHERE sharepoint_item_id = $1 AND resident_id = $2 AND house_id = $3`,
        [payload.itemId, payload.residentId, payload.houseId]
      );
      if (!r.rows[0]) return { ok: false, error: 'notfound' };
      const x = r.rows[0];
      return {
        ok: true,
        record: [x.id, x.resident_id, x.house_id, x.house_name, x.visit_date, x.sharepoint_item_id, x.uploaded_by, x.uploaded_at, x.request_id, x.sharepoint_site_id]
      };
    });
  }

  async recordSignedForm(auth, row, logRow) {
    return this.withAuth(auth, async (client) => {
      await client.query(
        `INSERT INTO signed_forms (id, resident_id, house_id, house_name, visit_date, sharepoint_item_id, uploaded_by, uploaded_at, request_id, sharepoint_site_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [row.id, row.residentId, row.houseId, row.houseName, row.visitDate, row.sharepointItemId, row.uploadedBy, row.uploadedAt, row.requestId, row.sharepointSiteId || '']
      );
      if (logRow) await this.appendLog(client, [logRow]);
      return { ok: true };
    });
  }
}

module.exports = { PostgresStore };
