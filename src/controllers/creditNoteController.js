// =============================================
// Controlador: src/controllers/creditNoteController.js
// Manejo de Notas Crédito
// =============================================

const db = require('../config/db');

// =============================================
// OBTENER TODAS LAS NOTAS CRÉDITO
// =============================================
const getCreditNotes = async (req, res) => {
    try {
        const tenantId = req.user?.tenantId || req.query.tenantId || 1;

        const result = await db.query(
            `
      SELECT 
        c.*,
        (SELECT COUNT(*) FROM credit_note_items WHERE credit_note_id = c.id) AS total_items
      FROM credit_notes c
      WHERE c.tenant_id = $1
      ORDER BY c.date_issue DESC, c.created_at DESC NULLS LAST
      `,
            [tenantId]
        );

        res.json({
            success: true,
            creditNotes: result.rows,
        });
    } catch (error) {
        console.error('❌ Error al obtener notas crédito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al obtener notas crédito',
            details: error.message,
        });
    }
};

// =============================================
// OBTENER UNA NOTA CRÉDITO POR ID
// =============================================
const getCreditNoteById = async (req, res) => {
    try {
        const { id } = req.params;

        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido',
            });
        }

        const creditNoteResult = await db.query(
            `SELECT * FROM credit_notes WHERE id = $1`,
            [id]
        );

        if (creditNoteResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Nota crédito no encontrada',
            });
        }

        const itemsResult = await db.query(
            `
      SELECT * 
      FROM credit_note_items 
      WHERE credit_note_id = $1 
      ORDER BY id
      `,
            [id]
        );

        res.json({
            success: true,
            creditNote: {
                ...creditNoteResult.rows[0],
                items: itemsResult.rows,
            },
        });
    } catch (error) {
        console.error('❌ Error al obtener nota crédito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al obtener nota crédito',
            details: error.message,
        });
    }
};

// =============================================
// CREAR NUEVA NOTA CRÉDITO
// =============================================
const createCreditNote = async (req, res) => {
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
                error: 'Debe incluir al menos un item en la nota crédito',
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
        // 1. GENERAR NÚMERO DE NOTA CRÉDITO (document_sequences.code = 'NC')
        // =========================
        const seqResult = await client.query(
            `
      SELECT current_number, prefix
      FROM document_sequences
      WHERE tenant_id = $1
        AND code = 'NC'
      FOR UPDATE
      `,
            [tenantId]
        );

        let creditNoteNumber;

        if (seqResult.rows.length > 0) {
            const { current_number, prefix } = seqResult.rows[0];
            const nextNumber = current_number + 1;

            creditNoteNumber = `${prefix || 'NC-'}${nextNumber
                .toString()
                .padStart(6, '0')}`;

            await client.query(
                `
        UPDATE document_sequences
        SET current_number = $1, updated_at = NOW()
        WHERE tenant_id = $2 AND code = 'NC'
        `,
                [nextNumber, tenantId]
            );
        } else {
            await client.query(
                `
        INSERT INTO document_sequences (tenant_id, code, prefix, current_number, start_number)
        VALUES ($1, 'NC', 'NC-', 1, 1)
        `,
                [tenantId]
            );

            creditNoteNumber = 'NC-000001';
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
        // 3. INSERTAR NOTA CRÉDITO
        // =========================
        const creditNoteResult = await client.query(
            `
      INSERT INTO credit_notes (
        tenant_id, credit_note_number,
        client_id, client_nit, client_name, client_doc_type, client_email,
        related_invoice_id, related_invoice_number,
        document_type, warehouse, price_list, created_by,
        date_issue,
        subtotal, tax_amount, discount_amount, total,
        payment_method, payment_mean_code,
        notes, reference_note, terms_conditions, reason,
        status, applied_to_invoice, applied_at,
        created_at
      ) VALUES (
        $1, $2,
        $3, $4, $5, $6, $7,
        $8, $9,
        'Nota Crédito', $10, $11, $12,
        $13,
        $14, $15, $16, $17,
        $18, $19,
        $20, $21, $22, $23,
        'BORRADOR', false, NULL,
        NOW()
      )
      RETURNING *
      `,
            [
                tenantId,
                creditNoteNumber,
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

        const creditNote = creditNoteResult.rows[0];

        // =========================
        // 4. INSERTAR ITEMS
        // =========================
        for (const item of processedItems) {
            await client.query(
                `
        INSERT INTO credit_note_items (
          credit_note_id, item_type, description, reference, additional_description,
          quantity, unit_price, discount_percent, tax_percent, tax_amount,
          total_line, total_price, seller_id, created_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8, $9, $10,
          $11, $12, $13, NOW()
        )
        `,
                [
                    creditNote.id,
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
            message: 'Nota crédito creada exitosamente',
            creditNote: {
                id: creditNote.id,
                number: creditNote.credit_note_number,
                clientName: creditNote.client_name,
                total: creditNote.total,
                status: creditNote.status,
                dateIssue: creditNote.date_issue,
                relatedInvoiceNumber: creditNote.related_invoice_number,
            },
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error al crear nota crédito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al crear nota crédito',
            details: error.message,
        });
    } finally {
        client.release();
    }
};

// =============================================
// ACTUALIZAR NOTA CRÉDITO
// =============================================
const updateCreditNote = async (req, res) => {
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
            'SELECT * FROM credit_notes WHERE id = $1',
            [id]
        );

        if (existingResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false,
                error: 'Nota crédito no encontrada',
            });
        }

        const existing = existingResult.rows[0];

        // Si ya está anulada, no se puede editar
        if (existing.status === 'ANULADA') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'No se puede editar una nota crédito anulada',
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
      UPDATE credit_notes SET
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
                'DELETE FROM credit_note_items WHERE credit_note_id = $1',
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
          INSERT INTO credit_note_items (
            credit_note_id, item_type, description, reference, additional_description,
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
        UPDATE credit_notes SET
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
            'SELECT * FROM credit_notes WHERE id = $1',
            [id]
        );
        const itemsResult = await db.query(
            'SELECT * FROM credit_note_items WHERE credit_note_id = $1 ORDER BY id',
            [id]
        );

        res.json({
            success: true,
            message: 'Nota crédito actualizada exitosamente',
            creditNote: {
                ...updated.rows[0],
                items: itemsResult.rows,
            },
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error al actualizar nota crédito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al actualizar nota crédito',
            details: error.message,
        });
    } finally {
        client.release();
    }
};

// =============================================
// CAMBIAR ESTADO DE NOTA CRÉDITO
// =============================================
const updateCreditNoteStatus = async (req, res) => {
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

        const existingResult = await db.query(
            'SELECT status, applied_to_invoice FROM credit_notes WHERE id = $1',
            [id]
        );

        if (existingResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Nota crédito no encontrada',
            });
        }

        const existing = existingResult.rows[0];

        // Si ya está anulada, no se puede cambiar a otro estado
        if (existing.status === 'ANULADA' && status !== 'ANULADA') {
            return res.status(400).json({
                success: false,
                error: 'No se puede cambiar el estado de una nota crédito anulada',
            });
        }

        let appliedToInvoice = existing.applied_to_invoice;
        let appliedAt = null;

        if (status === 'APLICADA') {
            appliedToInvoice = true;
            appliedAt = new Date();
        } else if (status === 'BORRADOR' || status === 'ANULADA') {
            appliedToInvoice = false;
            appliedAt = null;
        }

        const result = await db.query(
            `
      UPDATE credit_notes
      SET status = $1,
          applied_to_invoice = $2,
          applied_at = $3,
          updated_at = NOW()
      WHERE id = $4
      RETURNING *
      `,
            [status, appliedToInvoice, appliedAt, id]
        );

        res.json({
            success: true,
            message: `Nota crédito marcada como ${status}`,
            creditNote: result.rows[0],
        });
    } catch (error) {
        console.error('❌ Error al actualizar estado de nota crédito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al actualizar estado de nota crédito',
            details: error.message,
        });
    }
};

// =============================================
// ELIMINAR NOTA CRÉDITO
// =============================================
const deleteCreditNote = async (req, res) => {
    try {
        const { id } = req.params;

        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido',
            });
        }

        const existingResult = await db.query(
            'SELECT status, applied_to_invoice FROM credit_notes WHERE id = $1',
            [id]
        );

        if (existingResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Nota crédito no encontrada',
            });
        }

        const existing = existingResult.rows[0];

        if (existing.status !== 'BORRADOR') {
            return res.status(400).json({
                success: false,
                error: 'Solo se pueden eliminar notas crédito en estado BORRADOR',
            });
        }

        if (existing.applied_to_invoice) {
            return res.status(400).json({
                success: false,
                error: 'No se puede eliminar una nota crédito ya aplicada a factura',
            });
        }

        await db.query('DELETE FROM credit_notes WHERE id = $1', [id]);

        res.json({
            success: true,
            message: 'Nota crédito eliminada correctamente',
        });
    } catch (error) {
        console.error('❌ Error al eliminar nota crédito:', error);
        res.status(500).json({
            success: false,
            error: 'Error al eliminar nota crédito',
            details: error.message,
        });
    }
};

// =============================================
// EXPORTAR CONTROLADOR
// =============================================
module.exports = {
    getCreditNotes,
    getCreditNoteById,
    createCreditNote,
    updateCreditNote,
    updateCreditNoteStatus,
    deleteCreditNote,
};
