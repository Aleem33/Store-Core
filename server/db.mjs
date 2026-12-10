import { readFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

const schema = (await Promise.all(['schema.sql', 'expansion.sql'].map(file => readFile(new URL(file, import.meta.url), 'utf8')))).join(String.fromCharCode(10));
const indexes = [
  ['sessions_user', 'sessions', 'user_id'], ['sessions_expiry', 'sessions', 'expires'],
  ['batches_product', 'batches', 'store_id, product_id, expiry, received'],
  ['documents_history', 'documents', 'store_id, kind, created_at'],
  ['ledger_history', 'ledger', 'store_id, created_at'],
  ['stock_history', 'stock_events', 'batch_id, created_at'], ['customer_store', 'customers', 'store_id, name'],
  ['quotes_history', 'quotations', 'store_id, created_at'], ['customer_payments_history', 'customer_payments', 'store_id, customer_id, created_at'],
  ['closing_history', 'cash_closings', 'store_id, business_date'], ['ledger_account_history', 'ledger', 'store_id, account_id, created_at'],
  ['subscription_receipt_review', 'subscription_receipts', 'status, submitted_at'],
  ['public_demo_expiry', 'public_demo_stores', 'expires']
];
const migrations = schema.split(';').map(statement => statement.trim()).filter(Boolean);
function sqlSession(connection, sqlite) {
  return {
    async all(sql, args = []) {
      if (sqlite) return connection.prepare(sql).all(...args);
      const [rows] = await connection.execute(sql, args);
      return rows;
    },
    async one(sql, args = []) { return (await this.all(sql, args))[0]; },
    async run(sql, args = []) {
      if (sqlite) return connection.prepare(sql).run(...args);
      const [result] = await connection.execute(sql, args);
      return result;
    },
    lock: sqlite ? '' : ' FOR UPDATE'
  };
}

export async function openDatabase(config) {
  if (config.DB_HOST) {
    for (const key of ['DB_NAME', 'DB_USER', 'DB_PASSWORD']) {
      if (!config[key]) throw new Error(key + ' is required for the MySQL connection.');
    }
    const { default: mysql } = await import('mysql2/promise');
    const pool = mysql.createPool({
      host: config.DB_HOST, port: Number(config.DB_PORT || 3306), user: config.DB_USER,
      password: config.DB_PASSWORD, database: config.DB_NAME, connectionLimit: 6,
      charset: 'utf8mb4', supportBigNumbers: true, bigNumberStrings: false
    });
    const db = sqlSession(pool, false);
    for (const statement of migrations) {
      await db.run(statement + ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci');
    }
    for (const [name, table, columns] of indexes) {
      try { await db.run('CREATE INDEX ' + name + ' ON ' + table + '(' + columns + ')'); }
      catch (error) { if (error.code !== 'ER_DUP_KEYNAME') throw error; }
    }
    return {
      ...db,
      async transaction(callback) {
        const connection = await pool.getConnection();
        try {
          await connection.beginTransaction();
          const result = await callback(sqlSession(connection, false));
          await connection.commit();
          return result;
        } catch (error) {
          await connection.rollback();
          throw error;
        } finally {
          connection.release();
        }
      },
      close: () => pool.end()
    };
  }
  if (config.NODE_ENV === 'production') throw new Error('DB_HOST must be set in production.');
  const { DatabaseSync } = await import('node:sqlite');
  const path = config.SQLITE_PATH || 'data/store-core.sqlite';
  if (path !== ':memory:') await mkdir(dirname(path), { recursive: true });
  const connection = new DatabaseSync(path);
  connection.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
  connection.exec(schema);
  for (const [name, table, columns] of indexes) {
    connection.exec('CREATE INDEX IF NOT EXISTS ' + name + ' ON ' + table + '(' + columns + ')');
  }
  const session = sqlSession(connection, true);
  let pending = Promise.resolve();
  function serialize(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }
  return {
    all: (...args) => serialize(() => session.all(...args)),
    one: (...args) => serialize(() => session.one(...args)),
    run: (...args) => serialize(() => session.run(...args)),
    transaction: callback => serialize(async () => {
      connection.exec('BEGIN IMMEDIATE');
      try {
        const result = await callback(session);
        connection.exec('COMMIT');
        return result;
      } catch (error) {
        connection.exec('ROLLBACK');
        throw error;
      }
    }),
    close: () => serialize(() => connection.close())
  };
}
