// MySQL / MariaDB (XAMPP) connection for EduShare
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

const cfg = () => ({
  host: process.env.DB_HOST || '127.0.0.1',
  port: +(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'edushare',
  // অনলাইন ডাটাবেসে (যেমন TiDB Cloud) DB_SSL=true দিন; XAMPP এ লাগবে না
  ...(process.env.DB_SSL === 'true' ? { ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true } } : {})
});

let pool = null;

// Creates the database and all tables if they do not exist yet.
async function initDb() {
  const c = cfg();
  let admin;
  try {
    admin = await mysql.createConnection({
      host: c.host, port: c.port, user: c.user, password: c.password, multipleStatements: true, ssl: c.ssl
    });
  } catch (e) {
    e.message = friendlyConnectError(e, c);
    throw e;
  }
  try {
    const dbName = c.database.replace(/[^a-zA-Z0-9_]/g, '');
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await admin.query(`USE \`${dbName}\``);
    const sql = fs
      .readFileSync(path.join(__dirname, '..', 'database', 'edushare.sql'), 'utf8')
      .split('\n')
      .filter(l => !/^\s*(CREATE DATABASE|USE)\b/i.test(l))
      .join('\n');
    await admin.query(sql);
  } finally {
    await admin.end();
  }

  pool = mysql.createPool({
    ...cfg(),
    waitForConnections: true,
    connectionLimit: 10,
    charset: 'utf8mb4',
    timezone: 'Z' // store/read all dates as UTC
  });
  // Make MySQL's own CURRENT_TIMESTAMP use UTC too (XAMPP often runs in local time)
  pool.pool.on('connection', conn => conn.query("SET time_zone = '+00:00'"));
  await pool.query('SELECT 1');
  return pool;
}

function friendlyConnectError(e, c) {
  const code = e.code || '';
  if (code === 'ECONNREFUSED')
    return `MySQL এ কানেক্ট করা যাচ্ছে না (${c.host}:${c.port}). XAMPP Control Panel এ MySQL "Start" করা আছে কিনা দেখুন।`;
  if (code === 'ER_ACCESS_DENIED_ERROR')
    return `MySQL ইউজার/পাসওয়ার্ড ভুল (user: ${c.user}). .env এর DB_USER ও DB_PASSWORD ঠিক করুন। XAMPP এ সাধারণত root ও খালি পাসওয়ার্ড।`;
  return `MySQL error: ${e.message}`;
}

const db = {
  // Always use query() (not execute()) so LIMIT and IN (?) work on every MySQL/MariaDB version.
  async query(sql, params = []) {
    const clean = params.map(p => (p === undefined ? null : p));
    const [rows] = await pool.query(sql, clean);
    return rows;
  },
  async one(sql, params = []) {
    const rows = await db.query(sql, params);
    return rows[0] || null;
  },
  async insert(sql, params = []) {
    const clean = params.map(p => (p === undefined ? null : p));
    const [r] = await pool.query(sql, clean);
    return r.insertId;
  },
  async run(sql, params = []) {
    const clean = params.map(p => (p === undefined ? null : p));
    const [r] = await pool.query(sql, clean);
    return r; // has affectedRows
  },
  async transaction(fn) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const tx = {
        async query(sql, params = []) {
          const [rows] = await conn.query(sql, params.map(p => (p === undefined ? null : p)));
          return rows;
        },
        async one(sql, params = []) { return (await tx.query(sql, params))[0] || null; },
        async insert(sql, params = []) {
          const [r] = await conn.query(sql, params.map(p => (p === undefined ? null : p)));
          return r.insertId;
        }
      };
      const out = await fn(tx);
      await conn.commit();
      return out;
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  },
  ping: () => pool.query('SELECT 1')
};

module.exports = { initDb, db };
