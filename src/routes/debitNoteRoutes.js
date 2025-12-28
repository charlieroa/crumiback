// =============================================
// Rutas: src/routes/debitNoteRoutes.js
// Notas Débito
// =============================================

const express = require('express');
const router = express.Router();

const debitNoteController = require('../controllers/debitNoteController');
// Si usas auth, descomenta esto y aplícalo:
// const { protect } = require('../middleware/authMiddleware');
// router.use(protect);

// GET /api/debit-notes
router.get('/', debitNoteController.getDebitNotes);

// GET /api/debit-notes/:id
router.get('/:id', debitNoteController.getDebitNoteById);

// POST /api/debit-notes
router.post('/', debitNoteController.createDebitNote);

// PUT /api/debit-notes/:id
router.put('/:id', debitNoteController.updateDebitNote);

// PATCH /api/debit-notes/:id/status
router.patch('/:id/status', debitNoteController.updateDebitNoteStatus);

// DELETE /api/debit-notes/:id
router.delete('/:id', debitNoteController.deleteDebitNote);

module.exports = router;
