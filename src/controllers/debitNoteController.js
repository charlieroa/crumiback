// =============================================
// Controlador: src/controllers/debitNoteController.js
// Manejo de Notas Débito
// =============================================

const db = require('../config/db');

// =============================================
// OBTENER TODAS LAS NOTAS DÉBITO
// =============================================
const getDebitNotes = async (req, res) => {
    try {
        const tenantId = req.user?.tenantId || req.query.tenantId || 1;

        const result = await db.query(
            `
      SELECT 
        d.*,
        (SELECT COUNT(*) FROM debit_note_items WHERE debit_note_id = d.id) AS total_items
      FROM debit_notes d
      WHERE d.tenant_id = $1
      ORDER BY d.date_issue DESC, d.created_at DESC NULLS LAST
      `,
            [tenantId]
        );

        res.json({
            success: true,
            debitNotes: result.rows,
        });
    } catch (error) {
        console.error('❌ Error al obtener notas débito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al obtener notas débito',
            details: error.message,
        });
    }
};

// =============================================
// OBTENER UNA NOTA DÉBITO POR ID
// =============================================
const getDebitNoteById = async (req, res) => {
    try {
        const { id } = req.params;

        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido',
            });
        }

        const debitNoteResult = await db.query(
            `SELECT * FROM debit_notes WHERE id = $1`,
            [id]
        );

        if (debitNoteResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Nota débito no encontrada',
            });
        }

        const itemsResult = await db.query(
            `
      SELECT * 
      FROM debit_note_items 
      WHERE debit_note_id = $1 
      ORDER BY id
      `,
            [id]
        );

        res.json({
            success: true,
            debitNote: {
                ...debitNoteResult.rows[0],
                items: itemsResult.rows,
            },
        });
    } catch (error) {
        console.error('❌ Error al obtener nota débito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al obtener nota débito',
            details: error.message,
        });
    }
};

// =============================================
// CREAR NUEVA NOTA DÉBITO
// =============================================
const createDebitNote = async (req, res) => {
    const client = await db.getClient();

    try {
        await client.query('BEGIN');

        const tenantId = req.user?.tenantId || req.body.tenantId || 1;
        const createdBy = req.user?.id || req.body.createdBy || null;

        const {
            // Cliente
            clientId,
            clientNit,
            clientName,
            clientDocType = 'CC',
            clientEmail,

            // Relación con factura
            relatedInvoiceId,
            relatedInvoiceNumber,

            // Documento
            warehouse = 'Principal',
            priceList = 'General',
            dateIssue,

            // Pago / referencia
            paymentMethod,
            paymentMeanCode,

            // Notas
            notes,
            referenceNote,
            terms,
            reason,

            // Items
            items = [],
        } = req.body;

        // =========================
        // VALIDACIONES
        // =========================
        if (!clientName || clientName.trim() === '') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'El nombre del cliente es obligatorio',
            });
        }

        if (!items || items.length === 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'Debe incluir al menos un item en la nota débito',
            });
        }

        for (let i = 0; i < items.length; i++) {
            const item = items[i];

            if (!item.item && !item.description) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: `El item #${i + 1} debe tener una descripción`,
                });
            }

            if (!item.quantity || item.quantity <= 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: `El item #${i + 1} debe tener una cantidad válida`,
                });
            }

            if (item.unitPrice == null || Number(item.unitPrice) < 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: `El item #${i + 1} debe tener un precio unitario válido`,
                });
            }
        }

        // =========================
        // 1. GENERAR NÚMERO DE NOTA DÉBITO (document_sequences.code = 'ND')
        // =========================
        const seqResult = await client.query(
            `
      SELECT current_number, prefix
      FROM document_sequences
      WHERE tenant_id = $1
        AND code = 'ND'
      FOR UPDATE
      `,
            [tenantId]
        );

        let debitNoteNumber;

        if (seqResult.rows.length > 0) {
            const { current_number, prefix } = seqResult.rows[0];
            const nextNumber = current_number + 1;

            debitNoteNumber = `${prefix || 'ND-'}${nextNumber
                .toString()
                .padStart(6, '0')}`;

            await client.query(
                `
        UPDATE document_sequences
        SET current_number = $1, updated_at = NOW()
        WHERE tenant_id = $2 AND code = 'ND'
        `,
                [nextNumber, tenantId]
            );
        } else {
            await client.query(
                `
        INSERT INTO document_sequences (tenant_id, code, prefix, current_number, start_number)
        VALUES ($1, 'ND', 'ND-', 1, 1)
        `,
                [tenantId]
            );

            debitNoteNumber = 'ND-000001';
        }

        // =========================
        // 2. CALCULAR TOTALES
        // =========================
        let subtotal = 0;
        let totalTax = 0;
        let totalDiscount = 0;

        const processedItems = items.map((item) => {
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
                totalPrice: totalLine,
            };
        });

        const total = subtotal - totalDiscount + totalTax;

        // =========================
        // 3. INSERTAR NOTA DÉBITO
        // =========================
        const debitNoteResult = await client.query(
            `
      INSERT INTO debit_notes (
        tenant_id, debit_note_number,
        client_id, client_nit, client_name, client_doc_type, client_email,
        related_invoice_id, related_invoice_number,
        document_type, warehouse, price_list, created_by,
        date_issue,
        subtotal, tax_amount, discount_amount, total,
        payment_method, payment_mean_code,
        notes, reference_note, terms_conditions, reason,
        status, created_at
      ) VALUES (
        $1, $2,
        $3, $4, $5, $6, $7,
        $8, $9,
        'Nota Débito', $10, $11, $12,
        $13,
        $14, $15, $16, $17,
        $18, $19,
        $20, $21, $22, $23,
        'BORRADOR', NOW()
      )
      RETURNING *
      `,
            [
                tenantId,
                debitNoteNumber,
                clientId || null,
                clientNit || null,
                clientName,
                clientDocType,
                clientEmail || null,
                relatedInvoiceId || null,
                relatedInvoiceNumber || null,
                warehouse,
                priceList,
                createdBy,
                dateIssue || new Date(),
                subtotal,
                totalTax,
                totalDiscount,
                total,
                paymentMethod || null,
                paymentMeanCode || null,
                notes || null,
                referenceNote || null,
                terms || null,
                reason || null,
            ]
        );

        const debitNote = debitNoteResult.rows[0];

        // =========================
        // 4. INSERTAR ITEMS
        // =========================
        for (const item of processedItems) {
            await client.query(
                `
        INSERT INTO debit_note_items (
          debit_note_id, item_type, description, reference, additional_description,
          quantity, unit_price, discount_percent, tax_percent, tax_amount,
          total_line, total_price, seller_id, created_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10,
          $11, $12, $13, NOW()
        )
        `,
                [
                    debitNote.id,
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
                    item.sellerId || null,
                ]
            );
        }

        await client.query('COMMIT');

        res.status(201).json({
            success: true,
            message: 'Nota débito creada exitosamente',
            debitNote: {
                id: debitNote.id,
                number: debitNote.debit_note_number,
                clientName: debitNote.client_name,
                total: debitNote.total,
                status: debitNote.status,
                dateIssue: debitNote.date_issue,
                relatedInvoiceNumber: debitNote.related_invoice_number,
            },
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error al crear nota débito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al crear nota débito',
            details: error.message,
        });
    } finally {
        client.release();
    }
};

// =============================================
// ACTUALIZAR NOTA DÉBITO
// =============================================
const updateDebitNote = async (req, res) => {
    const client = await db.getClient();

    try {
        await client.query('BEGIN');

        const { id } = req.params;

        if (isNaN(id)) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'ID inválido',
            });
        }

        const existingResult = await client.query(
            'SELECT * FROM debit_notes WHERE id = $1',
            [id]
        );

        if (existingResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false,
                error: 'Nota débito no encontrada',
            });
        }

        const existing = existingResult.rows[0];

        if (existing.status === 'ANULADA') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'No se puede editar una nota débito anulada',
            });
        }

        const {
            clientName,
            clientEmail,
            clientDocType,
            clientNit,
            relatedInvoiceId,
            relatedInvoiceNumber,
            dateIssue,
            paymentMethod,
            paymentMeanCode,
            notes,
            referenceNote,
            terms,
            reason,
            status,
            items,
        } = req.body;

        // Actualizar encabezado
        await client.query(
            `
      UPDATE debit_notes SET
        client_name = COALESCE($1, client_name),
        client_email = COALESCE($2, client_email),
        client_doc_type = COALESCE($3, client_doc_type),
        client_nit = COALESCE($4, client_nit),
        related_invoice_id = COALESCE($5, related_invoice_id),
        related_invoice_number = COALESCE($6, related_invoice_number),
        date_issue = COALESCE($7, date_issue),
        payment_method = COALESCE($8, payment_method),
        payment_mean_code = COALESCE($9, payment_mean_code),
        notes = COALESCE($10, notes),
        reference_note = COALESCE($11, reference_note),
        terms_conditions = COALESCE($12, terms_conditions),
        reason = COALESCE($13, reason),
        status = COALESCE($14, status),
        updated_at = NOW()
      WHERE id = $15
      `,
            [
                clientName,
                clientEmail,
                clientDocType,
                clientNit,
                relatedInvoiceId,
                relatedInvoiceNumber,
                dateIssue,
                paymentMethod,
                paymentMeanCode,
                notes,
                referenceNote,
                terms,
                reason,
                status,
                id,
            ]
        );

        // Reemplazar items si vienen
        if (items && Array.isArray(items) && items.length > 0) {
            for (let i = 0; i < items.length; i++) {
                const item = items[i];

                if (!item.item && !item.description) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({
                        success: false,
                        error: `El item #${i + 1} debe tener una descripción`,
                    });
                }

                if (!item.quantity || item.quantity <= 0) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({
                        success: false,
                        error: `El item #${i + 1} debe tener una cantidad válida`,
                    });
                }
            }

            await client.query(
                'DELETE FROM debit_note_items WHERE debit_note_id = $1',
                [id]
            );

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

                await client.query(
                    `
          INSERT INTO debit_note_items (
            debit_note_id, item_type, description, reference, additional_description,
            quantity, unit_price, discount_percent, tax_percent, tax_amount,
            total_line, total_price, seller_id, created_at
          ) VALUES (
            $1, $2, $3, $4, $5,
            $6, $7, $8, $9, $10,
            $11, $12, $13, NOW()
          )
          `,
                    [
                        id,
                        item.itemType || 'product',
                        item.item || item.description,
                        item.reference || null,
                        item.description || item.additionalDescription || null,
                        qty,
                        unitPrice,
                        discountPercent,
                        taxPercent,
                        taxAmount,
                        totalLine,
                        totalLine,
                        item.sellerId || null,
                    ]
                );
            }

            const total = subtotal - totalDiscount + totalTax;

            await client.query(
                `
        UPDATE debit_notes SET
          subtotal = $1,
          tax_amount = $2,
          discount_amount = $3,
          total = $4,
          updated_at = NOW()
        WHERE id = $5
        `,
                [subtotal, totalTax, totalDiscount, total, id]
            );
        }

        await client.query('COMMIT');

        const updated = await db.query(
            'SELECT * FROM debit_notes WHERE id = $1',
            [id]
        );
        const itemsResult = await db.query(
            'SELECT * FROM debit_note_items WHERE debit_note_id = $1 ORDER BY id',
            [id]
        );

        res.json({
            success: true,
            message: 'Nota débito actualizada exitosamente',
            debitNote: {
                ...updated.rows[0],
                items: itemsResult.rows,
            },
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error al actualizar nota débito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al actualizar nota débito',
            details: error.message,
        });
    } finally {
        client.release();
    }
};

// =============================================
// CAMBIAR ESTADO DE NOTA DÉBITO
// =============================================
const updateDebitNoteStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido',
            });
        }

        const validStatuses = ['BORRADOR', 'APLICADA', 'ANULADA'];

        if (!status || !validStatuses.includes(status)) {
            return res.status(400).json({
                success: false,
                error: 'Estado inválido',
                validStatuses,
            });
        }

        const existing = await db.query(
            'SELECT status FROM debit_notes WHERE id = $1',
            [id]
        );

        if (existing.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Nota débito no encontrada',
            });
        }

        if (existing.rows[0].status === 'ANULADA' && status !== 'ANULADA') {
            return res.status(400).json({
                success: false,
                error: 'No se puede cambiar el estado de una nota débito anulada',
            });
        }

        const result = await db.query(
            `
      UPDATE debit_notes
      SET status = $1, updated_at = NOW()
      WHERE id = $2
      RETURNING *
      `,
            [status, id]
        );

        res.json({
            success: true,
            message: `Nota débito marcada como ${status}`,
            debitNote: result.rows[0],
        });
    } catch (error) {
        console.error('❌ Error al actualizar estado de nota débito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al actualizar estado de nota débito',
            details: error.message,
        });
    }
};

// =============================================
// ELIMINAR NOTA DÉBITO
// =============================================
const deleteDebitNote = async (req, res) => {
    try {
        const { id } = req.params;

        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido',
            });
        }

        const existing = await db.query(
            'SELECT status FROM debit_notes WHERE id = $1',
            [id]
        );

        if (existing.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Nota débito no encontrada',
            });
        }

        if (existing.rows[0].status !== 'BORRADOR') {
            return res.status(400).json({
                success: false,
                error: 'Solo se pueden eliminar notas débito en estado BORRADOR',
            });
        }

        await db.query('DELETE FROM debit_notes WHERE id = $1', [id]);

        res.json({
            success: true,
            message: 'Nota débito eliminada correctamente',
        });
    } catch (error) {
        console.error('❌ Error al eliminar nota débito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al eliminar nota débito',
            details: error.message,
        });
    }
};

// =============================================
// EXPORTAR CONTROLADOR
// =============================================
module.exports = {
    getDebitNotes,
    getDebitNoteById,
    createDebitNote,
    updateDebitNote,
    updateDebitNoteStatus,
    deleteDebitNote,
};
