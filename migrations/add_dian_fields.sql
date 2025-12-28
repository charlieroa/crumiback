-- Migración: Agregar campos de facturación electrónica DIAN a la tabla invoices
-- Ejecutar este script en tu base de datos PostgreSQL

-- Agregar columna para el track_id de la DIAN
ALTER TABLE invoices 
ADD COLUMN IF NOT EXISTS dian_track_id VARCHAR(100);

-- Agregar columna para la respuesta completa de la DIAN (JSON)
ALTER TABLE invoices 
ADD COLUMN IF NOT EXISTS dian_response JSONB;

-- Agregar columna para la fecha de envío a DIAN
ALTER TABLE invoices 
ADD COLUMN IF NOT EXISTS dian_sent_at TIMESTAMP;

-- Agregar columna para el código QR
ALTER TABLE invoices 
ADD COLUMN IF NOT EXISTS qr_code TEXT;

-- Crear índice para búsquedas por CUFE
CREATE INDEX IF NOT EXISTS idx_invoices_cufe ON invoices(cufe);

-- Crear índice para búsquedas por track_id
CREATE INDEX IF NOT EXISTS idx_invoices_dian_track_id ON invoices(dian_track_id);

-- Actualizar estados válidos de DIAN (si usas un ENUM)
-- ALTER TYPE dian_status_enum ADD VALUE IF NOT EXISTS 'ENVIADA';
-- ALTER TYPE dian_status_enum ADD VALUE IF NOT EXISTS 'PROCESANDO';
-- ALTER TYPE dian_status_enum ADD VALUE IF NOT EXISTS 'ACEPTADA';
-- ALTER TYPE dian_status_enum ADD VALUE IF NOT EXISTS 'RECHAZADA';
-- ALTER TYPE dian_status_enum ADD VALUE IF NOT EXISTS 'ERROR';

-- Comentarios para documentación
COMMENT ON COLUMN invoices.dian_track_id IS 'ID de seguimiento devuelto por la DIAN al enviar el documento';
COMMENT ON COLUMN invoices.dian_response IS 'Respuesta completa de la DIAN en formato JSON';
COMMENT ON COLUMN invoices.dian_sent_at IS 'Fecha y hora del envío a la DIAN';
COMMENT ON COLUMN invoices.qr_code IS 'URL del código QR para validación DIAN';

SELECT 'Migración completada exitosamente' as mensaje;
