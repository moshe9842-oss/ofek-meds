'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const perms = require('../../app/src/permissions');

const houses = [
  { id: 'lotem', name: 'בית לוטם', framework: 'אופק בכפר' },
  { id: 'gefen', name: 'בית גפן', framework: 'אופק בכפר' },
  { id: 'elisha', name: 'בית אלישע', framework: 'אופק חדש' }
];

describe('permissions', () => {
  it('resolves all, names, frameworks, and empty cells', () => {
    assert.equal(perms.resolveHouses('הכל', houses), null);
    assert.deepEqual(perms.resolveHouses('lotem', houses), ['lotem']);
    assert.deepEqual(perms.resolveHouses('בית גפן', houses), ['gefen']);
    assert.deepEqual(perms.resolveHouses('אופק חדש', houses), ['elisha']);
    assert.deepEqual(perms.resolveHouses('', houses), []);
  });

  it('denies a user who is not listed', () => {
    const r = perms.combinePermissionRows([], houses);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'not_listed');
  });

  it('uses the most restrictive combination of duplicate rows', () => {
    const r = perms.combinePermissionRows([
      { role: 'עריכה', houses: 'הכל' },
      { role: 'צפייה', houses: 'lotem,gefen' }
    ], houses);
    assert.equal(r.ok, true);
    assert.equal(r.canEdit, false);
    assert.deepEqual(r.allowedHouses, ['lotem', 'gefen']);
  });

  it('filters houses for a restricted user', () => {
    const auth = { allowedHouses: ['lotem'] };
    const filtered = perms.filterHouses(houses.map((h) => ({ id: h.id })), auth);
    assert.deepEqual(filtered.map((h) => h.id), ['lotem']);
  });
});
