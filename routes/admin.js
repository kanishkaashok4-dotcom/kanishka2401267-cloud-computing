const express = require("express");
const bcrypt = require("bcryptjs");
const pool = require("../db/pool");
const { authenticate, requireRole } = require("../middleware/auth");
const {
    getTodayDateStr,
    isValidDateStr,
    isFutureDate,
    isValidEmail,
    getDateRange
} = require("../utils/validators");

const router = express.Router();

router.use(authenticate, requireRole("admin"));

async function syncFacultyAssignedSections(client, facultyId) {
    if (!facultyId) return;
    const { rows } = await client.query(
        `SELECT class_name, section, subject
         FROM classes
         WHERE faculty_id = $1
         ORDER BY class_name ASC, section ASC, subject ASC`,
        [facultyId]
    );
    await client.query(
        `UPDATE users SET assigned_sections = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND role = 'faculty'`,
        [JSON.stringify(rows), facultyId]
    );
}

// GET /api/admin/dashboard
router.get("/dashboard", async (_req, res) => {
    const today = getTodayDateStr();
    const weekRange = getDateRange("weekly", today);

    try {
        const [countsRes, classesRes, overallRes, todayRes, weeklyAbsRes, activityRes] = await Promise.all([
            pool.query(
                `SELECT
                    COUNT(*) FILTER (WHERE role = 'student')::int AS "totalStudents",
                    COUNT(*) FILTER (WHERE role = 'faculty')::int AS "totalFaculty",
                    COUNT(*) FILTER (WHERE role = 'admin')::int AS "totalAdmins"
                 FROM users`
            ),
            pool.query(`SELECT COUNT(*)::int AS "totalClasses" FROM classes`),
            pool.query(
                `SELECT
                    COUNT(*)::int AS total,
                    COALESCE(SUM(CASE WHEN status = 'Present' THEN 1 ELSE 0 END), 0)::int AS present,
                    COALESCE(SUM(CASE WHEN status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS absent
                 FROM attendance`
            ),
            pool.query(
                `SELECT
                    COUNT(*)::int AS total,
                    COALESCE(SUM(CASE WHEN status = 'Present' THEN 1 ELSE 0 END), 0)::int AS present,
                    COALESCE(SUM(CASE WHEN status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS absent
                 FROM attendance
                 WHERE attendance_date = $1`,
                [today]
            ),
            pool.query(
                `SELECT a.id, a.attendance_date, COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                        u.id AS student_id, u.name AS student_name, u.register_number, u.class_name, u.section
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 WHERE a.status = 'Absent'
                   AND a.attendance_date BETWEEN $1 AND $2
                 ORDER BY a.attendance_date DESC, u.class_name ASC, u.section ASC, u.name ASC
                 LIMIT 50`,
                [weekRange.startDate, weekRange.endDate]
            ),
            pool.query(
                `SELECT a.id, a.attendance_date, a.status,
                        COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                        a.updated_at, u.name AS student_name, u.register_number,
                        u.class_name, u.section, f.name AS faculty_name
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 LEFT JOIN users f ON f.id = a.faculty_id
                 ORDER BY a.updated_at DESC, a.id DESC
                 LIMIT 15`
            )
        ]);

        const counts = countsRes.rows[0] || { totalStudents: 0, totalFaculty: 0, totalAdmins: 0 };
        const ov = overallRes.rows[0] || { total: 0, present: 0, absent: 0 };
        const td = todayRes.rows[0] || { total: 0, present: 0, absent: 0 };

        return res.json({
            totalStudents: counts.totalStudents,
            totalFaculty: counts.totalFaculty,
            totalAdmins: counts.totalAdmins,
            totalClasses: classesRes.rows[0]?.totalClasses || 0,
            overallPercentage: ov.total === 0 ? 0 : Math.round((ov.present / ov.total) * 100),
            overallStats: ov,
            todayStats: {
                ...td,
                percentage: td.total === 0 ? 0 : Math.round((td.present / td.total) * 100)
            },
            weekRange,
            weeklyAbsentees: weeklyAbsRes.rows.map((r) => ({
                ...r,
                attendance_date: String(r.attendance_date).slice(0, 10)
            })),
            recentActivity: activityRes.rows.map((r) => ({
                ...r,
                attendance_date: String(r.attendance_date).slice(0, 10)
            }))
        });
    } catch (err) {
        console.error("Admin dashboard error:", err);
        return res.status(500).json({ error: "Failed to load admin dashboard." });
    }
});

// GET /api/admin/users?role=...&search=...&className=...&section=...&page=1&limit=15
router.get("/users", async (req, res) => {
    const role = typeof req.query.role === "string" ? req.query.role.trim().toLowerCase() : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const className = typeof req.query.className === "string" ? req.query.className.trim() : "";
    const section = typeof req.query.section === "string" ? req.query.section.trim() : "";
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 15));
    const offset = (page - 1) * limit;

    const conditions = [];
    const params = [];
    let idx = 1;

    if (["student", "faculty", "admin"].includes(role)) {
        conditions.push(`u.role = $${idx++}`);
        params.push(role);
    }
    if (className) {
        conditions.push(`UPPER(COALESCE(u.class_name, '')) = UPPER($${idx++})`);
        params.push(className);
    }
    if (section) {
        conditions.push(`UPPER(COALESCE(u.section, '')) = UPPER($${idx++})`);
        params.push(section);
    }
    if (search) {
        conditions.push(`(u.name ILIKE $${idx} OR u.email ILIKE $${idx} OR COALESCE(u.register_number, '') ILIKE $${idx})`);
        params.push(`%${search}%`);
        idx++;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    try {
        const [countRes, rowsRes] = await Promise.all([
            pool.query(`SELECT COUNT(*)::int AS count FROM users u ${whereClause}`, params),
            pool.query(
                `SELECT u.id, u.name, u.email, u.role, u.register_number, u.department,
                        u.class_name, u.section, u.assigned_sections, u.created_at
                 FROM users u
                 ${whereClause}
                 ORDER BY u.role ASC, u.class_name ASC NULLS LAST, u.section ASC NULLS LAST, u.name ASC
                 LIMIT $${idx} OFFSET $${idx + 1}`,
                [...params, limit, offset]
            )
        ]);

        const totalRecords = countRes.rows[0]?.count || 0;
        return res.json({
            users: rowsRes.rows,
            pagination: {
                page,
                limit,
                totalRecords,
                totalPages: Math.max(1, Math.ceil(totalRecords / limit))
            }
        });
    } catch (err) {
        console.error("Admin users error:", err);
        return res.status(500).json({ error: "Failed to load users." });
    }
});

// POST /api/admin/users (create student, faculty, or admin)
router.post("/users", async (req, res) => {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";
    const role = typeof req.body.role === "string" ? req.body.role.trim().toLowerCase() : "";
    const registerNumber =
        typeof req.body.registerNumber === "string" && req.body.registerNumber.trim()
            ? req.body.registerNumber.trim().toUpperCase()
            : null;
    const department =
        typeof req.body.department === "string" && req.body.department.trim()
            ? req.body.department.trim()
            : null;
    const className =
        typeof req.body.className === "string" && req.body.className.trim()
            ? req.body.className.trim().toUpperCase()
            : null;
    const section =
        typeof req.body.section === "string" && req.body.section.trim()
            ? req.body.section.trim().toUpperCase()
            : null;
    const subject =
        typeof req.body.subject === "string" && req.body.subject.trim()
            ? req.body.subject.trim()
            : "General";

    if (!name || name.length < 2) {
        return res.status(400).json({ error: "Please enter a valid full name." });
    }
    if (!isValidEmail(email)) {
        return res.status(400).json({ error: "Please enter a valid email address." });
    }
    if (password.length < 6) {
        return res.status(400).json({ error: "Password must be at least 6 characters." });
    }
    if (!["student", "faculty", "admin"].includes(role)) {
        return res.status(400).json({ error: "Invalid role." });
    }
    if (role === "student" && (!className || !section)) {
        return res.status(400).json({ error: "Students require class and section." });
    }

    const assignedSections =
        role === "faculty" && className && section
            ? JSON.stringify([{ class_name: className, section, subject }])
            : null;

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const passwordHash = await bcrypt.hash(password, 10);

        const { rows } = await client.query(
            `INSERT INTO users (name, email, password_hash, role, register_number, department, class_name, section, assigned_sections)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING id, name, email, role, register_number, department, class_name, section`,
            [
                name,
                email,
                passwordHash,
                role,
                role === "student" ? registerNumber : null,
                department,
                role === "admin" ? null : className,
                role === "admin" ? null : section,
                assignedSections
            ]
        );

        const created = rows[0];
        if (role === "faculty" && className && section) {
            await client.query(
                `INSERT INTO classes (class_name, section, subject, faculty_id)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (class_name, section, subject)
                 DO UPDATE SET faculty_id = EXCLUDED.faculty_id`,
                [className, section, subject, created.id]
            );
        }

        await client.query("COMMIT");
        return res.status(201).json({
            message: `${role.charAt(0).toUpperCase() + role.slice(1)} account created successfully!`,
            user: created
        });
    } catch (err) {
        await client.query("ROLLBACK");
        if (err.code === "23505") {
            return res.status(409).json({ error: "Email or register number is already in use." });
        }
        console.error("Admin create user error:", err);
        return res.status(500).json({ error: "Failed to create user account." });
    } finally {
        client.release();
    }
});

// PUT /api/admin/users/:id
router.put("/users/:id", async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: "Invalid user ID." });
    }

    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const registerNumber =
        typeof req.body.registerNumber === "string" && req.body.registerNumber.trim()
            ? req.body.registerNumber.trim().toUpperCase()
            : null;
    const department =
        typeof req.body.department === "string" && req.body.department.trim()
            ? req.body.department.trim()
            : null;
    const className =
        typeof req.body.className === "string" && req.body.className.trim()
            ? req.body.className.trim().toUpperCase()
            : null;
    const section =
        typeof req.body.section === "string" && req.body.section.trim()
            ? req.body.section.trim().toUpperCase()
            : null;
    const newPassword = typeof req.body.password === "string" ? req.body.password : "";

    if (!name || name.length < 2) {
        return res.status(400).json({ error: "Name must be at least 2 characters." });
    }
    if (!isValidEmail(email)) {
        return res.status(400).json({ error: "Invalid email address." });
    }
    if (newPassword && newPassword.length < 6) {
        return res.status(400).json({ error: "New password must be at least 6 characters." });
    }

    try {
        const { rows: existing } = await pool.query(
            `SELECT id, role FROM users WHERE id = $1 LIMIT 1`,
            [userId]
        );
        if (existing.length === 0) {
            return res.status(404).json({ error: "User not found." });
        }

        const role = existing[0].role;
        if (newPassword) {
            const hash = await bcrypt.hash(newPassword, 10);
            await pool.query(
                `UPDATE users
                 SET name = $1, email = $2, register_number = $3, department = $4,
                     class_name = $5, section = $6, password_hash = $7, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $8`,
                [
                    name,
                    email,
                    role === "student" ? registerNumber : null,
                    department,
                    role === "admin" ? null : className,
                    role === "admin" ? null : section,
                    hash,
                    userId
                ]
            );
        } else {
            await pool.query(
                `UPDATE users
                 SET name = $1, email = $2, register_number = $3, department = $4,
                     class_name = $5, section = $6, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $7`,
                [
                    name,
                    email,
                    role === "student" ? registerNumber : null,
                    department,
                    role === "admin" ? null : className,
                    role === "admin" ? null : section,
                    userId
                ]
            );
        }

        return res.json({ message: "User account updated successfully!" });
    } catch (err) {
        if (err.code === "23505") {
            return res.status(409).json({ error: "Email or register number is already in use." });
        }
        console.error("Admin update user error:", err);
        return res.status(500).json({ error: "Failed to update user account." });
    }
});

// DELETE /api/admin/users/:id
router.delete("/users/:id", async (req, res) => {
    const userId = Number(req.params.id);
    if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: "Invalid user ID." });
    }
    if (userId === req.user.id) {
        return res.status(400).json({ error: "You cannot delete your own active admin account." });
    }

    try {
        const { rowCount } = await pool.query(`DELETE FROM users WHERE id = $1`, [userId]);
        if (rowCount === 0) {
            return res.status(404).json({ error: "User not found." });
        }
        return res.json({ message: "User account deleted successfully." });
    } catch (err) {
        console.error("Admin delete user error:", err);
        return res.status(500).json({ error: "Failed to delete user account." });
    }
});

// GET /api/admin/classes
router.get("/classes", async (_req, res) => {
    try {
        const { rows } = await pool.query(
            `SELECT c.id, c.class_name, c.section, c.subject, c.faculty_id, c.created_at,
                    f.name AS faculty_name, f.email AS faculty_email,
                    (SELECT COUNT(*)::int FROM users s
                     WHERE s.role = 'student'
                       AND UPPER(s.class_name) = UPPER(c.class_name)
                       AND UPPER(s.section) = UPPER(c.section)) AS student_count
             FROM classes c
             LEFT JOIN users f ON f.id = c.faculty_id
             ORDER BY c.class_name ASC, c.section ASC, c.subject ASC`
        );
        return res.json({ classes: rows });
    } catch (err) {
        console.error("Admin classes error:", err);
        return res.status(500).json({ error: "Failed to load classes and sections." });
    }
});

// POST /api/admin/classes
router.post("/classes", async (req, res) => {
    const className = typeof req.body.className === "string" ? req.body.className.trim().toUpperCase() : "";
    const section = typeof req.body.section === "string" ? req.body.section.trim().toUpperCase() : "";
    const subject = typeof req.body.subject === "string" && req.body.subject.trim()
        ? req.body.subject.trim()
        : "General";
    const facultyId = req.body.facultyId ? Number(req.body.facultyId) : null;

    if (!className || !section) {
        return res.status(400).json({ error: "Class name and section are required." });
    }

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const { rows } = await client.query(
            `INSERT INTO classes (class_name, section, subject, faculty_id)
             VALUES ($1, $2, $3, $4)
             RETURNING *`,
            [className, section, subject, facultyId || null]
        );
        if (facultyId) {
            await syncFacultyAssignedSections(client, facultyId);
        }
        await client.query("COMMIT");
        return res.status(201).json({
            message: `Class ${className}-${section} (${subject}) created successfully!`,
            classItem: rows[0]
        });
    } catch (err) {
        await client.query("ROLLBACK");
        if (err.code === "23505") {
            return res.status(409).json({ error: "This class, section, and subject combination already exists." });
        }
        console.error("Admin create class error:", err);
        return res.status(500).json({ error: "Failed to create class." });
    } finally {
        client.release();
    }
});

// PUT /api/admin/classes/:id
router.put("/classes/:id", async (req, res) => {
    const classId = Number(req.params.id);
    if (!Number.isInteger(classId) || classId <= 0) {
        return res.status(400).json({ error: "Invalid class ID." });
    }

    const className = typeof req.body.className === "string" ? req.body.className.trim().toUpperCase() : "";
    const section = typeof req.body.section === "string" ? req.body.section.trim().toUpperCase() : "";
    const subject = typeof req.body.subject === "string" && req.body.subject.trim()
        ? req.body.subject.trim()
        : "General";
    const facultyId = req.body.facultyId ? Number(req.body.facultyId) : null;

    if (!className || !section) {
        return res.status(400).json({ error: "Class name and section are required." });
    }

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const { rows: prev } = await client.query(`SELECT faculty_id FROM classes WHERE id = $1`, [classId]);
        if (prev.length === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({ error: "Class not found." });
        }
        const prevFacultyId = prev[0].faculty_id;

        await client.query(
            `UPDATE classes
             SET class_name = $1, section = $2, subject = $3, faculty_id = $4
             WHERE id = $5`,
            [className, section, subject, facultyId || null, classId]
        );

        if (prevFacultyId && prevFacultyId !== facultyId) {
            await syncFacultyAssignedSections(client, prevFacultyId);
        }
        if (facultyId) {
            await syncFacultyAssignedSections(client, facultyId);
        }

        await client.query("COMMIT");
        return res.json({ message: "Class updated and faculty assignment synced!" });
    } catch (err) {
        await client.query("ROLLBACK");
        if (err.code === "23505") {
            return res.status(409).json({ error: "Duplicate class, section, and subject combination." });
        }
        console.error("Admin update class error:", err);
        return res.status(500).json({ error: "Failed to update class." });
    } finally {
        client.release();
    }
});

// DELETE /api/admin/classes/:id
router.delete("/classes/:id", async (req, res) => {
    const classId = Number(req.params.id);
    if (!Number.isInteger(classId) || classId <= 0) {
        return res.status(400).json({ error: "Invalid class ID." });
    }

    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const { rows } = await client.query(
            `DELETE FROM classes WHERE id = $1 RETURNING faculty_id`,
            [classId]
        );
        if (rows.length === 0) {
            await client.query("ROLLBACK");
            return res.status(404).json({ error: "Class not found." });
        }
        if (rows[0].faculty_id) {
            await syncFacultyAssignedSections(client, rows[0].faculty_id);
        }
        await client.query("COMMIT");
        return res.json({ message: "Class deleted successfully." });
    } catch (err) {
        await client.query("ROLLBACK");
        console.error("Admin delete class error:", err);
        return res.status(500).json({ error: "Failed to delete class." });
    } finally {
        client.release();
    }
});

// GET /api/admin/attendance/records
router.get("/attendance/records", async (req, res) => {
    const date = typeof req.query.date === "string" ? req.query.date.trim() : "";
    const className = typeof req.query.className === "string" ? req.query.className.trim() : "";
    const section = typeof req.query.section === "string" ? req.query.section.trim() : "";
    const subject = typeof req.query.subject === "string" ? req.query.subject.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const offset = (page - 1) * limit;

    const conditions = ["u.role = 'student'"];
    const params = [];
    let idx = 1;

    if (date && isValidDateStr(date)) {
        conditions.push(`a.attendance_date = $${idx++}`);
        params.push(date);
    }
    if (className) {
        conditions.push(`UPPER(u.class_name) = UPPER($${idx++})`);
        params.push(className);
    }
    if (section) {
        conditions.push(`UPPER(u.section) = UPPER($${idx++})`);
        params.push(section);
    }
    if (subject) {
        conditions.push(`LOWER(COALESCE(NULLIF(a.subject, ''), 'General')) = LOWER($${idx++})`);
        params.push(subject);
    }
    if (status === "Present" || status === "Absent") {
        conditions.push(`a.status = $${idx++}`);
        params.push(status);
    }
    if (search) {
        conditions.push(`(u.name ILIKE $${idx} OR COALESCE(u.register_number, '') ILIKE $${idx})`);
        params.push(`%${search}%`);
        idx++;
    }

    const whereClause = conditions.join(" AND ");

    try {
        const [countRes, rowsRes] = await Promise.all([
            pool.query(
                `SELECT COUNT(*)::int AS count
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 WHERE ${whereClause}`,
                params
            ),
            pool.query(
                `SELECT a.id, a.student_id, a.attendance_date, a.status,
                        COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                        u.name AS student_name, u.register_number, u.class_name, u.section,
                        f.name AS faculty_name
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 LEFT JOIN users f ON f.id = a.faculty_id
                 WHERE ${whereClause}
                 ORDER BY a.attendance_date DESC, u.class_name ASC, u.section ASC, u.name ASC
                 LIMIT $${idx} OFFSET $${idx + 1}`,
                [...params, limit, offset]
            )
        ]);

        const totalRecords = countRes.rows[0]?.count || 0;
        return res.json({
            records: rowsRes.rows.map((r) => ({
                ...r,
                attendance_date: String(r.attendance_date).slice(0, 10)
            })),
            pagination: {
                page,
                limit,
                totalRecords,
                totalPages: Math.max(1, Math.ceil(totalRecords / limit))
            }
        });
    } catch (err) {
        console.error("Admin attendance records error:", err);
        return res.status(500).json({ error: "Failed to load attendance records." });
    }
});

// POST /api/admin/attendance
router.post("/attendance", async (req, res) => {
    const studentId = Number(req.body.studentId);
    const date = typeof req.body.date === "string" ? req.body.date.trim() : "";
    const subject = typeof req.body.subject === "string" && req.body.subject.trim()
        ? req.body.subject.trim()
        : "General";
    const status = req.body.status;

    if (!Number.isInteger(studentId) || studentId <= 0) {
        return res.status(400).json({ error: "Please select a valid student." });
    }
    if (!isValidDateStr(date) || isFutureDate(date)) {
        return res.status(400).json({ error: "Please provide a valid non-future date." });
    }
    if (status !== "Present" && status !== "Absent") {
        return res.status(400).json({ error: "Invalid attendance status." });
    }

    try {
        const { rows: students } = await pool.query(
            "SELECT id, class_name, section FROM users WHERE id = $1 AND role = 'student' LIMIT 1",
            [studentId]
        );
        if (students.length === 0) {
            return res.status(404).json({ error: "Student not found." });
        }

        const student = students[0];
        await pool.query(
            `INSERT INTO attendance (student_id, faculty_id, class_name, section, subject, attendance_date, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (student_id, attendance_date, subject)
             DO UPDATE SET
                status = EXCLUDED.status,
                faculty_id = EXCLUDED.faculty_id,
                updated_at = CURRENT_TIMESTAMP`,
            [student.id, req.user.id, student.class_name || "N/A", student.section || "N/A", subject, date, status]
        );

        return res.json({ message: "Attendance saved successfully!" });
    } catch (err) {
        console.error("Admin save attendance error:", err);
        return res.status(500).json({ error: "Failed to save attendance." });
    }
});

// PUT /api/admin/attendance/:id
router.put("/attendance/:id", async (req, res) => {
    const id = Number(req.params.id);
    const status = req.body.status;
    if (!Number.isInteger(id) || id <= 0 || (status !== "Present" && status !== "Absent")) {
        return res.status(400).json({ error: "Valid attendance ID and status are required." });
    }

    try {
        const { rowCount } = await pool.query(
            `UPDATE attendance SET status = $1, faculty_id = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3`,
            [status, req.user.id, id]
        );
        if (rowCount === 0) {
            return res.status(404).json({ error: "Attendance record not found." });
        }
        return res.json({ message: `Attendance updated to ${status}.` });
    } catch (err) {
        console.error("Admin update attendance error:", err);
        return res.status(500).json({ error: "Failed to update attendance." });
    }
});

// GET /api/admin/reports?period=daily|weekly|monthly&date=...&className=...&section=...&subject=...&below75=true|false
router.get("/reports", async (req, res) => {
    const period = ["daily", "weekly", "monthly"].includes(req.query.period) ? req.query.period : "weekly";
    const refDate = isValidDateStr(req.query.date) ? req.query.date : getTodayDateStr();
    const className = typeof req.query.className === "string" ? req.query.className.trim() : "";
    const section = typeof req.query.section === "string" ? req.query.section.trim() : "";
    const subject = typeof req.query.subject === "string" ? req.query.subject.trim() : "";
    const below75Only = req.query.below75 === "true";
    const { startDate, endDate } = getDateRange(period, refDate);

    const conditions = ["u.role = 'student'", "a.attendance_date BETWEEN $1 AND $2"];
    const params = [startDate, endDate];
    let idx = 3;

    if (className) {
        conditions.push(`UPPER(u.class_name) = UPPER($${idx++})`);
        params.push(className);
    }
    if (section) {
        conditions.push(`UPPER(u.section) = UPPER($${idx++})`);
        params.push(section);
    }
    if (subject) {
        conditions.push(`LOWER(COALESCE(NULLIF(a.subject, ''), 'General')) = LOWER($${idx++})`);
        params.push(subject);
    }

    const whereClause = conditions.join(" AND ");

    try {
        const studentConditions = ["u.role = 'student'"];
        const studentParams = [startDate, endDate];
        let sIdx = 3;
        if (className) {
            studentConditions.push(`UPPER(u.class_name) = UPPER($${sIdx++})`);
            studentParams.push(className);
        }
        if (section) {
            studentConditions.push(`UPPER(u.section) = UPPER($${sIdx++})`);
            studentParams.push(section);
        }
        const subjectJoin = subject
            ? `AND LOWER(COALESCE(NULLIF(a.subject, ''), 'General')) = LOWER($${sIdx++})`
            : "";
        if (subject) studentParams.push(subject);

        const [summaryRes, dailyRes, absenteeRes, studentRes] = await Promise.all([
            pool.query(
                `SELECT
                    COUNT(a.id)::int AS "totalRecords",
                    COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0)::int AS "presentCount",
                    COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS "absentCount"
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 WHERE ${whereClause}`,
                params
            ),
            pool.query(
                `SELECT
                    a.attendance_date,
                    COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0)::int AS present,
                    COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS absent,
                    COUNT(a.id)::int AS total
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 WHERE ${whereClause}
                 GROUP BY a.attendance_date
                 ORDER BY a.attendance_date ASC`,
                params
            ),
            pool.query(
                `SELECT a.id, a.attendance_date, COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                        u.id AS student_id, u.name AS student_name, u.register_number, u.class_name, u.section
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 WHERE ${whereClause} AND a.status = 'Absent'
                 ORDER BY a.attendance_date DESC, u.class_name ASC, u.section ASC, u.name ASC`,
                params
            ),
            pool.query(
                `SELECT u.id AS student_id, u.name, u.register_number, u.class_name, u.section,
                        COUNT(a.id)::int AS "totalDays",
                        COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0)::int AS "presentDays",
                        COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS "absentDays"
                 FROM users u
                 LEFT JOIN attendance a
                   ON a.student_id = u.id
                  AND a.attendance_date BETWEEN $1 AND $2
                  ${subjectJoin}
                 WHERE ${studentConditions.join(" AND ")}
                 GROUP BY u.id
                 ORDER BY u.class_name ASC, u.section ASC, u.name ASC`,
                studentParams
            )
        ]);

        const sum = summaryRes.rows[0] || { totalRecords: 0, presentCount: 0, absentCount: 0 };
        const overallPercentage = sum.totalRecords === 0 ? 0 : Math.round((sum.presentCount / sum.totalRecords) * 100);

        let students = studentRes.rows.map((r) => ({
            ...r,
            percentage: r.totalDays === 0 ? 0 : Math.round((r.presentDays / r.totalDays) * 100)
        }));
        if (below75Only) {
            students = students.filter((s) => s.totalDays > 0 && s.percentage < 75);
        }

        return res.json({
            period,
            startDate,
            endDate,
            summary: { ...sum, overallPercentage },
            dailyBreakdown: dailyRes.rows.map((d) => ({
                ...d,
                attendance_date: String(d.attendance_date).slice(0, 10)
            })),
            absentees: absenteeRes.rows.map((a) => ({
                ...a,
                attendance_date: String(a.attendance_date).slice(0, 10)
            })),
            students
        });
    } catch (err) {
        console.error("Admin reports error:", err);
        return res.status(500).json({ error: "Failed to generate college attendance report." });
    }
});

module.exports = router;
