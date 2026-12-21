/**
 * Image processing layer that runs BEFORE an upload is sent to Cloudinary.
 *
 *   multer (memory buffer) -> processImage() -> Cloudinary upload_stream
 *
 * Every accepted image (JPEG, PNG, WebP, GIF, AVIF, TIFF...) is:
 *   1. Auto-rotated from its EXIF orientation (phone photos are not sideways)
 *   2. Downscaled to fit inside MAX_DIMENSION px (never enlarged), using Lanczos resampling.
 *      A proper resize here avoids the moire stripes browsers produce when they shrink a huge photo.
 *   3. Converted to sRGB and re-encoded as WebP (alpha kept, metadata/GPS stripped)
 *
 * If `sharp` cannot be loaded on the host (native build missing), the original buffer is passed
 * through unchanged and a warning is logged once, so uploads keep working.
 *
 * Tunables (env): IMAGE_MAX_DIMENSION (default 2400), IMAGE_WEBP_QUALITY (default 90).
 */
let sharp = null;
try {
  // eslint-disable-next-line global-require
  sharp = require('sharp');
} catch (err) {
  console.warn(`[imageProcessor] sharp is not available (${err.message}). Uploads will be stored unprocessed.`);
}

const MAX_DIMENSION = Number(process.env.IMAGE_MAX_DIMENSION) || 2400;
const WEBP_QUALITY = Math.min(100, Math.max(1, Number(process.env.IMAGE_WEBP_QUALITY) || 90));
// Guard against decompression bombs (e.g. a tiny file that expands to a gigantic bitmap)
const MAX_INPUT_PIXELS = 100 * 1000 * 1000; // 100 megapixels

class InvalidImageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidImageError';
    this.status = 400;
  }
}

/**
 * @param {Buffer} buffer Raw uploaded file
 * @returns {Promise<{ buffer: Buffer, mimetype: string, width: number, height: number, bytesIn: number, bytesOut: number, processed: boolean }>}
 */
async function processImage(buffer) {
  if (!sharp) {
    return { buffer, mimetype: null, width: null, height: null, bytesIn: buffer.length, bytesOut: buffer.length, processed: false };
  }

  try {
    const { data, info } = await sharp(buffer, { animated: true, limitInputPixels: MAX_INPUT_PIXELS })
      .rotate() // honour EXIF orientation, then drop the tag
      .resize({
        width: MAX_DIMENSION,
        height: MAX_DIMENSION,
        fit: 'inside',
        withoutEnlargement: true,
        kernel: sharp.kernel.lanczos3,
      })
      .toColourspace('srgb')
      .webp({ quality: WEBP_QUALITY, effort: 4, smartSubsample: true })
      .toBuffer({ resolveWithObject: true });

    return {
      buffer: data,
      mimetype: 'image/webp',
      width: info.width,
      height: info.height,
      bytesIn: buffer.length,
      bytesOut: data.length,
      processed: true,
    };
  } catch (err) {
    // Not an image / corrupt / unsupported / too many pixels -> client error, not a server fault
    throw new InvalidImageError('The file is not a valid or supported image');
  }
}

module.exports = { processImage, InvalidImageError, MAX_DIMENSION, WEBP_QUALITY };
