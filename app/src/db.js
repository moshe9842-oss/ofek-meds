'use strict';

const { Pool } = require('pg');

function dbMode(env) {
  env = env || process.env;
  if (env.INSTANCE_CONNECTION_NAME && env.DB_IAM_AUTH !== '0' && env.DB_PASSWORD_AUTH !== '1') {
    return 'iam';
  }
  if (env.DATABASE_URL) return 'password';
  return 'missing';
}

function createPool(connectionString) {
  const cs = connectionString || process.env.DATABASE_URL;
  if (!cs) throw new Error('DATABASE_URL is missing');
  return new Pool({
    connectionString: cs,
    max: Number(process.env.PG_POOL_MAX || 8),
    ssl: process.env.PGSSL === 'require' ? { rejectUnauthorized: true } : undefined
  });
}

async function createPoolAsync(options) {
  options = options || {};
  const env = options.env || process.env;
  const mode = options.mode || dbMode(env);
  if (mode === 'iam') {
    const instance = env.INSTANCE_CONNECTION_NAME;
    const user = env.DB_USER;
    const database = env.DB_NAME;
    if (!instance || !user || !database) {
      throw new Error('INSTANCE_CONNECTION_NAME, DB_USER and DB_NAME are required for IAM database authentication');
    }
    if (database === 'ofek_prod' && env.ALLOW_PROD !== '1') {
      throw new Error('Refusing to open ofek_prod unless ALLOW_PROD=1');
    }
    const { Connector } = require('@google-cloud/cloud-sql-connector');
    const connector = options.connector || new Connector();
    const clientOpts = await connector.getOptions({
      instanceConnectionName: instance,
      authType: 'IAM'
    });
    const pool = new Pool({
      ...clientOpts,
      user,
      database,
      max: Number(env.PG_POOL_MAX || 4)
    });
    pool.cloudSqlConnector = connector;
    return pool;
  }
  if (mode === 'password') {
    return createPool(options.connectionString || env.DATABASE_URL);
  }
  throw new Error('No database configuration: set INSTANCE_CONNECTION_NAME for IAM auth, or DATABASE_URL for password fallback');
}

async function withClient(pool, fn) {
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

async function withTransaction(pool, fn) {
  return withClient(pool, async (client) => {
    await client.query('BEGIN');
    try {
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (e) {}
      throw err;
    }
  });
}

module.exports = { createPool, createPoolAsync, dbMode, withClient, withTransaction };
