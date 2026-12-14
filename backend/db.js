const mysql = require('mysql2/promise');

function poolFor(config) {
  return mysql.createPool(config.db);
}

async function transaction(pool, fn) {
  const c = await pool.getConnection();

  try {
    await c.beginTransaction();

    const result = await fn(c);

    await c.commit();

    return result;
  } catch (e) {
    await c.rollback();
    throw e;
  } finally {
    c.release();
  }
}

const sqlDate = t =>
  new Date(t).toISOString().slice(0, 23).replace('T', ' ');

const isoDate = t =>
  new Date(String(t).replace(' ', 'T') + 'Z').toISOString();

module.exports = { poolFor, transaction, sqlDate, isoDate };