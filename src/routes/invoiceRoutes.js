// src/routes/invoiceRoutes.js
const express = require('express');
const router = express.Router();
const { createInvoice, getInvoices, downloadInvoiceXML, viewInvoiceXML } = require('../controllers/invoiceController');
const authMiddleware = require('../middleware/authMiddleware'); // ✅ Ruta corregida

// POST: Crear nueva factura
router.post('/', authMiddleware, createInvoice);

// GET: Obtener listado de facturas
router.get('/', authMiddleware, getInvoices);

// GET: Descargar XML de una factura
router.get('/:id/download-xml', authMiddleware, downloadInvoiceXML);

// GET: Ver XML de una factura en el navegador
router.get('/:id/view-xml', authMiddleware, viewInvoiceXML);

module.exports = router;