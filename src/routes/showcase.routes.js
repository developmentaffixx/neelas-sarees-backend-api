const { Router } = require('express');
const { serializeError } = require('../lib/errorHandler');
const pool = require('../lib/db');
const { authenticate, authorizeAdmin } = require('../middleware/auth.middleware');
const { cuid } = require('../lib/cuid');

/**
 * Category Showcase: an admin-made card in the home "Shop By Category" section that opens a page
 * with up to 6 named banners, each holding its own set of sarees. Independent of Festival Sales
 * (own tables, own routes). Sarees keep their real category.
 *
 *   Public : GET /active, GET /by-slug/:slug
 *   Admin  : GET /, POST /, PUT /:id, DELETE /:id,
 *            GET|POST|DELETE /:id/banners/:section/products, DELETE /:id/banners/:section/products/:productId
 *
 * A banner is identified by its `section` number inside the collection (kept stable when other banners
 * are removed, so saved links and saree assignments keep working).
 */
const router = Router();
const admin = [authenticate, authorizeAdmin];
const MAX_BULK = 2000;
const MAX_BANNERS = 6;
const MAX_SECTION = 20;

const fail = (res, error) =>
  res.status(500).json({ success: false, message: 'Server error', error: serializeError(error) });

const slugify = (s) =>
  String(s).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100);

async function uniqueSlug(base, excludeId = '') {
  const root = base || 'collection';
  let slug = root;
  for (let n = 2; n < 500; n++) {
    const [rows] = await pool.query('SELECT id FROM showcases WHERE slug = ? AND id <> ?', [slug, excludeId]);
    if (rows.length === 0) return slug;
    slug = `${root}-${n}`;
  }
  return `${root}-${Date.now()}`;
}

// http(s) URL or empty; undefined means invalid
const cleanImage = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  return /^https?:\/\//i.test(s) && s.length <= 2000 ? s : undefined;
};

function readBody(body) {
  const name = String(body.name ?? '').trim();
  if (!name) return { error: 'Collection name is required' };
  if (name.length > 120) return { error: 'Names must be 120 characters or fewer' };
  const list = Array.isArray(body.banners) ? body.banners : [];
  if (list.length < 1) return { error: 'Add at least one banner' };
  if (list.length > MAX_BANNERS) return { error: `A collection can have at most ${MAX_BANNERS} banners` };

  const banners = [];
  const used = new Set();
  for (const b of list) {
    const bName = String(b?.name ?? '').trim();
    if (!bName) return { error: 'Every banner needs a name' };
    if (bName.length > 120) return { error: 'Names must be 120 characters or fewer' };
    const image = cleanImage(b?.image);
    if (image === undefined) return { error: 'Images must be valid http(s) URLs' };
    let section = Number(b?.section);
    if (!Number.isInteger(section) || section < 1 || section > MAX_SECTION) section = null;
    if (section !== null && used.has(section)) return { error: 'Duplicate banner' };
    if (section !== null) used.add(section);
    banners.push({ section, name: bName, image });
  }
  // New banners take the smallest free number
  for (const b of banners) {
    if (b.section !== null) continue;
    let n = 1;
    while (used.has(n)) n++;
    b.section = n;
    used.add(n);
  }
  // The home card has no upload of its own: it uses the first banner image
  const cardImage = banners.find((b) => b.image)?.image ?? null;
  return { value: { name, cardImage, isActive: body.isActive ? 1 : 0, banners } };
}

/** Replace a collection's banners. Sarees under removed banners are unlinked (they stay in their categories). */
async function saveBanners(conn, showcaseId, banners) {
  const keep = banners.map((b) => b.section);
  await conn.query('DELETE FROM showcase_products WHERE showcaseId = ? AND section NOT IN (?)', [showcaseId, keep]);
  await conn.query('DELETE FROM showcase_banners WHERE showcaseId = ? AND section NOT IN (?)', [showcaseId, keep]);
  for (const [i, b] of banners.entries()) {
    await conn.query(
      `INSERT INTO showcase_banners (showcaseId, section, name, image, sortOrder) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), image = VALUES(image), sortOrder = VALUES(sortOrder)`,
      [showcaseId, b.section, b.name, b.image, i]
    );
  }
}

const PUBLIC_COLUMNS = 'id, name, slug, cardImage';

/** Adds `banners: [{ section, name, image, productCount? }]` to each collection row */
async function withBanners(rows, { counts = false } = {}) {
  if (rows.length === 0) return rows;
  const countSql = counts
    ? `, (SELECT COUNT(*) FROM showcase_products sp JOIN products p ON p.id = sp.productId AND p.deletedAt IS NULL
         WHERE sp.showcaseId = b.showcaseId AND sp.section = b.section) AS productCount`
    : '';
  const [banners] = await pool.query(
    `SELECT b.showcaseId, b.section, b.name, b.image${countSql} FROM showcase_banners b
     WHERE b.showcaseId IN (?) ORDER BY b.sortOrder ASC, b.section ASC`,
    [rows.map((r) => r.id)]
  );
  return rows.map((r) => ({
    ...r,
    banners: banners
      .filter((b) => b.showcaseId === r.id)
      .map(({ showcaseId: _showcaseId, ...rest }) => rest),
  }));
}

// ── Public ─────────────────────────────────────────────────────────────────

router.get('/active', async (_req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT ${PUBLIC_COLUMNS} FROM showcases WHERE isActive = 1 ORDER BY createdAt ASC`
    );
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ success: true, data: await withBanners(rows) });
  } catch (error) { fail(res, error); }
});

router.get('/by-slug/:slug', async (req, res) => {
  try {
    const [rows] = await pool.query(`SELECT ${PUBLIC_COLUMNS} FROM showcases WHERE slug = ? AND isActive = 1`, [req.params.slug]);
    if (rows.length === 0) return res.status(404).json({ success: false, message: 'This collection is not available' });
    res.json({ success: true, data: (await withBanners(rows))[0] });
  } catch (error) { fail(res, error); }
});

// ── Admin: collections ─────────────────────────────────────────────────────

router.get('/', ...admin, async (_req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, name, slug, cardImage, isActive, createdAt FROM showcases ORDER BY createdAt DESC'
    );
    res.json({ success: true, data: await withBanners(rows, { counts: true }) });
  } catch (error) { fail(res, error); }
});

router.post('/', ...admin, async (req, res) => {
  const { value, error } = readBody(req.body || {});
  if (error) return res.status(400).json({ success: false, message: error });
  const conn = await pool.getConnection();
  try {
    const id = cuid('sc_');
    const slug = await uniqueSlug(slugify(value.name));
    await conn.beginTransaction();
    await conn.query(
      'INSERT INTO showcases (id, slug, name, cardImage, isActive) VALUES (?, ?, ?, ?, ?)',
      [id, slug, value.name, value.cardImage, value.isActive]
    );
    await saveBanners(conn, id, value.banners);
    await conn.commit();
    res.status(201).json({ success: true, data: { id, slug } });
  } catch (err) {
    await conn.rollback();
    fail(res, err);
  } finally { conn.release(); }
});

router.put('/:id', ...admin, async (req, res) => {
  const { value, error } = readBody(req.body || {});
  if (error) return res.status(400).json({ success: false, message: error });
  const conn = await pool.getConnection();
  try {
    const [existing] = await pool.query('SELECT name, slug FROM showcases WHERE id = ?', [req.params.id]);
    if (existing.length === 0) return res.status(404).json({ success: false, message: 'Collection not found' });
    // The page address follows a rename; otherwise shared links keep working
    const slug = existing[0].name === value.name ? existing[0].slug : await uniqueSlug(slugify(value.name), req.params.id);
    await conn.beginTransaction();
    await conn.query(
      'UPDATE showcases SET slug = ?, name = ?, cardImage = ?, isActive = ? WHERE id = ?',
      [slug, value.name, value.cardImage, value.isActive, req.params.id]
    );
    await saveBanners(conn, req.params.id, value.banners);
    await conn.commit();
    res.json({ success: true, data: { id: req.params.id, slug } });
  } catch (err) {
    await conn.rollback();
    fail(res, err);
  } finally { conn.release(); }
});

router.delete('/:id', ...admin, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM showcase_products WHERE showcaseId = ?', [req.params.id]);
    await conn.query('DELETE FROM showcase_banners WHERE showcaseId = ?', [req.params.id]);
    const [r] = await conn.query('DELETE FROM showcases WHERE id = ?', [req.params.id]);
    await conn.commit();
    if (!r.affectedRows) return res.status(404).json({ success: false, message: 'Collection not found' });
    res.json({ success: true, message: 'Collection deleted. The sarees stay in their categories.' });
  } catch (error) {
    await conn.rollback();
    fail(res, error);
  } finally { conn.release(); }
});

// ── Admin: sarees under each banner ────────────────────────────────────────

const PRODUCTS = '/:id/banners/:section/products';

// Banner numbers are whole numbers from 1 to MAX_SECTION
router.param('section', (req, res, next, value) => {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > MAX_SECTION) {
    return res.status(404).json({ success: false, message: 'Banner not found' });
  }
  next();
});

router.get(PRODUCTS, ...admin, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT p.id, p.name, p.sku, p.price, p.comparePrice, p.images, p.isActive, c.name AS categoryName
       FROM showcase_products sp
       JOIN products p ON p.id = sp.productId AND p.deletedAt IS NULL
       LEFT JOIN categories c ON c.id = p.categoryId
       WHERE sp.showcaseId = ? AND sp.section = ?
       ORDER BY sp.addedAt DESC`,
      [req.params.id, Number(req.params.section)]
    );
    const data = rows.map((r) => {
      let images = [];
      try { images = typeof r.images === 'string' ? JSON.parse(r.images) : r.images || []; } catch { images = []; }
      return { ...r, images: Array.isArray(images) ? images : [] };
    });
    res.json({ success: true, data });
  } catch (error) { fail(res, error); }
});

router.post(PRODUCTS, ...admin, async (req, res) => {
  try {
    const idList = (v) =>
      Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))].slice(0, MAX_BULK) : [];
    const [banner] = await pool.query(
      'SELECT 1 FROM showcase_banners WHERE showcaseId = ? AND section = ?',
      [req.params.id, Number(req.params.section)]
    );
    if (banner.length === 0) return res.status(404).json({ success: false, message: 'Banner not found' });

    const productIds = idList(req.body?.productIds);
    const categoryIds = idList(req.body?.categoryIds);
    const ids = new Set();
    if (productIds.length) {
      const [rows] = await pool.query('SELECT id FROM products WHERE id IN (?) AND deletedAt IS NULL', [productIds]);
      rows.forEach((r) => ids.add(r.id));
    }
    if (categoryIds.length) {
      const [rows] = await pool.query(
        `SELECT id FROM products WHERE deletedAt IS NULL AND categoryId IN (
           SELECT id FROM categories WHERE id IN (?) OR parentId IN (?))`,
        [categoryIds, categoryIds]
      );
      rows.forEach((r) => ids.add(r.id));
    }
    if (ids.size === 0) return res.status(400).json({ success: false, message: 'Choose at least one saree or category' });

    const values = [...ids].map((pid) => [req.params.id, Number(req.params.section), pid]);
    const [r] = await pool.query('INSERT IGNORE INTO showcase_products (showcaseId, section, productId) VALUES ?', [values]);
    res.json({ success: true, added: r.affectedRows, message: `${r.affectedRows} saree(s) added` });
  } catch (error) { fail(res, error); }
});

router.delete(PRODUCTS, ...admin, async (req, res) => {
  try {
    const [r] = await pool.query('DELETE FROM showcase_products WHERE showcaseId = ? AND section = ?', [req.params.id, Number(req.params.section)]);
    res.json({ success: true, removed: r.affectedRows });
  } catch (error) { fail(res, error); }
});

router.delete(`${PRODUCTS}/:productId`, ...admin, async (req, res) => {
  try {
    const [r] = await pool.query(
      'DELETE FROM showcase_products WHERE showcaseId = ? AND section = ? AND productId = ?',
      [req.params.id, Number(req.params.section), req.params.productId]
    );
    res.json({ success: true, removed: r.affectedRows });
  } catch (error) { fail(res, error); }
});

module.exports = router;
