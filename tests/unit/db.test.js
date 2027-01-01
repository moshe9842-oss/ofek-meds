'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { dbMode } = require('../../app/src/db');

describe('database connection mode', () => {
  it('prefers Cloud SQL IAM when the instance connection name is set', () => {
    assert.equal(dbMode({
      INSTANCE_CONNECTION_NAME: 'ofek-meds:me-west1:ofek-db',
      DATABASE_URL: 'postgres://unused'
    }), 'iam');
  });

  it('keeps password auth as an optional fallback', () => {
    assert.equal(dbMode({ DATABASE_URL: 'postgres://local' }), 'password');
    assert.equal(dbMode({
      INSTANCE_CONNECTION_NAME: 'ofek-meds:me-west1:ofek-db',
      DB_PASSWORD_AUTH: '1',
      DATABASE_URL: 'postgres://fallback'
    }), 'password');
  });

  it('reports missing configuration', () => {
    assert.equal(dbMode({}), 'missing');
  });
});
