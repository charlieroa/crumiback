// =============================================
// Controlador: src/controllers/remissionController.js
// Manejo de Remisiones (Documentos de Entrega)
// =============================================

const db = require('../config/db');

// =============================================
// OBTENER TODAS LAS REMISIONES
// =============================================
const getRemissions = async (req, res) => {
    try {
        const tenantId = req.user?.tenantId || req.query.tenantId || 1;

        const result = await db.query(`
            SELECT 
                r.*,
                (SELECT COUNT(*) FROM remission_items WHERE remission_id = r.id) as total_items
            FROM remissions r
            WHERE r.tenant_id = $1
            ORDER BY r.created_at DESC
        `, [tenantId]);

        res.json({
            success: true,
            remissions: result.rows
        });
    } catch (error) {
        console.error('❌ Error al obtener remisiones:', error);
        res.status(500).json({
            success: false,
            error: 'Error al obtener remisiones',
            details: error.message
        });
    }
};

// =============================================
// OBTENER UNA REMISIÓN POR ID
// =============================================
const getRemissionById = async (req, res) => {
    try {
        const { id } = req.params;

        // Validar que el ID sea un número
        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido'
            });
        }

        // Obtener remisión
        const remissionResult = await db.query(`
            SELECT * FROM remissions WHERE id = $1
        `, [id]);

        if (remissionResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Remisión no encontrada'
            });
        }

        // Obtener items
        const itemsResult = await db.query(`
            SELECT * FROM remission_items WHERE remission_id = $1 ORDER BY id
        `, [id]);

        res.json({
            success: true,
            remission: {
                ...remissionResult.rows[0],
                items: itemsResult.rows
            }
        });
    } catch (error) {
        console.error('❌ Error al obtener remisión:', error);
        res.status(500).json({
            success: false,
            error: 'Error al obtener remisión',
            details: error.message
        });
    }
};

// =============================================
// CREAR NUEVA REMISIÓN
// =============================================
const createRemission = async (req, res) => {
    const client = await db.getClient();

    try {
        await client.query('BEGIN');

        const tenantId = req.user?.tenantId || req.body.tenantId || 1;
        const createdBy = req.user?.id || req.body.createdBy;

        const {
            // Cliente
            clientId,
            clientNit,
            clientName,
            clientDocType = 'CC',
            clientEmail,

            // Documento
            warehouse = 'Principal',
            priceList = 'General',
            dateIssue,
            deliveryDate,

            // Entrega
            deliveryAddress,
            receiverName,
            receiverDoc,

            // Pago (referencia)
            paymentMethod,
            paymentMeanCode,

            // Notas
            notes,
            terms,

            // Items
            items = []
        } = req.body;

        // =============================================
        // VALIDACIONES
        // =============================================
        if (!clientName || clientName.trim() === '') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'El nombre del cliente es obligatorio'
            });
        }

        if (!items || items.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'Debe incluir al menos un item en la remisión'
            });
        }

        // Validar que todos los items tengan datos mínimos
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (!item.item && !item.description) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: `El item #${i + 1} debe tener una descripción`
                });
            }
            if (!item.quantity || item.quantity <= 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: `El item #${i + 1} debe tener una cantidad válida`
                });
            }
            if (!item.unitPrice || item.unitPrice < 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: `El item #${i + 1} debe tener un precio unitario válido`
                });
            }
        }

        // =============================================
        // 1. GENERAR NÚMERO DE REMISIÓN
        // =============================================
        const seqResult = await client.query(`
            SELECT current_number, prefix 
            FROM document_sequences 
            WHERE tenant_id = $1 AND code = 'REM'
            FOR UPDATE
        `, [tenantId]);

        let remissionNumber;
        if (seqResult.rows.length > 0) {
            const { current_number, prefix } = seqResult.rows[0];
            const nextNumber = current_number + 1;
            remissionNumber = `${prefix || 'REM-'}${nextNumber.toString().padStart(6, '0')}`;

            await client.query(`
                UPDATE document_sequences 
                SET current_number = $1, updated_at = NOW() 
                WHERE tenant_id = $2 AND code = 'REM'
            `, [nextNumber, tenantId]);
        } else {
            // Crear secuencia si no existe
            await client.query(`
                INSERT INTO document_sequences (tenant_id, code, prefix, current_number, start_number)
                VALUES ($1, 'REM', 'REM-', 1, 1)
            `, [tenantId]);
            remissionNumber = 'REM-000001';
        }

        // =============================================
        // 2. CALCULAR TOTALES
        // =============================================
        let subtotal = 0;
        let totalTax = 0;
        let totalDiscount = 0;

        const processedItems = items.map(item => {
            const qty = Number(item.quantity) || 1;
            const unitPrice = Number(item.unitPrice) || 0;
            const discountPercent = Number(item.discount) || 0;
            const taxPercent = Number(item.tax) || 0;

            const lineSubtotal = qty * unitPrice;
            const discountAmount = lineSubtotal * (discountPercent / 100);
            const taxableAmount = lineSubtotal - discountAmount;
            const taxAmount = taxableAmount * (taxPercent / 100);
            const totalLine = taxableAmount + taxAmount;

            subtotal += lineSubtotal;
            totalDiscount += discountAmount;
            totalTax += taxAmount;

            return {
                ...item,
                quantity: qty,
                unitPrice,
                discountPercent,
                taxPercent,
                taxAmount,
                totalLine,
                totalPrice: totalLine
            };
        });

        const total = subtotal - totalDiscount + totalTax;

        // =============================================
        // 3. INSERTAR REMISIÓN
        // =============================================
        const remissionResult = await client.query(`
            INSERT INTO remissions (
                tenant_id, remission_number,
                client_id, client_nit, client_name, client_doc_type, client_email,
                document_type, warehouse, price_list, created_by,
                date_issue, delivery_date,
                delivery_address, receiver_name, receiver_doc,
                subtotal, tax_amount, discount_amount, total,
                payment_method, payment_mean_code,
                notes, terms_conditions,
                status
            ) VALUES (
                $1, $2,
                $3, $4, $5, $6, $7,
                'Remisión', $8, $9, $10,
                $11, $12,
                $13, $14, $15,
                $16, $17, $18, $19,
                $20, $21,
                $22, $23,
                'PENDIENTE'
            )
            RETURNING *
        `, [
            tenantId, remissionNumber,
            clientId || null, clientNit || null, clientName, clientDocType, clientEmail || null,
            warehouse, priceList, createdBy,
            dateIssue || new Date(), deliveryDate || null,
            deliveryAddress || null, receiverName || null, receiverDoc || null,
            subtotal, totalTax, totalDiscount, total,
            paymentMethod || null, paymentMeanCode || null,
            notes || null, terms || null
        ]);

        const remission = remissionResult.rows[0];

        // =============================================
        // 4. INSERTAR ITEMS
        // =============================================
        for (const item of processedItems) {
            await client.query(`
                INSERT INTO remission_items (
                    remission_id, item_type, description, reference, additional_description,
                    quantity, unit_price, discount_percent, tax_percent, tax_amount,
                    total_line, total_price, seller_id
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            `, [
                remission.id,
                item.itemType || 'product',
                item.item || item.description,
                item.reference || null,
                item.description || item.additionalDescription || null,
                item.quantity,
                item.unitPrice,
                item.discountPercent,
                item.taxPercent,
                item.taxAmount,
                item.totalLine,
                item.totalPrice,
                item.sellerId || null
            ]);
        }

        await client.query('COMMIT');

        // =============================================
        // 5. RESPUESTA
        // =============================================
        res.status(201).json({
            success: true,
            message: 'Remisión creada exitosamente',
            remission: {
                id: remission.id,
                number: remission.remission_number,
                clientName: remission.client_name,
                total: remission.total,
                status: remission.status,
                dateIssue: remission.date_issue,
                deliveryDate: remission.delivery_date
            }
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error al crear remisión:', error);
        res.status(500).json({
            success: false,
            error: 'Error al crear remisión',
            details: error.message
        });
    } finally {
        client.release();
    }
};

// =============================================
// ACTUALIZAR REMISIÓN
// =============================================
const updateRemission = async (req, res) => {
    const client = await db.getClient();

    try {
        await client.query('BEGIN');

        const { id } = req.params;
        const {
            clientName,
            clientEmail,
            deliveryDate,
            deliveryAddress,
            receiverName,
            receiverDoc,
            notes,
            terms,
            status,
            items
        } = req.body;

        // Validar ID
        if (isNaN(id)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'ID inválido'
            });
        }

        // Verificar que existe
        const existing = await client.query('SELECT * FROM remissions WHERE id = $1', [id]);
        if (existing.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false,
                error: 'Remisión no encontrada'
            });
        }

        // No permitir editar si ya fue facturada
        if (existing.rows[0].status === 'FACTURADO') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'No se puede editar una remisión ya facturada'
            });
        }

        // Actualizar campos básicos
        await client.query(`
            UPDATE remissions SET
                client_name = COALESCE($1, client_name),
                client_email = COALESCE($2, client_email),
                delivery_date = COALESCE($3, delivery_date),
                delivery_address = COALESCE($4, delivery_address),
                receiver_name = COALESCE($5, receiver_name),
                receiver_doc = COALESCE($6, receiver_doc),
                notes = COALESCE($7, notes),
                terms_conditions = COALESCE($8, terms_conditions),
                status = COALESCE($9, status),
                updated_at = NOW()
            WHERE id = $10
        `, [clientName, clientEmail, deliveryDate, deliveryAddress, receiverName, receiverDoc, notes, terms, status, id]);

        // Si hay items nuevos, recalcular totales
        if (items && Array.isArray(items) && items.length > 0) {
            // Validar items
            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                if (!item.item && !item.description) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({
                        success: false,
                        error: `El item #${i + 1} debe tener una descripción`
                    });
                }
                if (!item.quantity || item.quantity <= 0) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({
                        success: false,
                        error: `El item #${i + 1} debe tener una cantidad válida`
                    });
                }
            }

            // Eliminar items anteriores
            await client.query('DELETE FROM remission_items WHERE remission_id = $1', [id]);

            let subtotal = 0;
            let totalTax = 0;
            let totalDiscount = 0;

            for (const item of items) {
                const qty = Number(item.quantity) || 1;
                const unitPrice = Number(item.unitPrice) || 0;
                const discountPercent = Number(item.discount) || 0;
                const taxPercent = Number(item.tax) || 0;

                const lineSubtotal = qty * unitPrice;
                const discountAmount = lineSubtotal * (discountPercent / 100);
                const taxableAmount = lineSubtotal - discountAmount;
                const taxAmount = taxableAmount * (taxPercent / 100);
                const totalLine = taxableAmount + taxAmount;

                subtotal += lineSubtotal;
                totalDiscount += discountAmount;
                totalTax += taxAmount;

                await client.query(`
                    INSERT INTO remission_items (
                        remission_id, item_type, description, reference, additional_description,
                        quantity, unit_price, discount_percent, tax_percent, tax_amount,
                        total_line, total_price, seller_id
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
                `, [
                    id,
                    item.itemType || 'product',
                    item.item || item.description,
                    item.reference || null,
                    item.description || null,
                    qty,
                    unitPrice,
                    discountPercent,
                    taxPercent,
                    taxAmount,
                    totalLine,
                    totalLine,
                    item.sellerId || null
                ]);
            }

            const total = subtotal - totalDiscount + totalTax;

            await client.query(`
                UPDATE remissions SET
                    subtotal = $1,
                    tax_amount = $2,
                    discount_amount = $3,
                    total = $4,
                    updated_at = NOW()
                WHERE id = $5
            `, [subtotal, totalTax, totalDiscount, total, id]);
        }

        await client.query('COMMIT');

        // Obtener remisión actualizada con items
        const updated = await db.query('SELECT * FROM remissions WHERE id = $1', [id]);
        const itemsResult = await db.query('SELECT * FROM remission_items WHERE remission_id = $1', [id]);

        res.json({
            success: true,
            message: 'Remisión actualizada exitosamente',
            remission: {
                ...updated.rows[0],
                items: itemsResult.rows
            }
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error al actualizar remisión:', error);
        res.status(500).json({
            success: false,
            error: 'Error al actualizar remisión',
            details: error.message
        });
    } finally {
        client.release();
    }
};

// =============================================
// CAMBIAR ESTADO DE REMISIÓN
// =============================================
const updateRemissionStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        // Validar ID
        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido'
            });
        }

        // Validar estado
        const validStatuses = ['PENDIENTE', 'ENTREGADO', 'FACTURADO', 'ANULADO'];
        if (!status || !validStatuses.includes(status)) {
            return res.status(400).json({
                success: false,
                error: 'Estado inválido',
                validStatuses
            });
        }

        // Verificar que existe
        const existing = await db.query('SELECT status FROM remissions WHERE id = $1', [id]);
        if (existing.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Remisión no encontrada'
            });
        }

        // No permitir cambiar estado si ya fue facturada (excepto anular)
        if (existing.rows[0].status === 'FACTURADO' && status !== 'ANULADO') {
            return res.status(400).json({
                success: false,
                error: 'No se puede cambiar el estado de una remisión ya facturada'
            });
        }

        const result = await db.query(`
            UPDATE remissions 
            SET status = $1, updated_at = NOW() 
            WHERE id = $2 
            RETURNING *
        `, [status, id]);

        res.json({
            success: true,
            message: `Remisión marcada como ${status}`,
            remission: result.rows[0]
        });
    } catch (error) {
        console.error('❌ Error al actualizar estado:', error);
        res.status(500).json({
            success: false,
            error: 'Error al actualizar estado',
            details: error.message
        });
    }
};

// =============================================
// CONVERTIR REMISIÓN A FACTURA
// =============================================
const convertToInvoice = async (req, res) => {
    const client = await db.getClient();

    try {
        await client.query('BEGIN');

        const { id } = req.params;

        // Validar ID
        if (isNaN(id)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'ID inválido'
            });
        }

        // Obtener remisión
        const remResult = await client.query(`
            SELECT * FROM remissions WHERE id = $1
        `, [id]);

        if (remResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false,
                error: 'Remisión no encontrada'
            });
        }

        const remission = remResult.rows[0];

        // Validar estado
        if (remission.status === 'FACTURADO') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'Esta remisión ya fue facturada'
            });
        }

        if (remission.status === 'ANULADO') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'No se puede facturar una remisión anulada'
            });
        }

        // Obtener items de la remisión
        const itemsResult = await client.query(`
            SELECT * FROM remission_items WHERE remission_id = $1
        `, [id]);

        // Validar que tenga items
        if (itemsResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'La remisión no tiene items para facturar'
            });
        }

        // Generar número de factura
        const seqResult = await client.query(`
            SELECT current_number, prefix 
            FROM document_sequences 
            WHERE tenant_id = $1 AND code = 'FV'
            FOR UPDATE
        `, [remission.tenant_id]);

        let invoiceNumber;
        if (seqResult.rows.length > 0) {
            const { current_number, prefix } = seqResult.rows[0];
            const nextNumber = current_number + 1;
            invoiceNumber = `${prefix || 'FV'}${nextNumber.toString().padStart(8, '0')}`;

            await client.query(`
                UPDATE document_sequences 
                SET current_number = $1, updated_at = NOW() 
                WHERE tenant_id = $2 AND code = 'FV'
            `, [nextNumber, remission.tenant_id]);
        } else {
            invoiceNumber = `FV${Date.now()}`;
        }

        // Crear factura
        const invoiceResult = await client.query(`
            INSERT INTO invoices (
                tenant_id, invoice_number, document_type,
                client_id, client_nit, client_name, client_doc_type, client_email,
                warehouse, price_list, created_by,
                date_issue, time_issue,
                subtotal, tax_amount, discount_amount, total,
                payment_method, payment_mean_code,
                notes, terms_conditions, reference,
                status, dian_status
            ) VALUES (
                $1, $2, 'factura',
                $3, $4, $5, $6, $7,
                $8, $9, $10,
                CURRENT_DATE, CURRENT_TIME,
                $11, $12, $13, $14,
                $15, $16,
                $17, $18, $19,
                'paid', 'BORRADOR'
            )
            RETURNING *
        `, [
            remission.tenant_id, invoiceNumber,
            remission.client_id, remission.client_nit, remission.client_name,
            remission.client_doc_type, remission.client_email,
            remission.warehouse, remission.price_list, remission.created_by,
            remission.subtotal, remission.tax_amount, remission.discount_amount, remission.total,
            remission.payment_method, remission.payment_mean_code,
            remission.notes, remission.terms_conditions,
            `Generada desde Remisión ${remission.remission_number}`
        ]);

        const invoice = invoiceResult.rows[0];

        // Copiar items a la factura
        for (const item of itemsResult.rows) {
            await client.query(`
                INSERT INTO invoice_items (
                    invoice_id, item_type, description, reference, additional_description,
                    quantity, unit_price, discount_percent, tax_percent, tax_amount,
                    total_line, total_price, seller_id
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            `, [
                invoice.id,
                item.item_type,
                item.description,
                item.reference,
                item.additional_description,
                item.quantity,
                item.unit_price,
                item.discount_percent,
                item.tax_percent,
                item.tax_amount,
                item.total_line,
                item.total_price,
                item.seller_id
            ]);
        }

        // Actualizar remisión
        await client.query(`
            UPDATE remissions 
            SET status = 'FACTURADO', converted_to_invoice_id = $1, updated_at = NOW()
            WHERE id = $2
        `, [invoice.id, id]);

        await client.query('COMMIT');

        res.json({
            success: true,
            message: 'Remisión convertida a factura exitosamente',
            invoice: {
                id: invoice.id,
                number: invoice.invoice_number,
                total: invoice.total
            },
            remission: {
                id: remission.id,
                number: remission.remission_number,
                newStatus: 'FACTURADO'
            }
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error al convertir a factura:', error);
        res.status(500).json({
            success: false,
            error: 'Error al convertir a factura',
            details: error.message
        });
    } finally {
        client.release();
    }
};

// =============================================
// ELIMINAR REMISIÓN
// =============================================
const deleteRemission = async (req, res) => {
    try {
        const { id } = req.params;

        // Validar ID
        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido'
            });
        }

        // Verificar estado antes de eliminar
        const existing = await db.query('SELECT status FROM remissions WHERE id = $1', [id]);

        if (existing.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Remisión no encontrada'
            });
        }

        if (existing.rows[0].status === 'FACTURADO') {
            return res.status(400).json({
                success: false,
                error: 'No se puede eliminar una remisión ya facturada'
            });
        }

        // Los items se eliminan automáticamente por ON DELETE CASCADE
        await db.query('DELETE FROM remissions WHERE id = $1', [id]);

        res.json({
            success: true,
            message: 'Remisión eliminada correctamente'
        });
    } catch (error) {
        console.error('❌ Error al eliminar remisión:', error);
        res.status(500).json({
            success: false,
            error: 'Error al eliminar remisión',
            details: error.message
        });
    }
};

// =============================================
// EXPORTAR CONTROLADORES
// =============================================
module.exports = {
    getRemissions,
    getRemissionById,
    createRemission,
    updateRemission,
    updateRemissionStatus,
    convertToInvoice,
    deleteRemission
};