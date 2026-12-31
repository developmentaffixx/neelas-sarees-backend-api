const { Router } = require('express');
const { serializeError } = require('../lib/errorHandler');
const pool = require('../lib/db');
const { authenticate, authorizeAdmin } = require('../middleware/auth.middleware');
const { cuid } = require('../lib/cuid');

/**
 * Category Showcase: an admin-made card in the home "Shop By Category" section that opens a page
 * with two named banners, each holding its own set of sarees. Independent of Festival Sales
 * (own tables, own routes). Sarees keep their real category.
 *
 *   Public : GET /active, GET /by-slug/:slug
 *   Admin  : GET /, POST /, PUT /:id, DELETE /:id,
 *            GET|POST|DELETE /:id/banners/:section/products, DELETE /:id/banners/:section/products/:productId
 */
const router = Router();
const admin = [authenticate, authorizeAdmin];
const MAX_BULK = 2000;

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
  const banner1Name = String(body.banner1Name ?? '').trim();
  const banner2Name = String(body.banner2Name ?? '').trim();
  if (!name || !banner1Name || !banner2Name) return { error: 'Collection name and both banner names are required' };
  if ([name, banner1Name, banner2Name].some((s) => s.length > 120)) return { error: 'Names must be 120 characters or fewer' };
  const cardImage = cleanImage(body.cardImage);
  const banner1Image = cleanImage(body.banner1Image);
  const banner2Image = cleanImage(body.banner2Image);
  if ([cardImage, banner1Image, banner2Image].includes(undefined)) return { error: 'Images must be valid http(s) URLs' };
  if (body.isActive && !cardImage) return { error: 'Upload the category card image before making the collection live' };
  return {
    value: [name, cardImage, banner1Name, banner1Image, banner2Name, banner2Image, body.isActive ? 1 : 0],
  };
}

const PUBLIC_COLUMNS = 'id, name, slug, cardImage, banner1Name, banner1Image, banner2Name, banner2Image';

// ── Public ─────────────────────────────────────────────────────────────────

router.get('/active', async (_req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT ${PUBLIC_COLUMNS} FROM showcases WHERE isActive = 1 AND cardImage IS NOT NULL ORDER BY createdAt ASC`
    );
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ success: true, data: rows });
  } catch (error) { fail(res, error); }
});

router.get('/by-slug/:slug', async (req, res) => {
  try {
    const [rows] = await pool.query(`SELECT ${PUBLIC_COLUMNS} FROM showcases WHERE slug = ? AND isActive = 1`, [req.params.slug]);
    if (rows.length === 0) return res.status(404).json({ success: false, message: 'This collection is not available' });
    res.json({ success: true, data: rows[0] });
  } catch (error) { fail(res, error); }
});

// ── Admin: collections ─────────────────────────────────────────────────────

router.get('/', ...admin, async (_req, res) => {
  try {
    const count = (section) => `(SELECT COUNT(*) FROM showcase_products sp JOIN products p ON p.id = sp.productId AND p.deletedAt IS NULL
      WHERE sp.showcaseId = s.id AND sp.section = ${section})`;
    const [rows] = await pool.query(
      `SELECT s.*, ${count(1)} AS banner1Count, ${count(2)} AS banner2Count FROM showcases s ORDER BY s.createdAt DESC`
    );
    res.json({ success: true, data: rows });
  } catch (error) { fail(res, error); }
});

router.post('/', ...admin, async (req, res) => {
  try {
    const { value, error } = readBody(req.body || {});
    if (error) return res.status(400).json({ success: false, message: error });
    const id = cuid('sc_');
    const slug = await uniqueSlug(slugify(value[0]));
    await pool.query(
      'INSERT INTO showcases (id, slug, name, cardImage, banner1Name, banner1Image, banner2Name, banner2Image, isActive) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, slug, ...value]
    );
    res.status(201).json({ success: true, data: { id, slug } });
  } catch (error) { fail(res, error); }
});

router.put('/:id', ...admin, async (req, res) => {
  try {
    const { value, error } = readBody(req.body || {});
    if (error) return res.status(400).json({ success: false, message: error });
    const [existing] = await pool.query('SELECT name, slug FROM showcases WHERE id = ?', [req.params.id]);
    if (existing.length === 0) return res.status(404).json({ success: false, message: 'Collection not found' });
    // The page address follows a rename; otherwise shared links keep working
    const slug = existing[0].name === value[0] ? existing[0].slug : await uniqueSlug(slugify(value[0]), req.params.id);
    await pool.query(
      'UPDATE showcases SET slug = ?, name = ?, cardImage = ?, banner1Name = ?, banner1Image = ?, banner2Name = ?, banner2Image = ?, isActive = ? WHERE id = ?',
      [slug, ...value, req.params.id]
    );
    res.json({ success: true, data: { id: req.params.id, slug } });
  } catch (error) { fail(res, error); }
});

router.delete('/:id', ...admin, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM showcase_products WHERE showcaseId = ?', [req.params.id]);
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

// Only banner 1 and banner 2 exist
router.param('section', (req, res, next, value) => {
  if (value !== '1' && value !== '2') return res.status(404).json({ success: false, message: 'Banner not found' });
  next();
});

router.get(PRODUCTS, ...admin, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT p.id, p.name, p.sku, p.price, p.images, p.isActive, c.name AS categoryName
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
    const [found] = await pool.query('SELECT id FROM showcases WHERE id = ?', [req.params.id]);
    if (found.length === 0) return res.status(404).json({ success: false, message: 'Collection not found' });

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
