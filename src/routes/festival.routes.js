const { Router } = require('express');
const { serializeError } = require('../lib/errorHandler');
const pool = require('../lib/db');
const { authenticate, authorizeAdmin } = require('../middleware/auth.middleware');
const { cuid } = require('../lib/cuid');

/**
 * Festival sales: admin-managed collections (e.g. "New Year Sale").
 * A saree joins a festival through festival_sale_products and keeps its own category.
 *
 *   Public : GET /active, GET /by-slug/:slug
 *   Admin  : GET /, POST /, PUT /:id, DELETE /:id,
 *            GET /:id/products, POST /:id/products, DELETE /:id/products, DELETE /:id/products/:productId
 */
const router = Router();
const admin = [authenticate, authorizeAdmin];

const MAX_BULK = 2000;

const fail = (res, error) =>
  res.status(500).json({ success: false, message: 'Server error', error: serializeError(error) });

const slugify = (s) =>
  String(s)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);

async function uniqueSlug(base, excludeId = null) {
  const root = base || 'festival-sale';
  let slug = root;
  for (let n = 2; n < 500; n++) {
    const [rows] = await pool.query('SELECT id FROM festival_sales WHERE slug = ?' + (excludeId ? ' AND id <> ?' : ''), excludeId ? [slug, excludeId] : [slug]);
    if (rows.length === 0) return slug;
    slug = `${root}-${n}`;
  }
  return `${root}-${Date.now()}`;
}

// Only http(s) URLs (Cloudinary) or empty are accepted for banner images
const cleanImage = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  return /^https?:\/\//i.test(s) && s.length <= 2000 ? s : undefined; // undefined = invalid
};

function readBody(body) {
  const name = String(body.name ?? '').trim();
  const tagline = String(body.tagline ?? '').trim();
  if (!name) return { error: 'Festival name is required' };
  if (name.length > 120) return { error: 'Festival name must be 120 characters or fewer' };
  if (tagline.length > 255) return { error: 'Tagline must be 255 characters or fewer' };
  const bannerImage = cleanImage(body.bannerImage);
  const mobileBannerImage = cleanImage(body.mobileBannerImage);
  if (bannerImage === undefined || mobileBannerImage === undefined) return { error: 'Banner image must be a valid http(s) URL' };
  return {
    value: { name, tagline: tagline || null, bannerImage, mobileBannerImage, isActive: body.isActive ? 1 : 0 },
  };
}

const idList = (v) =>
  Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))].slice(0, MAX_BULK) : [];

// ── Public ─────────────────────────────────────────────────────────────────

// Active festivals that have at least one visible saree (drives the home hero banners)
router.get('/active', async (_req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT f.id, f.name, f.slug, f.tagline, f.bannerImage, f.mobileBannerImage, COUNT(p.id) AS productCount
       FROM festival_sales f
       JOIN festival_sale_products fp ON fp.festivalId = f.id
       JOIN products p ON p.id = fp.productId AND p.isActive = 1 AND p.deletedAt IS NULL
       WHERE f.isActive = 1
       GROUP BY f.id
       ORDER BY f.sortOrder ASC, f.createdAt DESC`
    );
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ success: true, data: rows });
  } catch (error) { fail(res, error); }
});

router.get('/by-slug/:slug', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, name, slug, tagline, bannerImage, mobileBannerImage FROM festival_sales WHERE slug = ? AND isActive = 1',
      [req.params.slug]
    );
    if (rows.length === 0) return res.status(404).json({ success: false, message: 'This sale is not available' });
    res.json({ success: true, data: rows[0] });
  } catch (error) { fail(res, error); }
});

// ── Admin ──────────────────────────────────────────────────────────────────

router.get('/', ...admin, async (_req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT f.*, (
         SELECT COUNT(*) FROM festival_sale_products fp
         JOIN products p ON p.id = fp.productId AND p.deletedAt IS NULL
         WHERE fp.festivalId = f.id
       ) AS productCount
       FROM festival_sales f ORDER BY f.isActive DESC, f.sortOrder ASC, f.createdAt DESC`
    );
    res.json({ success: true, data: rows });
  } catch (error) { fail(res, error); }
});

router.post('/', ...admin, async (req, res) => {
  try {
    const { value, error } = readBody(req.body || {});
    if (error) return res.status(400).json({ success: false, message: error });
    const id = cuid('fs_');
    const slug = await uniqueSlug(slugify(value.name));
    await pool.query(
      'INSERT INTO festival_sales (id, name, slug, tagline, bannerImage, mobileBannerImage, isActive) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, value.name, slug, value.tagline, value.bannerImage, value.mobileBannerImage, value.isActive]
    );
    const [rows] = await pool.query('SELECT * FROM festival_sales WHERE id = ?', [id]);
    res.status(201).json({ success: true, data: { ...rows[0], productCount: 0 } });
  } catch (error) { fail(res, error); }
});

// Renaming keeps the same page address by default, so shared links survive reusing a festival for the next season
// (send regenerateSlug: true to move the sale to a new address that matches the new name).
router.put('/:id', ...admin, async (req, res) => {
  try {
    const { value, error } = readBody(req.body || {});
    if (error) return res.status(400).json({ success: false, message: error });
    const [existing] = await pool.query('SELECT id, slug FROM festival_sales WHERE id = ?', [req.params.id]);
    if (existing.length === 0) return res.status(404).json({ success: false, message: 'Festival not found' });
    const slug = req.body.regenerateSlug ? await uniqueSlug(slugify(value.name), req.params.id) : existing[0].slug;
    await pool.query(
      'UPDATE festival_sales SET name = ?, slug = ?, tagline = ?, bannerImage = ?, mobileBannerImage = ?, isActive = ? WHERE id = ?',
      [value.name, slug, value.tagline, value.bannerImage, value.mobileBannerImage, value.isActive, req.params.id]
    );
    const [rows] = await pool.query('SELECT * FROM festival_sales WHERE id = ?', [req.params.id]);
    res.json({ success: true, data: rows[0] });
  } catch (error) { fail(res, error); }
});

router.delete('/:id', ...admin, async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM festival_sale_products WHERE festivalId = ?', [req.params.id]);
    const [r] = await conn.query('DELETE FROM festival_sales WHERE id = ?', [req.params.id]);
    await conn.commit();
    if (!r.affectedRows) return res.status(404).json({ success: false, message: 'Festival not found' });
    res.json({ success: true, message: 'Festival deleted. The sarees stay in their categories.' });
  } catch (error) {
    await conn.rollback();
    fail(res, error);
  } finally { conn.release(); }
});

// Sarees currently in a festival (for the admin manager)
router.get('/:id/products', ...admin, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT p.id, p.name, p.sku, p.price, p.comparePrice, p.images, p.isActive, p.stock, c.name AS categoryName, fp.addedAt
       FROM festival_sale_products fp
       JOIN products p ON p.id = fp.productId AND p.deletedAt IS NULL
       LEFT JOIN categories c ON c.id = p.categoryId
       WHERE fp.festivalId = ?
       ORDER BY fp.addedAt DESC`,
      [req.params.id]
    );
    const data = rows.map((r) => {
      let images = [];
      try { images = typeof r.images === 'string' ? JSON.parse(r.images) : r.images || []; } catch { images = []; }
      return { ...r, images: Array.isArray(images) ? images : [] };
    });
    res.json({ success: true, data });
  } catch (error) { fail(res, error); }
});

// Add sarees by id and/or by whole category (sub-categories included). Re-adding is a no-op.
router.post('/:id/products', ...admin, async (req, res) => {
  try {
    const [fest] = await pool.query('SELECT id FROM festival_sales WHERE id = ?', [req.params.id]);
    if (fest.length === 0) return res.status(404).json({ success: false, message: 'Festival not found' });

    const productIds = idList(req.body?.productIds);
    const categoryIds = idList(req.body?.categoryIds);
    if (productIds.length === 0 && categoryIds.length === 0) {
      return res.status(400).json({ success: false, message: 'Choose at least one saree or category' });
    }

    const ids = new Set();
    if (productIds.length) {
      const [rows] = await pool.query('SELECT id FROM products WHERE id IN (?) AND deletedAt IS NULL', [productIds]);
      rows.forEach((r) => ids.add(r.id));
    }
    if (categoryIds.length) {
      const [rows] = await pool.query(
        `SELECT p.id FROM products p
         WHERE p.deletedAt IS NULL AND p.categoryId IN (
           SELECT id FROM categories WHERE id IN (?) OR parentId IN (?)
         )`,
        [categoryIds, categoryIds]
      );
      rows.forEach((r) => ids.add(r.id));
    }
    if (ids.size === 0) return res.status(400).json({ success: false, message: 'No matching sarees found' });

    const values = [...ids].map((pid) => [req.params.id, pid]);
    const [r] = await pool.query('INSERT IGNORE INTO festival_sale_products (festivalId, productId) VALUES ?', [values]);
    res.json({ success: true, added: r.affectedRows, requested: ids.size, message: `${r.affectedRows} saree(s) added` });
  } catch (error) { fail(res, error); }
});

// Remove every saree (end of a festival)
router.delete('/:id/products', ...admin, async (req, res) => {
  try {
    const [r] = await pool.query('DELETE FROM festival_sale_products WHERE festivalId = ?', [req.params.id]);
    res.json({ success: true, removed: r.affectedRows, message: `${r.affectedRows} saree(s) removed from the sale` });
  } catch (error) { fail(res, error); }
});

router.delete('/:id/products/:productId', ...admin, async (req, res) => {
  try {
    const [r] = await pool.query('DELETE FROM festival_sale_products WHERE festivalId = ? AND productId = ?', [req.params.id, req.params.productId]);
    res.json({ success: true, removed: r.affectedRows });
  } catch (error) { fail(res, error); }
});

module.exports = router;
