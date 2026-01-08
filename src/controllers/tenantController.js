const db = require('../config/db');
const slugify = require('slugify');

// --- Helpers ---

const createSlug = (text = '') => slugify(text, { lower: true, strict: true, remove: /[*+~.()'"!:@]/g });
const clean = (v) => (v === undefined || v === null ? null : v);
const fracToPct = (v) => (v === null || v === undefined ? null : Number(v) * 100);
const pctToFrac = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n / 100 : null;
};
const safeParseJSON = (s) => {
  try { return JSON.parse(s); } catch { return null; }
};

// Mapea la fila de la BD al objeto que espera la API del frontend
const dbToApiTenant = (row) => ({
  id: row.id,
  name: row.name,
  address: row.address,
  phone: row.phone,
  email: row.email,
  website: row.website,
  logo_url: row.logo_url,
  iva_rate: fracToPct(row.tax_rate),
  admin_fee_percent: fracToPct(row.admin_fee_rate),
  slug: row.slug,
  working_hours: typeof row.working_hours === 'string' ? safeParseJSON(row.working_hours) : row.working_hours,
  // --- Mapeo de los nuevos módulos activables ---
  products_for_staff_enabled: row.products_for_staff_enabled,
  admin_fee_enabled: row.admin_fee_enabled,
  loans_to_staff_enabled: row.loans_to_staff_enabled,
  // --- Campos de contabilidad y datos tributarios ---
  tax_id_type: row.tax_id_type,
  tax_id: row.tax_id,
  business_name: row.business_name,
  tax_responsibility: row.tax_responsibility,
  city: row.city,
  state: row.state,
  postal_code: row.postal_code,
  sector: row.sector,
  currency: row.currency,
  decimal_precision: row.decimal_precision,
  decimal_separator: row.decimal_separator,
  // ---------------------------------------------
  created_at: row.created_at,
  updated_at: row.updated_at,
});

// Construye la cláusula SET dinámicamente para las actualizaciones
const buildUpdateSet = (payload) => {
  const fields = [];
  const values = [];
  let i = 1;
  for (const [k, v] of Object.entries(payload)) {
    fields.push(`${k} = $${i++}`);
    values.push(v);
  }
  fields.push(`updated_at = NOW()`);
  return { clause: fields.join(', '), values };
};

// --- Controlador ---

// Crear un nuevo Tenant
exports.createTenant = async (req, res) => {
  try {
    const {
      name, address, phone, working_hours, email, website, logo_url,
      iva_rate, admin_fee_percent, products_for_staff_enabled = true,
      admin_fee_enabled = false, loans_to_staff_enabled = false,
      tax_id_type, tax_id, business_name, tax_responsibility,
      city, state, postal_code, sector, currency = 'COP',
      decimal_precision = 2, decimal_separator = ','
    } = req.body;

    if (!name) return res.status(400).json({ error: 'El nombre es requerido' });

    const slug = createSlug(name);
    const result = await db.query(
      `INSERT INTO tenants (
          name, address, phone, working_hours, slug, email, website, logo_url, 
          tax_rate, admin_fee_rate, products_for_staff_enabled, admin_fee_enabled, loans_to_staff_enabled,
          tax_id_type, tax_id, business_name, tax_responsibility,
          city, state, postal_code, sector, currency, decimal_precision, decimal_separator
       ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24
       ) RETURNING *`,
      [
        clean(name), clean(address), clean(phone),
        working_hours ? JSON.stringify(working_hours) : null,
        slug, clean(email), clean(website), clean(logo_url),
        pctToFrac(iva_rate), pctToFrac(admin_fee_percent),
        products_for_staff_enabled, admin_fee_enabled, loans_to_staff_enabled,
        clean(tax_id_type), clean(tax_id), clean(business_name), clean(tax_responsibility),
        clean(city), clean(state), clean(postal_code), clean(sector),
        clean(currency), decimal_precision, clean(decimal_separator)
      ]
    );

    return res.status(201).json(dbToApiTenant(result.rows[0]));
  } catch (error) {
    console.error('Error al crear tenant:', error);
    if (error.code === '23505') {
      return res.status(409).json({ error: 'Ya existe una empresa con un nombre similar.' });
    }
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
};

// Listar todos los Tenants
exports.getAllTenants = async (req, res) => {
  const { slug } = req.query;
  try {
    if (slug) {
      const r = await db.query('SELECT * FROM tenants WHERE slug = $1', [slug]);
      if (r.rows.length === 0) return res.status(404).json({ message: 'Peluquería no encontrada con ese slug.' });
      return res.status(200).json(dbToApiTenant(r.rows[0]));
    }
    const result = await db.query('SELECT * FROM tenants ORDER BY created_at DESC');
    return res.status(200).json(result.rows.map(dbToApiTenant));
  } catch (error) {
    console.error('Error al obtener tenants:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
};

// Obtener un Tenant por ID
exports.getTenantById = async (req, res) => {
  const { id } = req.params;
  try {
    const result = await db.query('SELECT * FROM tenants WHERE id = $1', [id]);
    if (result.rows.length === 0) return res.status(404).json({ message: 'Tenant no encontrado' });
    return res.status(200).json(dbToApiTenant(result.rows[0]));
  } catch (error) {
    console.error('Error al obtener tenant por ID:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
};

// Actualizar (parcial) un Tenant
exports.updateTenant = async (req, res) => {
  const { id } = req.params;
  const body = req.body;

  try {
    const exists = await db.query('SELECT id FROM tenants WHERE id = $1', [id]);
    if (exists.rowCount === 0) {
      return res.status(404).json({ message: 'Tenant no encontrado para actualizar' });
    }

    const payload = {};

    if (body.name !== undefined) {
      payload.name = clean(body.name);
      payload.slug = createSlug(body.name);
    }
    if (body.address !== undefined) payload.address = clean(body.address);
    if (body.phone !== undefined) payload.phone = clean(body.phone);
    if (body.email !== undefined) payload.email = clean(body.email);
    if (body.website !== undefined) payload.website = clean(body.website);
    if (body.logo_url !== undefined) payload.logo_url = clean(body.logo_url);
    if (body.working_hours !== undefined) payload.working_hours = body.working_hours ? JSON.stringify(body.working_hours) : null;
    if (body.iva_rate !== undefined) payload.tax_rate = pctToFrac(body.iva_rate);

    if (body.admin_fee_enabled === false) {
      payload.admin_fee_rate = null;
    } else if (body.admin_fee_percent !== undefined) {
      payload.admin_fee_rate = pctToFrac(body.admin_fee_percent);
    }

    if (body.products_for_staff_enabled !== undefined) payload.products_for_staff_enabled = body.products_for_staff_enabled;
    if (body.admin_fee_enabled !== undefined) payload.admin_fee_enabled = body.admin_fee_enabled;
    if (body.loans_to_staff_enabled !== undefined) payload.loans_to_staff_enabled = body.loans_to_staff_enabled;

    // --- Campos de contabilidad y datos tributarios ---
    if (body.tax_id_type !== undefined) payload.tax_id_type = clean(body.tax_id_type);
    if (body.tax_id !== undefined) payload.tax_id = clean(body.tax_id);
    if (body.business_name !== undefined) payload.business_name = clean(body.business_name);
    if (body.tax_responsibility !== undefined) payload.tax_responsibility = clean(body.tax_responsibility);
    if (body.city !== undefined) payload.city = clean(body.city);
    if (body.state !== undefined) payload.state = clean(body.state);
    if (body.postal_code !== undefined) payload.postal_code = clean(body.postal_code);
    if (body.sector !== undefined) payload.sector = clean(body.sector);
    if (body.currency !== undefined) payload.currency = clean(body.currency);
    if (body.decimal_precision !== undefined) payload.decimal_precision = body.decimal_precision;
    if (body.decimal_separator !== undefined) payload.decimal_separator = clean(body.decimal_separator);


    if (Object.keys(payload).length === 0) {
      const current = await db.query('SELECT * FROM tenants WHERE id = $1', [id]);
      return res.status(200).json(dbToApiTenant(current.rows[0]));
    }

    const { clause, values } = buildUpdateSet(payload);
    const sql = `UPDATE tenants SET ${clause} WHERE id = $${values.length + 1} RETURNING *`;
    const result = await db.query(sql, [...values, id]);

    return res.status(200).json(dbToApiTenant(result.rows[0]));

  } catch (error) {
    console.error('Error al actualizar tenant:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
};

// Endpoint para subir y actualizar el logo del tenant
exports.uploadTenantLogo = async (req, res) => {
  const { tenantId } = req.params;
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No se ha subido ningún archivo.' });
    }
    const uploadedFileUrl = `/uploads/logos/${req.file.filename}`;
    const tenantExists = await db.query('SELECT id FROM tenants WHERE id = $1', [tenantId]);
    if (tenantExists.rowCount === 0) {
      return res.status(404).json({ message: 'Tenant no encontrado.' });
    }
    await db.query('UPDATE tenants SET logo_url = $1, updated_at = NOW() WHERE id = $2', [uploadedFileUrl, tenantId]);
    return res.status(200).json({ url: uploadedFileUrl });
  } catch (error) {
    console.error('Error al subir el logo:', error);
    return res.status(500).json({ error: 'Error interno del servidor.' });
  }
};

// Eliminar un Tenant
exports.deleteTenant = async (req, res) => {
  const { id } = req.params;
  try {
    const result = await db.query('DELETE FROM tenants WHERE id = $1 RETURNING *', [id]);
    if (result.rowCount === 0) return res.status(404).json({ message: 'Tenant no encontrado para eliminar' });
    return res.status(204).send();
  } catch (error) {
    console.error('Error al eliminar tenant:', error);
    return res.status(500).json({ error: 'Error interno del servidor' });
  }
};

exports.checkSetupStatus = async (req, res) => {
  try {
    const tenantId = req.user.tenant_id;
    if (!tenantId) {
      return res.status(400).json({ error: 'Tenant ID not found in token' });
    }

    const result = await db.query('SELECT * FROM tenants WHERE id = $1', [tenantId]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Tenant not found' });
    }

    const tenant = result.rows[0];
    const missingFields = [];

    // Check critical fields
    if (!tenant.tax_id) missingFields.push('tax_id');
    if (!tenant.address) missingFields.push('address');
    if (!tenant.phone) missingFields.push('phone');
    if (!tenant.name || tenant.name === 'Mi Empresa') missingFields.push('name');

    const isConfigured = missingFields.length === 0;

    return res.json({ isConfigured, missingFields });
  } catch (error) {
    console.error('Error checking setup status:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}


// Carga Masiva de Tenants
exports.bulkCreateTenants = async (req, res) => {
  const { tenants } = req.body; // Array de objetos

  if (!Array.isArray(tenants) || tenants.length === 0) {
    return res.status(400).json({ error: 'Se requiere un array de empresas.' });
  }

  const results = { success: 0, errors: 0, details: [] };
  const bcrypt = require('bcryptjs'); // Require inline para asegurar disponibilidad

  for (const t of tenants) {
    const client = await db.connect(); // Usar cliente para transacción
    try {
      await client.query('BEGIN');

      // Validaciones mínimas
      if (!t.name || !t.email) {
        throw new Error(`Faltan datos obligatorios para ${t.name || 'Empresa sin nombre'}`);
      }

      const slug = createSlug(t.name) + '-' + Date.now().toString().slice(-4);

      // Crear Tenant
      const tenantRes = await client.query(
        `INSERT INTO tenants (name, address, phone, slug, email, tax_id, tax_id_type, business_name, city, state) 
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [
          clean(t.name), clean(t.address), clean(t.phone), slug, clean(t.email),
          clean(t.tax_id), clean(t.tax_id_type), clean(t.business_name || t.name), clean(t.city), clean(t.state)
        ]
      );
      const tenantId = tenantRes.rows[0].id;

      // Crear Usuario Admin
      const rawPassword = t.password || 'Crumi123*';
      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(rawPassword, salt);

      await client.query(
        `INSERT INTO users (tenant_id, email, password, first_name, last_name, role_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenantId, t.email, hashedPassword, t.admin_name || 'Admin', t.admin_lastname || 'Empresa', 1]
      );

      await client.query('COMMIT');
      results.success++;
      results.details.push({ name: t.name, status: 'created', email: t.email });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error(`Error bulk tenant ${t.name}:`, err);
      results.errors++;
      results.details.push({ name: t.name, status: 'error', message: err.message });
    } finally {
      client.release(); // Liberar cliente
    }
  }

  return res.json(results);
};