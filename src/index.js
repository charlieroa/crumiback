// =============================================
// Archivo Principal de la API: src/index.js
// =============================================

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

// Configuración de la base de datos
const db = require('./config/db');

// --- IMPORTACIÓN DE RUTAS ---
const tenantRoutes = require('./routes/tenantRoutes');
const userRoutes = require('./routes/userRoutes');
const serviceRoutes = require('./routes/serviceRoutes');
const appointmentRoutes = require('./routes/appointmentRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const productRoutes = require('./routes/productRoutes');
const payrollRoutes = require('./routes/payrollRoutes');
const stylistRoutes = require('./routes/stylistRoutes');
const categoryRoutes = require('./routes/categoryRoutes');
const authRoutes = require('./routes/authRoutes');
const cashRoutes = require('./routes/cashRoutes');
const productCategoryRoutes = require('./routes/productCategoryRoutes');
const staffPurchaseRoutes = require('./routes/staffPurchaseRoutes');
const staffLoanRoutes = require('./routes/staffLoanRoutes');
const invoiceRoutes = require('./routes/invoiceRoutes');
const quoteRoutes = require('./routes/quoteRoutes');
const remissionRoutes = require('./routes/remissionRoutes'); // ✅ Remisiones

// ✅ NUEVOS: Notas Débito / Notas Crédito / Recibos de Pago
const debitNoteRoutes = require('./routes/debitNoteRoutes');
const creditNoteRoutes = require('./routes/creditNoteRoutes');
const paymentReceiptRoutes = require('./routes/paymentReceiptRoutes');

// ✅ FACTURACIÓN ELECTRÓNICA DIAN
const dianRoutes = require('./routes/dianRoutes');

const { uploadTenantLogo } = require('./controllers/tenantController');

const app = express();
const PORT = process.env.PORT || 3000;


/* =======================================
    🛡️ CONFIGURACIÓN DE CORS
======================================= */
const allowedOrigins = [
  'http://localhost:3001',
  'http://localhost:3002',
  'https://app.tupelukeria.com',
  'https://tpia.tupelukeria.com',
];

const corsOptions = {
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('No permitido por la política de CORS.'));
    }
  },
  credentials: true,
};

app.use(cors(corsOptions));


/* =======================================
    🚀 MIDDLEWARES ESENCIALES
======================================= */
app.use(express.json());


/* =======================================
    🗂️ SERVICIO DE ARCHIVOS ESTÁTICOS Y DIRECTORIOS
======================================= */
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const UPLOADS_DIR = path.join(PUBLIC_DIR, 'uploads');
const LOGOS_DIR = path.join(UPLOADS_DIR, 'logos');
const XMLS_DIR = path.join(UPLOADS_DIR, 'xmls');

fs.mkdirSync(LOGOS_DIR, { recursive: true });
fs.mkdirSync(XMLS_DIR, { recursive: true });

app.use(express.static(PUBLIC_DIR));


/* =======================================
    ⬆️ CONFIGURACIÓN DE SUBIDA DE ARCHIVOS (MULTER)
======================================= */
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, LOGOS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '');
    cb(null, `logo-${req.params.tenantId}-${Date.now()}${ext}`);
  },
});
const upload = multer({ storage });


/* =======================================
    📡 RUTAS DE LA APLICACIÓN
======================================= */
app.get('/', (_req, res) => res.send('¡API de TuPelukeria.com funcionando!'));

app.use('/api/auth', authRoutes);
app.use('/api/tenants', tenantRoutes);
app.use('/api/users', userRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/products', productRoutes);
app.use('/api/payrolls', payrollRoutes);
app.use('/api/stylists', stylistRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/product-categories', productCategoryRoutes);
app.use('/api/cash', cashRoutes);
app.use('/api/staff-purchases', staffPurchaseRoutes);
app.use('/api/staff-loans', staffLoanRoutes);
app.use('/api/invoices', invoiceRoutes);
app.use('/api/quotes', quoteRoutes);
app.use('/api/remissions', remissionRoutes);
app.use('/api/tasks', require('./routes/taskRoutes')); // ✅ Rutas de Tareas (Kanban)

// ✅ Nuevas rutas de documentos contables
app.use('/api/debit-notes', debitNoteRoutes);
app.use('/api/credit-notes', creditNoteRoutes);
app.use('/api/payment-receipts', paymentReceiptRoutes);

// ✅ Facturación Electrónica DIAN
app.use('/api/dian', dianRoutes);

// Ruta específica para la subida del logo
app.post('/api/tenants/:tenantId/logo', upload.single('logo'), uploadTenantLogo);

app.use('/api/columns', require('./routes/columnRoutes'));


/* =======================================
    ❤️ HEALTHCHECK
======================================= */
app.get(['/health', '/api/health'], async (_req, res) => {
  try {
    await db.healthCheck();
    res.status(200).json({ status: 'ok', app: 'up', db: 'up' });
  } catch (e) {
    res.status(503).json({ status: 'error', app: 'up', db: 'down', error: e.message });
  }
});


/* =======================================
    🧯 MANEJO DE ERRORES
======================================= */
app.use((err, req, res, next) => {
  console.error(`[ERROR] ${req.method} ${req.url} - ${err.stack}`);
  if (err.message === 'No permitido por la política de CORS.') {
    return res.status(403).json({ error: 'Acceso denegado por CORS.' });
  }
  res.status(500).json({ error: 'Ocurrió un error inesperado en el servidor.' });
});


/* =======================================
    ▶️ INICIO DEL SERVIDOR
======================================= */
app.listen(PORT, () => {
  console.log(`🚀 Servidor escuchando en el puerto ${PORT}`);
});
