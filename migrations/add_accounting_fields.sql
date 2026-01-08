-- Migración: Agregar campos de contabilidad y datos tributarios a la tabla tenants
-- Ejecutar este script en tu base de datos PostgreSQL

-- Datos de identificación tributaria
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS tax_id_type VARCHAR(10);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS tax_id VARCHAR(50);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS business_name VARCHAR(255);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS tax_responsibility VARCHAR(255);

-- Datos de ubicación
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS city VARCHAR(100);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS state VARCHAR(100);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS postal_code VARCHAR(20);

-- Datos adicionales
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS sector VARCHAR(100);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS currency VARCHAR(10) DEFAULT 'COP';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS decimal_precision INT DEFAULT 2;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS decimal_separator VARCHAR(1) DEFAULT ',';

-- Índices para búsquedas
CREATE INDEX IF NOT EXISTS idx_tenants_tax_id ON tenants(tax_id);

-- Comentarios para documentación
COMMENT ON COLUMN tenants.tax_id_type IS 'Tipo de identificación tributaria (NIT, CC, CE, etc.)';
COMMENT ON COLUMN tenants.tax_id IS 'Número de identificación tributaria';
COMMENT ON COLUMN tenants.business_name IS 'Razón social de la empresa';
COMMENT ON COLUMN tenants.tax_responsibility IS 'Responsabilidad tributaria/fiscal';
COMMENT ON COLUMN tenants.city IS 'Ciudad/Municipio';
COMMENT ON COLUMN tenants.state IS 'Departamento/Estado';
COMMENT ON COLUMN tenants.postal_code IS 'Código postal';
COMMENT ON COLUMN tenants.sector IS 'Sector económico';
COMMENT ON COLUMN tenants.currency IS 'Moneda (COP, USD, EUR, etc.)';
COMMENT ON COLUMN tenants.decimal_precision IS 'Número de decimales para valores monetarios';
COMMENT ON COLUMN tenants.decimal_separator IS 'Separador decimal (, o .)';

SELECT 'Migración de campos contables completada exitosamente' as mensaje;
