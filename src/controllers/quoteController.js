const { pool } = require('../config/db');
const { getNextSequence } = require('../helpers/sequenceHelper');

/**
 * ✅ Crear nueva cotización
 */
const createQuote = async (req, res) => {
    const client = await pool.connect();

    try {
        const {
            clientId,
            clientName,
            clientDocType,
            email,
            documentType,
            warehouse,
            priceList,
            seller,
            date,
            validUntil,
            items,
            paymentMethod,
            paymentMeanCode,
            notes,
            reference,
            terms
        } = req.body;

        const tenantId = req.user?.tenant_id || req.body.tenantId;
        const userIdToSave = seller || req.user?.id || '210ea809-8d41-48e3-b76c-ed3ef9ef265f';

        if (!items || items.length === 0) {
            return res.status(400).json({ error: 'No hay ítems en la cotización' });
        }

        await client.query('BEGIN');

        // UUID vs NIT
        const isUUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(clientId);
        let dbClientId = null;
        let dbClientNit = null;

        if (isUUID) {
            dbClientId = clientId;
        } else {
            dbClientNit = clientId;
        }

        // Consecutivo
        const sequenceData = await getNextSequence(client, tenantId, 'COTIZACION');
        const quoteNumber = sequenceData.fullNumber;
        console.log(`Generando cotización ${quoteNumber} para tenant ${tenantId}`);

        // Cálculos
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

            return { ...item, lineBase, discountVal, taxVal, lineTotal };
        });

        const quoteDate = date ? new Date(date) : new Date();
        const dateIssue = quoteDate.toISOString().split('T')[0];

        // ✅ Insertar COTIZACIÓN
        const insertQuery = `
            INSERT INTO quotes (
                tenant_id,
                quote_number,
                client_id,
                client_nit,
                client_name,
                client_doc_type,
                client_email,
                document_type,
                warehouse,
                price_list,
                created_by,
                date_issue,
                valid_until,
                subtotal,
                tax_amount,
                discount_amount,
                total,
                total_amount,
                payment_method,
                payment_mean_code,
                notes,
                reference_note,
                terms_conditions,
                status,
                created_at,
                updated_at
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
                $14, $15, $16, $17, $17, $18, $19, $20, $21, $22,
                'PENDIENTE', NOW(), NOW()
            ) RETURNING id
        `;

        const values = [
            tenantId,
            quoteNumber,
            dbClientId,
            dbClientNit,
            clientName,
            clientDocType || 'CC',
            email || '',
            documentType || 'Cotización',
            warehouse || 'Principal',
            priceList || 'General',
            userIdToSave,
            dateIssue,
            validUntil || null,
            subtotal,
            taxAmount,
            discountAmount,
            total,
            paymentMethod || 'Contado',
            paymentMeanCode || '10',
            notes || '',
            reference || '',
            terms || ''
        ];

        const result = await client.query(insertQuery, values);
        const quoteId = result.rows[0].id;

        // ✅ Insertar items
        for (const item of processedItems) {
            const insertItemQuery = `
                INSERT INTO quote_items (
                    quote_id,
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
                quoteId,
                'product',
                item.item,
                item.reference || '',
                item.description || '',
                item.quantity,
                item.unitPrice,
                item.discount || 0,
                item.tax || 0,
                item.taxVal,
                item.lineTotal,
                item.lineTotal,
                userIdToSave
            ]);
        }

        await client.query('COMMIT');

        res.status(201).json({
            success: true,
            message: 'Cotización creada correctamente',
            quote: {
                id: quoteId,
                number: quoteNumber,
                clientName: clientName,
                total: total,
                date: dateIssue
            }
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error("Error en transacción de cotización:", error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    } finally {
        client.release();
    }
};

/**
 * ✅ Obtener listado de cotizaciones
 */
const getQuotes = async (req, res) => {
    try {
        const tenantId = req.user?.tenant_id || req.body.tenantId;

        if (!tenantId) {
            return res.status(400).json({ error: 'Tenant ID requerido' });
        }

        const query = `
            SELECT 
                id,
                quote_number,
                client_name,
                client_doc_type,
                client_email,
                document_type,
                warehouse,
                date_issue,
                valid_until,
                status,
                total,
                subtotal,
                tax_amount,
                discount_amount,
                payment_method,
                payment_mean_code,
                created_at,
                updated_at
            FROM quotes
            WHERE tenant_id = $1
            ORDER BY created_at DESC
        `;

        const result = await pool.query(query, [tenantId]);

        res.status(200).json({
            success: true,
            quotes: result.rows,
            count: result.rows.length
        });

    } catch (error) {
        console.error("Error obteniendo cotizaciones:", error);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
};

module.exports = { createQuote, getQuotes };