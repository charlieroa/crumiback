// =============================================
// Rutas: src/routes/paymentReceiptRoutes.js
// Recibos de Pago
// =============================================

const express = require('express');
const router = express.Router();

const paymentReceiptController = require('../controllers/paymentReceiptController');
// Si usas auth, descomenta y aplica:
// const { protect } = require('../middleware/authMiddleware');
// router.use(protect);

// GET /api/payment-receipts
router.get('/', paymentReceiptController.getPaymentReceipts);

// GET /api/payment-receipts/:id
router.get('/:id', paymentReceiptController.getPaymentReceiptById);

// POST /api/payment-receipts
router.post('/', paymentReceiptController.createPaymentReceipt);

// PUT /api/payment-receipts/:id
router.put('/:id', paymentReceiptController.updatePaymentReceipt);

// PATCH /api/payment-receipts/:id/status
router.patch('/:id/status', paymentReceiptController.updatePaymentReceiptStatus);

// DELETE /api/payment-receipts/:id
router.delete('/:id', paymentReceiptController.deletePaymentReceipt);

module.exports = router;
