// src/controllers/invoiceController.js
const { pool } = require('../config/db');
const { getNextSequence } = require('../helpers/sequenceHelper');
const { generateCUFE, buildInvoiceXML } = require('../helpers/dianHelper');
const { sendInvoiceToDIAN } = require('../services/dianService');
const { DIAN_CONFIG } = require('../config/dianConfig');

const createInvoice = async (req, res) => {
    const client = await pool.connect();

    try {
        const {
            // ✅ Cliente
            clientId,
            clientName,
            clientDocType,    // ✅ NUEVO: CC, NIT, CE
            email,            // ✅ NUEVO: Email del cliente

            // ✅ Configuración
            documentType,     // ✅ NUEVO: "Factura de venta"
            warehouse,        // ✅ NUEVO: "Principal"
            priceList,        // ✅ NUEVO: "General"
            seller,           // ID del vendedor
            date,             // ✅ NUEVO: Fecha seleccionada por el usuario

            // ✅ Items
            items,

            // ✅ Pago
            paymentMethod,
            paymentMeanCode,

            // ✅ Textos
            notes,
            reference,
            terms             // ✅ NUEVO: Términos y condiciones
        } = req.body;

        // Tenant y User
        const tenantId = req.user?.tenant_id || req.body.tenantId;
        const userIdToSave = seller || req.user?.id || '210ea809-8d41-48e3-b76c-ed3ef9ef265f';

        if (!items || items.length === 0) {
            return res.status(400).json({ error: 'No hay ítems en la factura' });
        }

        await client.query('BEGIN');

        // ------------------------------------------------------------------
        // LÓGICA CLIENTE: UUID vs NIT MANUAL
        // ------------------------------------------------------------------
        const isUUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(clientId);

        let dbClientId = null;
        let dbClientNit = null;

        if (isUUID) {
            dbClientId = clientId;
        } else {
            dbClientNit = clientId;
        }

        // ------------------------------------------------------------------
        // PASO A: Obtener Consecutivo
        // ------------------------------------------------------------------
        const sequenceData = await getNextSequence(client, tenantId, 'FACTURA');
        const invoiceNumber = sequenceData.fullNumber;
        console.log(`Generando factura ${invoiceNumber} para tenant ${tenantId}`);

        // ------------------------------------------------------------------
        // PASO B: Cálculos
        // ------------------------------------------------------------------
        let subtotal = 0;
        let taxAmount = 0;
        let discountAmount = 0;
        let total = 0;

        const processedItems = items.map(item => {
            const lineBase = Number(item.unitPrice) * Number(item.quantity);
            const discountVal = lineBase * (Number(item.discount || 0) / 100);
            const baseAfterDiscount = lineBase - discountVal;
            const taxVal = baseAfterDiscount * (Number(item.tax || 0) / 100);
            const lineTotal = baseAfterDiscount + taxVal;

            subtotal += lineBase;
            discountAmount += discountVal;
            taxAmount += taxVal;
            total += lineTotal;

            return {
                ...item,
                lineBase,
                discountVal,
                taxVal,
                lineTotal
            };
        });

        // ------------------------------------------------------------------
        // PASO C: ENVÍO A DIAN (Genera XML, CUFE y envía)
        // ------------------------------------------------------------------
        // Preparar datos para el servicio DIAN
        // Lógica de Consecutivo:
        // Si es Habilitación (2), forzar rango 990000000 - 995000000
        let consecutivoFinal = invoiceNumber.replace(/\D/g, '') || Date.now().toString().slice(-9);

        if (process.env.DIAN_AMBIENTE === '2') {
            const randomTest = Math.floor(Math.random() * 5000) + 1;
            consecutivoFinal = (990000000 + randomTest).toString();
            console.log(`🧪 [HABILITACION] Forzando Consecutivo Test: ${consecutivoFinal}`);
        }

        const dianInvoiceData = {
            consecutivo: consecutivoFinal,
            subtotal: subtotal,
            taxAmount: taxAmount,
            discountAmount: discountAmount,
            total: total,
            paymentMethod: paymentMethod || 'Contado',
            paymentMeanCode: paymentMeanCode || '10',
            notes: notes || '',
            dueDate: date || null,
            client: {
                name: clientName || 'CONSUMIDOR FINAL',
                idNumber: dbClientNit || dbClientId || '222222222222',
                docType: clientDocType === 'NIT' ? '31' : '13',
                email: email || 'usuario@sinemail.com', // Email obligatorio en prod
                direccion: req.body.clientAddress || 'Calle 123 # 45-67', // Fallback seguro
                ciudad: req.body.clientCity || 'Bogotá',
                departamento: req.body.clientDepartment || 'Bogotá D.C.',
                codigoMunicipio: req.body.clientCityCode || '11001',
                codigoDepartamento: req.body.clientDepCode || '11',
                tipoPersona: clientDocType === 'NIT' ? '1' : '2',
                telefono: req.body.clientPhone || '3000000000'
            },
            items: processedItems.map(item => ({
                item: item.item,
                description: item.description || item.item || 'Producto sin descripción',
                reference: item.reference || 'REF-GEN',
                quantity: Number(item.quantity),
                unitPrice: Number(item.unitPrice),
                lineBase: item.lineBase,
                discount: Number(item.discount || 0),
                discountVal: item.discountVal,
                tax: Number(item.tax || 19),
                taxVal: item.taxVal,
                lineTotal: item.lineTotal
            }))
        };

        // Enviar a DIAN (modo demo si no hay certificado)
        console.log('📤 Enviando factura a DIAN...');
        const dianResult = await sendInvoiceToDIAN(dianInvoiceData);

        const cufe = dianResult.cufe;
        const dianInvoiceNumber = dianResult.invoiceNumber;
        const relativePath = dianResult.xmlPath;
        const fileName = `${dianInvoiceNumber}.xml`;

        console.log(`✅ DIAN ${dianResult.demoMode ? '[DEMO]' : ''}: ${dianResult.success ? 'Exitoso' : 'Error'}`);
        console.log(`   CUFE: ${cufe}`);
        console.log(`   Track ID: ${dianResult.trackId || 'N/A'}`);

        // ------------------------------------------------------------------
        // PASO D: Insertar Cabecera (Invoices) - ✅ CON CAMPOS NUEVOS
        // ------------------------------------------------------------------
        // Calcular fechas para BD
        const now = new Date();
        const dateIssue = now.toISOString().split('T')[0];
        const timeIssue = now.toTimeString().split(' ')[0];

        const insertHeaderQuery = `
            INSERT INTO invoices (
                tenant_id,
                invoice_number,
                
                -- Cliente
                client_id,
                client_nit,
                client_name,
                client_doc_type,
                client_email,
                
                -- Configuración
                document_type,
                warehouse,
                price_list,
                created_by,
                
                -- Fechas
                date_issue,
                time_issue,
                
                -- Totales
                subtotal,
                tax_amount,
                discount_amount,
                total,
                total_amount,
                
                -- DIAN
                dian_status,
                cufe,
                xml_path,
                xml_filename,
                
                -- Pago
                payment_method,
                payment_mean_code,
                
                -- Textos
                notes,
                reference_note,
                terms_conditions,
                
                -- Estado
                status,
                created_at,
                updated_at
            ) VALUES (
                $1, $2,                           -- tenant_id, invoice_number
                $3, $4, $5, $6, $7,               -- cliente (5 campos)
                $8, $9, $10, $11,                 -- configuración (4 campos)
                $12, $13,                         -- fechas (2 campos)
                $14, $15, $16, $17, $17,          -- totales (5 campos, total_amount = total)
                'BORRADOR', $18, $19, $20,        -- DIAN (4 campos)
                $21, $22,                         -- pago (2 campos)
                $23, $24, $25,                    -- textos (3 campos)
                'PAGADA', NOW(), NOW()            -- estado y timestamps
            ) 
            RETURNING id
        `;

        const headerValues = [
            tenantId,                              // $1
            invoiceNumber,                         // $2

            // Cliente
            dbClientId,                            // $3
            dbClientNit,                           // $4
            clientName,                            // $5
            clientDocType || 'CC',                 // $6 ✅ NUEVO
            email || '',                           // $7 ✅ NUEVO

            // Configuración
            documentType || 'Factura de venta',    // $8 ✅ NUEVO
            warehouse || 'Principal',              // $9 ✅ NUEVO
            priceList || 'General',                // $10 ✅ NUEVO
            userIdToSave,                          // $11 (created_by)

            // Fechas
            dateIssue,                             // $12
            timeIssue,                             // $13

            // Totales
            subtotal,                              // $14
            taxAmount,                             // $15
            discountAmount,                        // $16
            total,                                 // $17

            // DIAN
            cufe,                                  // $18
            relativePath,                          // $19
            fileName,                              // $20

            // Pago
            paymentMethod || 'Contado',            // $21
            paymentMeanCode || '10',               // $22

            // Textos
            notes || '',                           // $23
            reference || '',                       // $24
            terms || ''                            // $25 ✅ NUEVO
        ];

        const headerResult = await client.query(insertHeaderQuery, headerValues);
        const invoiceId = headerResult.rows[0].id;

        // ------------------------------------------------------------------
        // PASO E: Insertar Ítems - ✅ CON REFERENCE Y DESCRIPTION
        // ------------------------------------------------------------------
        for (const item of processedItems) {
            const insertItemQuery = `
                INSERT INTO invoice_items (
                    invoice_id,
                    item_type,
                    description,
                    reference,
                    additional_description,
                    quantity,
                    unit_price,
                    discount_percent,
                    tax_percent,
                    tax_amount,
                    total_line,
                    total_price,
                    seller_id,
                    created_at
                ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW()
                )
            `;

            await client.query(insertItemQuery, [
                invoiceId,                    // $1
                'product',                    // $2
                item.item,                    // $3 (nombre del item)
                item.reference || '',         // $4 ✅ NUEVO
                item.description || '',       // $5 ✅ NUEVO
                item.quantity,                // $6
                item.unitPrice,               // $7
                item.discount || 0,           // $8
                item.tax || 0,                // $9
                item.taxVal,                  // $10
                item.lineTotal,               // $11
                item.lineTotal,               // $12
                userIdToSave                  // $13
            ]);
        }

        // ------------------------------------------------------------------
        // PASO F: Confirmar (Commit)
        // ------------------------------------------------------------------
        await client.query('COMMIT');

        res.status(201).json({
            success: true,
            message: dianResult.demoMode
                ? 'Factura creada correctamente (DIAN en modo DEMO)'
                : 'Factura creada y enviada a DIAN',
            invoice: {
                id: invoiceId,
                number: invoiceNumber,
                dianNumber: dianResult.invoiceNumber,
                client: clientName,
                total: total,
                cufe: cufe,
                date: new Date().toISOString().split('T')[0],
                warehouse: warehouse || 'Principal',
                documentType: documentType || 'Factura de venta'
            },
            dian: {
                success: dianResult.success,
                demoMode: dianResult.demoMode || false,
                cufe: cufe,
                trackId: dianResult.trackId,
                xmlPath: dianResult.xmlPath,
                statusCode: dianResult.dianResponse?.StatusCode || '00',
                statusMessage: dianResult.dianResponse?.StatusDescription || 'Procesado'
            }
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error("Error en transacción de factura:", error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    } finally {
        client.release();
    }
};

// ✅ Obtener listado de facturas (sin cambios necesarios)
const getInvoices = async (req, res) => {
    try {
        const tenantId = req.user?.tenant_id || req.body.tenantId;

        if (!tenantId) {
            return res.status(400).json({ error: 'Tenant ID requerido' });
        }

        const query = `
            SELECT 
                id,
                invoice_number,
                client_name,
                client_doc_type,
                client_email,
                document_type,
                warehouse,
                date_issue,
                time_issue,
                status,
                dian_status,
                total,
                subtotal,
                tax_amount,
                discount_amount,
                cufe,
                payment_method,
                payment_mean_code,
                created_at,
                updated_at
            FROM invoices
            WHERE tenant_id = $1
            ORDER BY created_at DESC
        `;

        const result = await pool.query(query, [tenantId]);

        res.status(200).json({
            success: true,
            invoices: result.rows,
            count: result.rows.length
        });

    } catch (error) {
        console.error("Error obteniendo facturas:", error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
};

// ✅ Descargar y ver XML (sin cambios)
const downloadInvoiceXML = async (req, res) => {
    try {
        const { id } = req.params;
        const tenantId = req.user?.tenant_id;

        const query = `
            SELECT xml_path, xml_filename, invoice_number
            FROM invoices 
            WHERE id = $1 AND tenant_id = $2
        `;

        const result = await pool.query(query, [id, tenantId]);

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Factura no encontrada' });
        }

        const invoice = result.rows[0];
        const path = require('path');
        const filePath = path.join(__dirname, '..', '..', 'public', invoice.xml_path);

        const fs = require('fs');
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'Archivo XML no encontrado' });
        }

        res.download(filePath, invoice.xml_filename, (err) => {
            if (err) {
                console.error('Error descargando XML:', err);
                res.status(500).json({ error: 'Error al descargar el archivo' });
            }
        });

    } catch (error) {
        console.error("Error descargando XML:", error);
        res.status(500).json({ error: error.message });
    }
};

const viewInvoiceXML = async (req, res) => {
    try {
        const { id } = req.params;
        const tenantId = req.user?.tenant_id;

        const query = `
            SELECT xml_path, invoice_number
            FROM invoices 
            WHERE id = $1 AND tenant_id = $2
        `;

        const result = await pool.query(query, [id, tenantId]);

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Factura no encontrada' });
        }

        const invoice = result.rows[0];
        const path = require('path');
        const filePath = path.join(__dirname, '..', '..', 'public', invoice.xml_path);

        const fs = require('fs');
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'Archivo XML no encontrado' });
        }

        const xmlContent = fs.readFileSync(filePath, 'utf-8');
        res.set('Content-Type', 'application/xml');
        res.send(xmlContent);

    } catch (error) {
        console.error("Error viendo XML:", error);
        res.status(500).json({ error: error.message });
    }
};

module.exports = { createInvoice, getInvoices, downloadInvoiceXML, viewInvoiceXML };