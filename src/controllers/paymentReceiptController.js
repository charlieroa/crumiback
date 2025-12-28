// =============================================
// Controlador: src/controllers/paymentReceiptController.js
// Manejo de Recibos de Pago
// =============================================

const db = require('../config/db');

// =============================================
// OBTENER TODOS LOS RECIBOS DE PAGO
// =============================================
const getPaymentReceipts = async (req, res) => {
    try {
        const tenantId = req.user?.tenantId || req.query.tenantId || 1;

        const result = await db.query(
            `
      SELECT 
        pr.*,
        COALESCE(SUM(pri.amount_applied), 0) AS total_applied,
        COUNT(pri.*) AS total_invoices
      FROM payment_receipts pr
      LEFT JOIN payment_receipt_invoices pri
        ON pri.payment_receipt_id = pr.id
      WHERE pr.tenant_id = $1
      GROUP BY pr.id
      ORDER BY pr.date_issue DESC, pr.created_at DESC NULLS LAST
      `,
            [tenantId]
        );

        res.json({
            success: true,
            paymentReceipts: result.rows,
        });
    } catch (error) {
        console.error('❌ Error al obtener recibos de pago:', error);
        res.status(500).json({
            success: false,
            error: 'Error al obtener recibos de pago',
            details: error.message,
        });
    }
};

// =============================================
// OBTENER UN RECIBO DE PAGO POR ID
// =============================================
const getPaymentReceiptById = async (req, res) => {
    try {
        const { id } = req.params;

        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido',
            });
        }

        const receiptResult = await db.query(
            `SELECT * FROM payment_receipts WHERE id = $1`,
            [id]
        );

        if (receiptResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Recibo de pago no encontrado',
            });
        }

        const invoicesResult = await db.query(
            `
      SELECT 
        pri.*,
        i.invoice_number,
        i.total AS invoice_total,
        i.client_name AS invoice_client_name
      FROM payment_receipt_invoices pri
      LEFT JOIN invoices i ON i.id = pri.invoice_id
      WHERE pri.payment_receipt_id = $1
      ORDER BY pri.id
      `,
            [id]
        );

        res.json({
            success: true,
            paymentReceipt: {
                ...receiptResult.rows[0],
                invoices: invoicesResult.rows,
            },
        });
    } catch (error) {
        console.error('❌ Error al obtener recibo de pago:', error);
        res.status(500).json({
            success: false,
            error: 'Error al obtener recibo de pago',
            details: error.message,
        });
    }
};

// =============================================
// CREAR NUEVO RECIBO DE PAGO
// =============================================
const createPaymentReceipt = async (req, res) => {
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

            // Documento
            dateIssue,
            paymentDate,

            // Pago
            paymentMethod,
            paymentMeanCode,
            bankName,
            bankAccount,
            transactionReference,

            // Totales
            amount,           // total del recibo (si no viene, se calcula con invoices)
            amountReceived,   // lo que entrega el cliente
            // changeAmount -> se calcula

            // Notas
            notes,
            concept,

            // Caja
            cashSessionId,

            // Items factura
            invoices = [],    // [{ invoiceId, amountApplied }]
        } = req.body;

        // =========================
        // VALIDACIONES BÁSICAS
        // =========================
        if (!clientName || clientName.trim() === '') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'El nombre del cliente es obligatorio',
            });
        }

        if (!paymentMethod || paymentMethod.trim() === '') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'El método de pago es obligatorio',
            });
        }

        // Validar invoices array
        let totalFromInvoices = 0;

        if (Array.isArray(invoices) && invoices.length > 0) {
            for (let i = 0; i < invoices.length; i++) {
                const line = invoices[i];

                if (!line.invoiceId) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({
                        success: false,
                        error: `La línea #${i + 1} debe tener invoiceId`,
                    });
                }

                const applied = Number(line.amountApplied);

                if (!applied || applied <= 0) {
                    await client.query('ROLLBACK');
                    return res.status(400).json({
                        success: false,
                        error: `La línea #${i + 1} debe tener un monto aplicado válido`,
                    });
                }

                totalFromInvoices += applied;
            }
        }

        // Monto base del recibo
        const totalAmount = amount
            ? Number(amount)
            : totalFromInvoices;

        if (!totalAmount || totalAmount <= 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error:
                    'El monto total del recibo debe ser mayor a 0 (ya sea por "amount" o por las facturas aplicadas)',
            });
        }

        // Monto recibido
        const received = amountReceived != null
            ? Number(amountReceived)
            : totalAmount;

        if (!received || received <= 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'El monto recibido debe ser mayor a 0',
            });
        }

        const changeAmount = received - totalAmount;

        if (changeAmount < 0) {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error:
                    'El monto recibido no puede ser menor que el monto del recibo (no puede quedar cambio negativo)',
            });
        }

        // =========================
        // 1. GENERAR NÚMERO DE RECIBO (document_sequences.code = 'RP')
        // =========================
        const seqResult = await client.query(
            `
      SELECT current_number, prefix
      FROM document_sequences
      WHERE tenant_id = $1
        AND code = 'RP'
      FOR UPDATE
      `,
            [tenantId]
        );

        let receiptNumber;

        if (seqResult.rows.length > 0) {
            const { current_number, prefix } = seqResult.rows[0];
            const nextNumber = current_number + 1;

            receiptNumber = `${prefix || 'RP-'}${nextNumber
                .toString()
                .padStart(6, '0')}`;

            await client.query(
                `
        UPDATE document_sequences
        SET current_number = $1, updated_at = NOW()
        WHERE tenant_id = $2 AND code = 'RP'
        `,
                [nextNumber, tenantId]
            );
        } else {
            await client.query(
                `
        INSERT INTO document_sequences (tenant_id, code, prefix, current_number, start_number)
        VALUES ($1, 'RP', 'RP-', 1, 1)
        `,
                [tenantId]
            );

            receiptNumber = 'RP-000001';
        }

        // =========================
        // 2. INSERTAR RECIBO DE PAGO
        // =========================
        const receiptResult = await client.query(
            `
      INSERT INTO payment_receipts (
        tenant_id, receipt_number,
        client_id, client_nit, client_name, client_doc_type, client_email,
        document_type, created_by,
        date_issue, payment_date,
        amount, amount_received, change_amount,
        payment_method, payment_mean_code,
        bank_name, bank_account, transaction_reference,
        notes, concept,
        status, cash_session_id,
        created_at
      ) VALUES (
        $1, $2,
        $3, $4, $5, $6, $7,
        'Recibo de Pago', $8,
        $9, $10,
        $11, $12, $13,
        $14, $15,
        $16, $17, $18,
        $19, $20,
        'BORRADOR', $21,
        NOW()
      )
      RETURNING *
      `,
            [
                tenantId,
                receiptNumber,
                clientId || null,
                clientNit || null,
                clientName,
                clientDocType,
                clientEmail || null,
                createdBy,
                dateIssue || new Date(),
                paymentDate || new Date(),
                totalAmount,
                received,
                changeAmount,
                paymentMethod,
                paymentMeanCode || null,
                bankName || null,
                bankAccount || null,
                transactionReference || null,
                notes || null,
                concept || null,
                cashSessionId || null,
            ]
        );

        const receipt = receiptResult.rows[0];

        // =========================
        // 3. INSERTAR RELACIÓN CON FACTURAS (SI HAY)
        // =========================
        if (Array.isArray(invoices) && invoices.length > 0) {
            for (const line of invoices) {
                await client.query(
                    `
          INSERT INTO payment_receipt_invoices (
            payment_receipt_id, invoice_id, amount_applied, created_at
          ) VALUES (
            $1, $2, $3, NOW()
          )
          `,
                    [
                        receipt.id,
                        line.invoiceId,
                        Number(line.amountApplied),
                    ]
                );
            }
        }

        await client.query('COMMIT');

        res.status(201).json({
            success: true,
            message: 'Recibo de pago creado exitosamente',
            paymentReceipt: {
                id: receipt.id,
                number: receipt.receipt_number,
                clientName: receipt.client_name,
                amount: receipt.amount,
                amountReceived: receipt.amount_received,
                changeAmount: receipt.change_amount,
                status: receipt.status,
                dateIssue: receipt.date_issue,
                paymentDate: receipt.payment_date,
            },
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error al crear recibo de pago:', error);
        res.status(500).json({
            success: false,
            error: 'Error al crear recibo de pago',
            details: error.message,
        });
    } finally {
        client.release();
    }
};

// =============================================
// ACTUALIZAR RECIBO DE PAGO
// =============================================
const updatePaymentReceipt = async (req, res) => {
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
            'SELECT * FROM payment_receipts WHERE id = $1',
            [id]
        );

        if (existingResult.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({
                success: false,
                error: 'Recibo de pago no encontrado',
            });
        }

        const existing = existingResult.rows[0];

        if (existing.status === 'ANULADO') {
            await client.query('ROLLBACK');
            return res.status(400).json({
                success: false,
                error: 'No se puede editar un recibo de pago anulado',
            });
        }

        const {
            clientName,
            clientEmail,
            clientDocType,
            clientNit,
            dateIssue,
            paymentDate,
            paymentMethod,
            paymentMeanCode,
            bankName,
            bankAccount,
            transactionReference,
            notes,
            concept,
            status,
            cashSessionId,
            amount,
            amountReceived,
            invoices,
        } = req.body;

        // Actualizar encabezado básico (sin tocar totales todavía)
        await client.query(
            `
      UPDATE payment_receipts SET
        client_name = COALESCE($1, client_name),
        client_email = COALESCE($2, client_email),
        client_doc_type = COALESCE($3, client_doc_type),
        client_nit = COALESCE($4, client_nit),
        date_issue = COALESCE($5, date_issue),
        payment_date = COALESCE($6, payment_date),
        payment_method = COALESCE($7, payment_method),
        payment_mean_code = COALESCE($8, payment_mean_code),
        bank_name = COALESCE($9, bank_name),
        bank_account = COALESCE($10, bank_account),
        transaction_reference = COALESCE($11, transaction_reference),
        notes = COALESCE($12, notes),
        concept = COALESCE($13, concept),
        status = COALESCE($14, status),
        cash_session_id = COALESCE($15, cash_session_id),
        updated_at = NOW()
      WHERE id = $16
      `,
            [
                clientName,
                clientEmail,
                clientDocType,
                clientNit,
                dateIssue,
                paymentDate,
                paymentMethod,
                paymentMeanCode,
                bankName,
                bankAccount,
                transactionReference,
                notes,
                concept,
                status,
                cashSessionId,
                id,
            ]
        );

        // Si vienen invoices o montos, recalculamos totales
        let finalAmount = existing.amount;
        let finalReceived = existing.amount_received;
        let finalChange = existing.change_amount;

        if (
            (Array.isArray(invoices) && invoices.length > 0) ||
            amount != null ||
            amountReceived != null
        ) {
            // Limpiar relaciones anteriores si se envían nuevas facturas
            if (Array.isArray(invoices) && invoices.length > 0) {
                for (let i = 0; i < invoices.length; i++) {
                    const line = invoices[i];

                    if (!line.invoiceId) {
                        await client.query('ROLLBACK');
                        return res.status(400).json({
                            success: false,
                            error: `La línea #${i + 1} debe tener invoiceId`,
                        });
                    }

                    const applied = Number(line.amountApplied);

                    if (!applied || applied <= 0) {
                        await client.query('ROLLBACK');
                        return res.status(400).json({
                            success: false,
                            error: `La línea #${i + 1} debe tener un monto aplicado válido`,
                        });
                    }
                }

                await client.query(
                    'DELETE FROM payment_receipt_invoices WHERE payment_receipt_id = $1',
                    [id]
                );

                let totalFromInvoices = 0;

                for (const line of invoices) {
                    const applied = Number(line.amountApplied);
                    totalFromInvoices += applied;

                    await client.query(
                        `
            INSERT INTO payment_receipt_invoices (
              payment_receipt_id, invoice_id, amount_applied, created_at
            ) VALUES ($1, $2, $3, NOW())
            `,
                        [id, line.invoiceId, applied]
                    );
                }

                finalAmount = totalFromInvoices;
            } else if (amount != null) {
                finalAmount = Number(amount);
            }

            if (amountReceived != null) {
                finalReceived = Number(amountReceived);
            }

            if (!finalAmount || finalAmount <= 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: 'El monto total del recibo debe ser mayor a 0',
                });
            }

            if (!finalReceived || finalReceived <= 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error: 'El monto recibido debe ser mayor a 0',
                });
            }

            finalChange = finalReceived - finalAmount;

            if (finalChange < 0) {
                await client.query('ROLLBACK');
                return res.status(400).json({
                    success: false,
                    error:
                        'El monto recibido no puede ser menor que el monto del recibo (no puede quedar cambio negativo)',
                });
            }

            await client.query(
                `
        UPDATE payment_receipts SET
          amount = $1,
          amount_received = $2,
          change_amount = $3,
          updated_at = NOW()
        WHERE id = $4
        `,
                [finalAmount, finalReceived, finalChange, id]
            );
        }

        await client.query('COMMIT');

        const updated = await db.query(
            'SELECT * FROM payment_receipts WHERE id = $1',
            [id]
        );
        const invoicesResult = await db.query(
            `
      SELECT 
        pri.*,
        i.invoice_number,
        i.total AS invoice_total
      FROM payment_receipt_invoices pri
      LEFT JOIN invoices i ON i.id = pri.invoice_id
      WHERE pri.payment_receipt_id = $1
      ORDER BY pri.id
      `,
            [id]
        );

        res.json({
            success: true,
            message: 'Recibo de pago actualizado exitosamente',
            paymentReceipt: {
                ...updated.rows[0],
                invoices: invoicesResult.rows,
            },
        });
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('❌ Error al actualizar recibo de pago:', error);
        res.status(500).json({
            success: false,
            error: 'Error al actualizar recibo de pago',
            details: error.message,
        });
    } finally {
        client.release();
    }
};

// =============================================
// CAMBIAR ESTADO DE RECIBO DE PAGO
// =============================================
const updatePaymentReceiptStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido',
            });
        }

        const validStatuses = ['BORRADOR', 'REGISTRADO', 'ANULADO'];

        if (!status || !validStatuses.includes(status)) {
            return res.status(400).json({
                success: false,
                error: 'Estado inválido',
                validStatuses,
            });
        }

        const existingResult = await db.query(
            'SELECT status FROM payment_receipts WHERE id = $1',
            [id]
        );

        if (existingResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Recibo de pago no encontrado',
            });
        }

        const existing = existingResult.rows[0];

        if (existing.status === 'ANULADO' && status !== 'ANULADO') {
            return res.status(400).json({
                success: false,
                error: 'No se puede cambiar el estado de un recibo anulado',
            });
        }

        const result = await db.query(
            `
      UPDATE payment_receipts
      SET status = $1, updated_at = NOW()
      WHERE id = $2
      RETURNING *
      `,
            [status, id]
        );

        res.json({
            success: true,
            message: `Recibo de pago marcado como ${status}`,
            paymentReceipt: result.rows[0],
        });
    } catch (error) {
        console.error('❌ Error al actualizar estado de recibo de pago:', error);
        res.status(500).json({
            success: false,
            error: 'Error al actualizar estado de recibo de pago',
            details: error.message,
        });
    }
};

// =============================================
// ELIMINAR RECIBO DE PAGO
// =============================================
const deletePaymentReceipt = async (req, res) => {
    try {
        const { id } = req.params;

        if (isNaN(id)) {
            return res.status(400).json({
                success: false,
                error: 'ID inválido',
            });
        }

        const existingResult = await db.query(
            'SELECT status FROM payment_receipts WHERE id = $1',
            [id]
        );

        if (existingResult.rows.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Recibo de pago no encontrado',
            });
        }

        const existing = existingResult.rows[0];

        if (existing.status !== 'BORRADOR') {
            return res.status(400).json({
                success: false,
                error: 'Solo se pueden eliminar recibos en estado BORRADOR',
            });
        }

        // payment_receipt_invoices debe tener FK ON DELETE CASCADE idealmente
        await db.query('DELETE FROM payment_receipts WHERE id = $1', [id]);

        res.json({
            success: true,
            message: 'Recibo de pago eliminado correctamente',
        });
    } catch (error) {
        console.error('❌ Error al eliminar recibo de pago:', error);
        res.status(500).json({
            success: false,
            error: 'Error al eliminar recibo de pago',
            details: error.message,
        });
    }
};

// =============================================
// EXPORTAR CONTROLADOR
// =============================================
module.exports = {
    getPaymentReceipts,
    getPaymentReceiptById,
    createPaymentReceipt,
    updatePaymentReceipt,
    updatePaymentReceiptStatus,
    deletePaymentReceipt,
};
