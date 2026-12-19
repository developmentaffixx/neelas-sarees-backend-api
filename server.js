require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');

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

const app = express();
const PORT = process.env.PORT || 5000;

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

const corsOptions = {
  origin: (origin, callback) => {
    // Allow server-to-server or tools with no origin header
    if (!origin) return callback(null, true);
    // Allow any matching origin or subdomains
    if (allowedOrigins.some(allowed => origin === allowed || origin.startsWith(allowed) || allowed.startsWith(origin))) {
      return callback(null, true);
    }
    // Allow affixxmedia subdomains
    if (origin.endsWith('.affixxmedia.com') || origin.endsWith('.neelassarees.com')) {
      return callback(null, true);
    }
    return callback(null, true);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
};

app.use(cors(corsOptions));
app.options(/(.*)/, cors(corsOptions));
app.use(morgan('dev'));
app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ extended: true, limit: '100mb' }));
app.use(cookieParser());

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
  console.error('Unhandled server error:', err);
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal Server Error'
  });
});

app.listen(PORT, '0.0.0.0', (err) => {
  if (err) {
    console.error(`[Server] Failed to start on port ${PORT}: ${err.code === 'EADDRINUSE' ? 'port already in use. Stop the other process or change PORT in .env' : err.message}`);
    process.exit(1);
  }
  console.log(`Server running on http://localhost:${PORT} and http://192.168.0.186:${PORT}`);
});

module.exports = app;
