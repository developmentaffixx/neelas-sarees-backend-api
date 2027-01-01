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

/**
 * Festival sales: admin-managed, time-limited collections. A saree can belong to many festivals
 * without leaving its category. Collation follows the products table so joins never raise
 * "Illegal mix of collations".
 */
async function ensureFestivalTables() {
  if (!(await tableExists('products'))) return;
  const [rows] = await pool.query(
    'SELECT TABLE_COLLATION AS c FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? LIMIT 1',
    ['products']
  );
  const collation = /^[a-z0-9_]+$/i.test(rows[0]?.c || '') ? rows[0].c : 'utf8mb4_unicode_ci';
  const charset = collation.split('_')[0];
  await pool.query(`CREATE TABLE IF NOT EXISTS festival_sales (
    id VARCHAR(36) NOT NULL,
    name VARCHAR(120) NOT NULL,
    slug VARCHAR(140) NOT NULL,
    tagline VARCHAR(255) NULL DEFAULT NULL,
    bannerImage TEXT NULL,
    mobileBannerImage TEXT NULL,
    isActive TINYINT(1) NOT NULL DEFAULT 0,
    sortOrder INT NOT NULL DEFAULT 0,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY festival_sales_slug_key (slug)
  ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}`);
  await pool.query(`CREATE TABLE IF NOT EXISTS festival_sale_products (
    festivalId VARCHAR(36) NOT NULL,
    productId VARCHAR(36) NOT NULL,
    addedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (festivalId, productId),
    KEY festival_sale_products_product_idx (productId)
  ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}`);
  await pool.query(`CREATE TABLE IF NOT EXISTS showcases (
    id VARCHAR(36) NOT NULL,
    name VARCHAR(120) NOT NULL,
    slug VARCHAR(140) NOT NULL,
    cardImage TEXT NULL,
    banner1Name VARCHAR(120) NULL,
    banner1Image TEXT NULL,
    banner2Name VARCHAR(120) NULL,
    banner2Image TEXT NULL,
    isActive TINYINT(1) NOT NULL DEFAULT 0,
    createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY showcases_slug_key (slug)
  ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}`);
  await pool.query(`CREATE TABLE IF NOT EXISTS showcase_products (
    showcaseId VARCHAR(36) NOT NULL,
    section TINYINT NOT NULL,
    productId VARCHAR(36) NOT NULL,
    addedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (showcaseId, section, productId),
    KEY showcase_products_product_idx (productId)
  ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}`);
  // Banners of a showcase (up to 6). `section` is the number showcase_products points at.
  await pool.query(`CREATE TABLE IF NOT EXISTS showcase_banners (
    showcaseId VARCHAR(36) NOT NULL,
    section TINYINT NOT NULL,
    name VARCHAR(120) NOT NULL,
    image TEXT NULL,
    sortOrder INT NOT NULL DEFAULT 0,
    PRIMARY KEY (showcaseId, section)
  ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}`);
  // The old fixed two-banner columns are no longer written; allow NULL so new collections can be saved
  for (const col of ['banner1Name', 'banner2Name']) {
    await pool.query(`ALTER TABLE showcases MODIFY \`${col}\` VARCHAR(120) NULL`);
  }
  // Copy legacy banners 1 and 2 once: only collections that have no banner rows at all.
  // (A collection always keeps at least one banner once saved, so a removed banner is never restored.)
  await pool.query(
    `INSERT INTO showcase_banners (showcaseId, section, name, image, sortOrder)
     SELECT s.id, 1, s.banner1Name, s.banner1Image, 0 FROM showcases s
       WHERE s.banner1Name IS NOT NULL AND s.banner1Name <> ''
         AND NOT EXISTS (SELECT 1 FROM showcase_banners b WHERE b.showcaseId = s.id)
     UNION ALL
     SELECT s.id, 2, s.banner2Name, s.banner2Image, 1 FROM showcases s
       WHERE s.banner2Name IS NOT NULL AND s.banner2Name <> ''
         AND NOT EXISTS (SELECT 1 FROM showcase_banners b WHERE b.showcaseId = s.id)`
  );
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
  try {
    await ensureFestivalTables();
  } catch (err) {
    failed.push(`festival tables: ${err.sqlMessage || err.message}`);
  }
  if (applied.length) console.log(`[Migrations] applied: ${applied.join(', ')}`);
  if (failed.length) console.error(`[Migrations] FAILED:\n  ${failed.join('\n  ')}`);
  return { applied, failed };
}

module.exports = { runMigrations };