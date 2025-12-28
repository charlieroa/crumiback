// =============================================
// Rutas: src/routes/creditNoteRoutes.js
// Notas Crédito
// =============================================

const express = require('express');
const router = express.Router();

const creditNoteController = require('../controllers/creditNoteController');
// Si usas auth, descomenta esto y aplícalo:
// const { protect } = require('../middleware/authMiddleware');
// router.use(protect);

// GET /api/credit-notes
router.get('/', creditNoteController.getCreditNotes);

// GET /api/credit-notes/:id
router.get('/:id', creditNoteController.getCreditNoteById);

// POST /api/credit-notes
router.post('/', creditNoteController.createCreditNote);

// PUT /api/credit-notes/:id
router.put('/:id', creditNoteController.updateCreditNote);

// PATCH /api/credit-notes/:id/status
router.patch('/:id/status', creditNoteController.updateCreditNoteStatus);

// DELETE /api/credit-notes/:id
router.delete('/:id', creditNoteController.deleteCreditNote);

module.exports = router;
