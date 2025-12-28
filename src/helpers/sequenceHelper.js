// src/helpers/sequenceHelper.js

/**
 * Obtiene el siguiente número de factura y actualiza la secuencia.
 * IMPORTANTE: Debe usarse dentro de una transacción SQL.
 * * @param {Object} client - El cliente de base de datos de la transacción actual
 * @param {string} tenantId - El ID de la empresa
 * @param {string} code - El tipo de documento (ej: 'FACTURA')
 */
const getNextSequence = async (client, tenantId, code = 'FACTURA') => {
    try {
        // 1. SELECT FOR UPDATE: Bloquea la fila para que nadie más tome este número
        const query = `
            SELECT id, prefix, current_number, start_number, end_number
            FROM document_sequences
            WHERE tenant_id = $1 AND code = $2
            FOR UPDATE
        `;

        const res = await client.query(query, [tenantId, code]);

        if (res.rows.length === 0) {
            throw new Error(`No existe configuración de numeración (${code}) para esta empresa.`);
        }

        const sequence = res.rows[0];
        const nextNumber = sequence.current_number + 1;

        // 2. Validación simple de rangos (Opcional por ahora)
        if (sequence.end_number && nextNumber > sequence.end_number) {
            throw new Error(`Se ha agotado la numeración autorizada.`);
        }

        // 3. Actualizamos el contador en la BD
        const updateQuery = `
            UPDATE document_sequences 
            SET current_number = $1, updated_at = NOW()
            WHERE id = $2
        `;

        await client.query(updateQuery, [nextNumber, sequence.id]);

        // 4. Retornamos el formato listo para guardar
        const fullNumber = sequence.prefix
            ? `${sequence.prefix}-${nextNumber}`
            : `${nextNumber}`;

        return {
            prefix: sequence.prefix,
            number: nextNumber,
            fullNumber: fullNumber // Ej: "POS-1"
        };

    } catch (error) {
        throw error;
    }
};

module.exports = { getNextSequence };