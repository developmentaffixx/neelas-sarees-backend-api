const { Router } = require('express');
const multer = require('multer');
const { v2: cloudinary } = require('cloudinary');
const { authenticate, authorizeAdmin } = require('../middleware/auth.middleware');

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const storage = multer.memoryStorage();
// Images only, generous 25 MB cap (the admin UI already compresses before upload)
const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif|avif)$/.test(file.mimetype)) return cb(null, true);
    const err = new Error('Only JPEG, PNG, WebP, GIF or AVIF images are allowed');
    err.status = 400;
    cb(err);
  },
});

const router = Router();

// Turn multer errors (wrong type, too large) into clean 4xx JSON instead of a generic 500
const handleUpload = (req, res, next) => {
  upload.array('images', 10)(req, res, (err) => {
    if (!err) return next();
    const tooBig = err.code === 'LIMIT_FILE_SIZE';
    res.status(tooBig ? 413 : err.status || 400).json({
      success: false,
      message: tooBig ? 'Each image must be under 25 MB' : err.message || 'Upload failed',
    });
  });
};

router.post('/', authenticate, authorizeAdmin, handleUpload, async (req, res) => {
  try {
    if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_KEY || !process.env.CLOUDINARY_API_SECRET) {
      return res.status(500).json({
        success: false,
        message: 'Cloudinary environment variables are not configured on the server',
      });
    }

    const files = req.files;
    if (!files || files.length === 0) {
      return res.status(400).json({ success: false, message: 'No files uploaded' });
    }
    const uploads = await Promise.all(
      files.map(file =>
        new Promise((resolve, reject) => {
          cloudinary.uploader.upload_stream(
            { folder: 'Neelas Sarees - Products', resource_type: 'image' },
            (error, result) => { if (error) reject(error); else resolve(result.secure_url); }
          ).end(file.buffer);
        })
      )
    );
    res.json({ success: true, data: uploads });
  } catch (error) {
    console.error('Upload error:', error);
    const errMsg = error?.message || (typeof error === 'object' ? JSON.stringify(error) : String(error));
    res.status(500).json({ success: false, message: 'Upload failed', error: errMsg });
  }
});

module.exports = router;
