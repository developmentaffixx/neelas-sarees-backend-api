const jwt = require('jsonwebtoken');
const pool = require('../lib/db');

const authenticate = async (req, res, next) => {
  try {
    const token =
      req.cookies?.accessToken ||
      req.headers.authorization?.split(' ')[1];

    if (!token) {
      res.status(401).json({ success: false, message: 'Access token required' });
      return;
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const [rows] = await pool.query('SELECT id, role FROM users WHERE id = ?', [decoded.id]);
    if (rows.length === 0) {
      res.status(401).json({ success: false, message: 'User not found' });
      return;
    }

    // Use the live DB role, not the one baked into the token, so demoted admins lose access immediately
    req.user = { id: rows[0].id, role: rows[0].role };
    next();
  } catch {
    res.status(401).json({ success: false, message: 'Invalid or expired token' });
  }
};

const optionalAuthenticate = async (req, _res, next) => {
  try {
    const token =
      req.cookies?.accessToken ||
      req.headers.authorization?.split(' ')[1];

    if (!token) {
      req.user = null;
      return next();
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const [rows] = await pool.query('SELECT id, role FROM users WHERE id = ?', [decoded.id]);
    if (rows.length > 0) {
      req.user = { id: rows[0].id, role: rows[0].role };
    } else {
      req.user = null;
    }
    next();
  } catch {
    req.user = null;
    next();
  }
};

const authorizeAdmin = (req, res, next) => {
  if (req.user?.role !== 'ADMIN' && req.user?.role !== 'SUPER_ADMIN') {
    res.status(403).json({ success: false, message: 'Admin access required' });
    return;
  }
  next();
};

module.exports = { authenticate, optionalAuthenticate, authorizeAdmin };
