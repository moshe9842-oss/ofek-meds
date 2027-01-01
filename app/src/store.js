'use strict';

/**
 * Data-access interface. Every Sheet read/write in the old backend goes through
 * one of these methods. PostgresStore is the production implementation.
 *
 * Implementations must:
 *  - never hard-delete sensitive clinical rows
 *  - append audit/access logs and never update or delete them
 *  - enforce per-house permissions; an unlisted user sees nothing
 */
class DataStore {
  async withAuth(/* auth, fn */) { throw new Error('not implemented'); }
  async authorize(/* email */) { throw new Error('not implemented'); }
  async readAll(/* auth */) { throw new Error('not implemented'); }
  async readLog(/* auth, limit */) { throw new Error('not implemented'); }
  async saveResident(/* auth, payload */) { throw new Error('not implemented'); }
  async addResident(/* auth, payload */) { throw new Error('not implemented'); }
  async saveStock(/* auth, payload */) { throw new Error('not implemented'); }
  async savePrescription(/* auth, payload */) { throw new Error('not implemented'); }
  async residentContext(/* auth, residentId */) { throw new Error('not implemented'); }
  async listSignedForms(/* auth, residentId */) { throw new Error('not implemented'); }
  async getSignedForm(/* auth, residentId, formId */) { throw new Error('not implemented'); }
  async findSignedByRequestId(/* requestId */) { throw new Error('not implemented'); }
  async recordSignedForm(/* auth, row, logRow */) { throw new Error('not implemented'); }
  async logAccess(/* email, result, action, allowed */) { throw new Error('not implemented'); }
  async houseList() { throw new Error('not implemented'); }
}

module.exports = { DataStore };
