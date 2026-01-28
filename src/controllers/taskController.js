const db = require('../config/db');

// Create a new task
exports.createTask = async (req, res) => {
    const { assigned_to, title, description, priority, due_date } = req.body;
    const { tenant_id, id: created_by } = req.user;

    try {
        const query = `
      INSERT INTO tasks (tenant_id, assigned_to, title, description, priority, due_date, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      RETURNING *;
    `;
        const values = [tenant_id, assigned_to, title, description, priority, due_date, created_by];
        const { rows } = await db.query(query, values);

        res.status(201).json(rows[0]);
    } catch (error) {
        console.error('Error creating task:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// Get tasks for a specific user
exports.getTasksByUser = async (req, res) => {
    const { userId } = req.params;
    const { tenant_id } = req.user;

    try {
        const query = `
      SELECT * FROM tasks
      WHERE tenant_id = $1 AND assigned_to = $2
      ORDER BY created_at DESC;
    `;
        const { rows } = await db.query(query, [tenant_id, userId]);
        res.status(200).json(rows);
    } catch (error) {
        console.error('Error fetching tasks:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// Get ALL tasks for the tenant (for Super Admin dashboard)
exports.getTasks = async (req, res) => {
    const { tenant_id } = req.user;
    const { assigned_to } = req.query; // Optional filter

    try {
        let query = `SELECT * FROM tasks WHERE tenant_id = $1`;
        const params = [tenant_id];

        if (assigned_to) {
            query += ` AND assigned_to = $2`;
            params.push(assigned_to);
        }

        query += ` ORDER BY created_at DESC;`;

        const { rows } = await db.query(query, params);
        res.status(200).json(rows);
    } catch (error) {
        console.error('Error fetching all tasks:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// Update task details (including status for Kanban drag-and-drop)
exports.updateTask = async (req, res) => {
    const { id } = req.params;
    const { title, description, status, priority, due_date } = req.body;
    const { tenant_id } = req.user;

    try {
        const query = `
      UPDATE tasks
      SET title = COALESCE($1, title),
          description = COALESCE($2, description),
          status = COALESCE($3, status),
          priority = COALESCE($4, priority),
          due_date = COALESCE($5, due_date),
          updated_at = NOW()
      WHERE id = $6 AND tenant_id = $7
      RETURNING *;
    `;
        const values = [title, description, status, priority, due_date, id, tenant_id];
        const { rows } = await db.query(query, values);

        if (rows.length === 0) {
            return res.status(404).json({ error: 'Task not found' });
        }

        res.status(200).json(rows[0]);
    } catch (error) {
        console.error('Error updating task:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// Delete a task
exports.deleteTask = async (req, res) => {
    const { id } = req.params;
    const { tenant_id } = req.user;

    try {
        const query = `DELETE FROM tasks WHERE id = $1 AND tenant_id = $2 RETURNING *;`;
        const { rows } = await db.query(query, [id, tenant_id]);

        if (rows.length === 0) {
            return res.status(404).json({ error: 'Task not found' });
        }

        res.status(200).json({ message: 'Task deleted successfully' });
    } catch (error) {
        console.error('Error deleting task:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
};

// Get users for task assignment
// Super Admin puede ver todos los usuarios de todos los tenants
// Usuarios normales solo ven usuarios de su mismo tenant
exports.getUsersForAssignment = async (req, res) => {
    const { tenant_id, role_id } = req.user || {};

    // Logs de debugging para VPS
    console.log('[getUsersForAssignment] req.user:', JSON.stringify(req.user));
    console.log('[getUsersForAssignment] role_id:', role_id, 'type:', typeof role_id);
    console.log('[getUsersForAssignment] tenant_id:', tenant_id);

    try {
        let query;
        let params = [];

        // Convertir role_id a número para comparación robusta
        const userRoleId = parseInt(role_id, 10);
        const isSuperAdmin = userRoleId === 99;

        console.log('[getUsersForAssignment] isSuperAdmin:', isSuperAdmin, 'userRoleId:', userRoleId);

        if (isSuperAdmin) {
            // Super Admin: ver todos los usuarios (activos o sin status)
            // Incluir solo roles 3 (Empleado) y 5 (Coordinador) como se espera en el frontend
            query = `SELECT u.id, u.first_name, u.last_name, u.email, u.role_id, u.status,
                            t.name as tenant_name, t.id as tenant_id
                     FROM users u
                     LEFT JOIN tenants t ON u.tenant_id = t.id
                     WHERE (u.status IS NULL OR u.status = 'active')
                       AND (u.role_id = 3 OR u.role_id = 5)
                     ORDER BY t.name NULLS LAST, u.first_name, u.last_name;`;
        } else {
            // Usuarios normales: solo usuarios de su tenant
            query = `SELECT u.id, u.first_name, u.last_name, u.email, u.role_id, u.status,
                            t.name as tenant_name, t.id as tenant_id
                     FROM users u
                     LEFT JOIN tenants t ON u.tenant_id = t.id
                     WHERE u.tenant_id = $1 
                       AND (u.status IS NULL OR u.status = 'active')
                       AND (u.role_id = 3 OR u.role_id = 5)
                     ORDER BY u.first_name, u.last_name;`;
            params = [tenant_id];
        }

        console.log('[getUsersForAssignment] Query:', query);
        console.log('[getUsersForAssignment] Params:', params);

        const { rows } = await db.query(query, params);
        
        console.log('[getUsersForAssignment] Total usuarios encontrados:', rows.length);
        if (rows.length > 0) {
            console.log('[getUsersForAssignment] Primeros 3 usuarios:', rows.slice(0, 3).map(u => ({
                id: u.id,
                name: `${u.first_name} ${u.last_name}`,
                role_id: u.role_id,
                status: u.status,
                tenant_name: u.tenant_name
            })));
        }

        res.status(200).json(rows);
    } catch (error) {
        console.error('[getUsersForAssignment] Error fetching users:', error);
        console.error('[getUsersForAssignment] Error stack:', error.stack);
        res.status(500).json({ 
            error: 'Internal server error',
            message: error.message 
        });
    }
};
