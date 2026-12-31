require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const { runMigrations } = require('./src/lib/migrate');

const authRoutes = require('./src/routes/auth.routes');
const productRoutes = require('./src/routes/product.routes');
const categoryRoutes = require('./src/routes/category.routes');
const cartRoutes = require('./src/routes/cart.routes');
const wishlistRoutes = require('./src/routes/wishlist.routes');
const orderRoutes = require('./src/routes/order.routes');
const couponRoutes = require('./src/routes/coupon.routes');
const reviewRoutes = require('./src/routes/review.routes');
const uploadRoutes = require('./src/routes/upload.routes');
const adminRoutes = require('./src/routes/admin.routes');
const analyticsRoutes = require('./src/routes/analytics.routes');
const userRoutes = require('./src/routes/user.routes');
const testimonialRoutes = require('./src/routes/testimonial.routes');
const paymentRoutes = require('./src/routes/payment.routes');
const inventoryRoutes = require('./src/routes/inventory.routes');
const customerRoutes = require('./src/routes/customer.routes');
const shippingRoutes = require('./src/routes/shipping.routes');
const notificationRoutes = require('./src/routes/notification.routes');
const manualInvoiceRoutes = require('./src/routes/manual-invoice.routes');
const sitemapRoutes = require('./src/routes/sitemap.routes');
const festivalRoutes = require('./src/routes/festival.routes');
const showcaseRoutes = require('./src/routes/showcase.routes');

const app = express();
const PORT = process.env.PORT || 5000;

// Behind Nginx/Cloudflare, set TRUST_PROXY=1 so req.ip, req.protocol and rate limits use the real client
if (process.env.TRUST_PROXY) {
  app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);
}

// Security & middleware
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

const allowedOrigins = [
  process.env.FRONTEND_URL,
  'http://localhost:3000',
  'http://localhost:5173',
  'http://192.168.0.186:5173',
  'http://192.168.0.186:3000',
  'http://192.168.0.186:5000',
  'https://neelassarees.com',
  'https://www.neelassarees.com',
  'https://poc.affixxmedia.com',
].filter(Boolean);

const isProd = process.env.NODE_ENV === 'production';
const TRUSTED_SUFFIXES = ['.neelassarees.com', '.affixxmedia.com'];
// localhost and private-LAN origins (phones/other laptops on the same Wi-Fi) are only allowed outside production
const DEV_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;

function isAllowedOrigin(origin) {
  if (allowedOrigins.includes(origin)) return true;
  try {
    const { protocol, hostname } = new URL(origin);
    if (protocol === 'https:' && TRUSTED_SUFFIXES.some((s) => hostname.endsWith(s))) return true;
  } catch {
    return false;
  }
  return !isProd && DEV_ORIGIN.test(origin);
}

const corsOptions = {
  origin: (origin, callback) => {
    // Same-origin / server-to-server / curl requests carry no Origin header
    if (!origin) return callback(null, true);
    if (isAllowedOrigin(origin)) return callback(null, true);
    return callback(null, false); // browser blocks it; no 500 error
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
};
app.use(cors(corsOptions));
app.options(/(.*)/, cors(corsOptions));
app.use(morgan('dev'));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(cookieParser());

// Global API rate limit (auth routes have their own stricter limits)
app.use('/api', rateLimit({ windowMs: 60 * 1000, max: Number(process.env.API_RATE_LIMIT) || 300, standardHeaders: true, legacyHeaders: false, message: { success: false, message: 'Too many requests. Please slow down.' } }));

// Short shared cache for public catalogue reads (browsers + CDN); never for authenticated requests
app.use(['/api/products', '/api/categories', '/api/testimonials'], (req, res, next) => {
  if (req.method === 'GET' && !req.headers.authorization && !req.cookies?.accessToken) {
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
  }
  next();
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/wishlist', wishlistRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/coupons', couponRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/admin/analytics', analyticsRoutes);
app.use('/api/users', userRoutes);
app.use('/api/testimonials', testimonialRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/shipping', shippingRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/manual-invoices', manualInvoiceRoutes);
app.use('/api/festivals', festivalRoutes);
app.use('/api/showcases', showcaseRoutes);
app.use('/api', sitemapRoutes);
app.use('/', sitemapRoutes);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', message: "Neela's Sarees API is running" });
});

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ success: false, message: 'Route not found' });
});

// Error handler
app.use((err, _req, res, _next) => {
  const status = err.status || 500;
  if (status >= 500) console.error('Unhandled server error:', err);
  res.status(status).json({
    success: false,
    // Don't leak internals (SQL, stack hints) on 5xx in production
    message: status >= 500 && isProd ? 'Internal Server Error' : err.message || 'Internal Server Error',
  });
});

// Bring the schema up to date first, then accept traffic
runMigrations()
  .catch((e) => console.error('[Migrations] crashed:', e))
  .finally(() => {
    app.listen(PORT, '0.0.0.0', (err) => {
      if (err) {
        console.error(`[Server] Failed to start on port ${PORT}: ${err.code === 'EADDRINUSE' ? 'port already in use. Stop the other process or change PORT in .env' : err.message}`);
        process.exit(1);
      }
      console.log(`Server running on http://localhost:${PORT} and http://192.168.0.186:${PORT}`);
    });
  });

module.exports = app;
