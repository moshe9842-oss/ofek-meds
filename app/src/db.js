'use strict';

const { Pool } = require('pg');

function createPool(connectionString) {
  const cs = connectionString || process.env.DATABASE_URL;
  if (!cs) throw new Error('DATABASE_URL is missing');
  return new Pool({
    connectionString: cs,
    max: Number(process.env.PG_POOL_MAX || 8),
    ssl: process.env.PGSSL === 'require' ? { rejectUnauthorized: true } : undefined
  });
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

module.exports = { createPool, withClient, withTransaction };
