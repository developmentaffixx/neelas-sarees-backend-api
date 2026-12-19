const pool = require('./db');

/**
 * Idempotent schema upgrades, run once at startup (before the server accepts traffic).
 *
 * Previously these ALTER statements were fired-and-forgotten at module import time, in parallel and with
 * errors swallowed. A failed/raced ALTER left columns missing (e.g. products.deletedAt) and every
 * /api/products request then returned 500. Here they run sequentially, are checked against
 * INFORMATION_SCHEMA, and failures are logged.
 */
const COLUMNS = [
  ['products', 'deletedAt', 'DATETIME NULL DEFAULT NULL'],
  ['order_items', 'sku', 'VARCHAR(100) NULL DEFAULT NULL'],
  ['categories', 'parentId', 'VARCHAR(36) NULL DEFAULT NULL AFTER id'],
  ['categories', 'sku', 'VARCHAR(100) NULL DEFAULT NULL AFTER name'],
  ['categories', 'careInstructions', 'TEXT NULL DEFAULT NULL AFTER description'],
  ['categories', 'deletedAt', 'DATETIME NULL DEFAULT NULL AFTER isActive'],
];

// Unique SKU indexes that must not exist (several colour variants share one design SKU)
const DROP_INDEXES = [
  ['products', 'products_sku_key'],
  ['products', 'sku'],
];

async function columnExists(table, column) {
  const [rows] = await pool.query(
    'SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1',
    [table, column]
  );
  return rows.length > 0;
}

async function tableExists(table) {
  const [rows] = await pool.query(
    'SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1',
    [table]
  );
  return rows.length > 0;
}

async function indexExists(table, index) {
  const [rows] = await pool.query(
    'SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1',
    [table, index]
  );
  return rows.length > 0;
}

async function runMigrations() {
  const applied = [];
  const failed = [];
  for (const [table, column, ddl] of COLUMNS) {
    try {
      if (!(await tableExists(table)) || (await columnExists(table, column))) continue;
      await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${ddl}`);
      applied.push(`${table}.${column}`);
    } catch (err) {
      failed.push(`${table}.${column}: ${err.sqlMessage || err.message}`);
    }
  }
  for (const [table, index] of DROP_INDEXES) {
    try {
      if (!(await tableExists(table)) || !(await indexExists(table, index))) continue;
      await pool.query(`ALTER TABLE \`${table}\` DROP INDEX \`${index}\``);
      applied.push(`drop index ${table}.${index}`);
    } catch (err) {
      failed.push(`drop index ${table}.${index}: ${err.sqlMessage || err.message}`);
    }
  }
  if (applied.length) console.log(`[Migrations] applied: ${applied.join(', ')}`);
  if (failed.length) console.error(`[Migrations] FAILED:\n  ${failed.join('\n  ')}`);
  return { applied, failed };
}

module.exports = { runMigrations };