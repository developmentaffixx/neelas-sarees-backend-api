const { Router } = require('express');
const crypto = require('crypto');
const pool = require('../lib/db');
const { authenticate, authorizeAdmin, optionalAuthenticate } = require('../middleware/auth.middleware');
const { getRazorpayInstance } = require('../lib/razorpay');

const router = Router();

router.post('/create-order', optionalAuthenticate, async (req, res) => {
  try {
    const { amount } = req.body;
    const numericAmount = Number(amount);
    // Sanity bounds only: the order controller re-checks the paid amount against the server-computed total
    if (!Number.isFinite(numericAmount) || numericAmount < 1 || numericAmount > 500000) return res.status(400).json({ success: false, message: 'Invalid amount' });

    const razorpay = getRazorpayInstance();
    if (!razorpay) {
      return res.status(503).json({
        success: false,
        message: 'Razorpay API keys not configured. Please set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in backend .env.',
      });
    }

    const userTag = req.user ? req.user.id.slice(-6) : 'guest';
    const receipt = `rcpt_${Date.now()}_${userTag}`.slice(0, 40);
    const order = await razorpay.orders.create({
      amount: Math.round(numericAmount * 100),
      currency: 'INR',
      receipt,
      notes: { userId: req.user ? req.user.id : 'guest' },
    });
    res.json({
      success: true,
      data: {
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        key: (process.env.RAZORPAY_KEY_ID || '').trim(),
      },
    });
  } catch (error) {
    console.error('Razorpay create-order error:', error);
    const description = error?.error?.description || error?.message || 'Failed to create payment order';
    res.status(500).json({
      success: false,
      message: description,
      code: error?.error?.code || 'PAYMENT_CREATION_FAILED',
    });
  }
});

router.post('/verify', optionalAuthenticate, async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, orderId } = req.body;
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ success: false, message: 'Missing payment details' });
    }

    const key_secret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
    if (!key_secret) {
      return res.status(500).json({ success: false, message: 'Razorpay secret not configured' });
    }

    const expectedSignature = crypto
      .createHmac('sha256', key_secret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    const sigOk = expectedSignature.length === String(razorpay_signature).length && crypto.timingSafeEqual(Buffer.from(expectedSignature), Buffer.from(String(razorpay_signature)));
    if (!sigOk) {
      return res.status(400).json({ success: false, message: 'Payment verification failed' });
    }

    if (orderId) {
      // A valid signature proves a payment for *that Razorpay order* only. Never let it mark an arbitrary order as paid.
      await pool.query(
        "UPDATE orders SET paymentStatus = 'PAID', razorpayPaymentId = ?, status = 'CONFIRMED', updatedAt = NOW() WHERE id = ? AND razorpayOrderId = ? AND paymentStatus <> 'PAID'",
        [razorpay_payment_id, orderId, razorpay_order_id]
      );
    }
    res.json({
      success: true,
      message: 'Payment verified successfully',
      data: {
        paymentId: razorpay_payment_id,
        orderId: razorpay_order_id,
        signature: razorpay_signature,
        verified: true,
      },
    });
  } catch (error) {
    console.error('Payment verification error:', error);
    res.status(500).json({ success: false, message: 'Payment verification error' });
  }
});

router.get('/:paymentId', authenticate, async (req, res) => {
  try {
    const isAdmin = req.user.role === 'ADMIN' || req.user.role === 'SUPER_ADMIN';
    if (!isAdmin) {
      const [own] = await pool.query('SELECT id FROM orders WHERE razorpayPaymentId = ? AND userId = ? LIMIT 1', [req.params.paymentId, req.user.id]);
      if (own.length === 0) return res.status(404).json({ success: false, message: 'Payment not found' });
    }
    const razorpay = getRazorpayInstance();
    if (!razorpay) return res.status(503).json({ success: false, message: 'Razorpay not configured' });
    const payment = await razorpay.payments.fetch(req.params.paymentId);
    res.json({ success: true, data: payment });
  } catch (error) { res.status(500).json({ success: false, message: 'Failed to fetch payment details' }); }
});

module.exports = router;
