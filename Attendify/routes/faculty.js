const express = require("express");
const pool = require("../db/pool");
const {
    authenticate,
    requireRole,
    getAuthorizedSections,
    isSectionAuthorized,
    buildSectionScopeSql
} = require("../middleware/auth");
const {
    getTodayDateStr,
    isValidDateStr,
    isFutureDate,
    getDateRange
} = require("../utils/validators");

const router = express.Router();

// All faculty routes require an authenticated user with role = 'faculty'
router.use(authenticate, requireRole("faculty"));

function validateClassSectionFilter(user, className, section) {
    const sections = getAuthorizedSections(user);
    if (sections.length === 0) {
        return { error: "No class or section is assigned to your faculty account.", status: 403 };
    }

    const c = typeof className === "string" ? className.trim() : "";
    const s = typeof section === "string" ? section.trim() : "";

    if (c && s) {
        if (!isSectionAuthorized(user, c, s)) {
            return {
                error: `You are not authorized to access Class ${c} - Section ${s}.`,
                status: 403
            };
        }
        return { scopedSections: [{ class_name: c, section: s }] };
    }

    if (c && !s) {
        const filtered = sections.filter(
            (item) => item.class_name.toUpperCase() === c.toUpperCase()
        );
        if (filtered.length === 0) {
            return {
                error: `You are not authorized to access Class ${c}.`,
                status: 403
            };
        }
        return { scopedSections: filtered };
    }

    if (!c && s) {
        const filtered = sections.filter(
            (item) => item.section.toUpperCase() === s.toUpperCase()
        );
        if (filtered.length === 0) {
            return {
                error: `You are not authorized to access Section ${s}.`,
                status: 403
            };
        }
        return { scopedSections: filtered };
    }

    return { scopedSections: sections };
}

// GET /api/faculty/sections
router.get("/sections", (req, res) => {
    const sections = getAuthorizedSections(req.user);
    return res.json({ sections });
});

// GET /api/faculty/dashboard
router.get("/dashboard", async (req, res) => {
    const sections = getAuthorizedSections(req.user);
    const today = getTodayDateStr();

    if (sections.length === 0) {
        return res.json({
            totalStudents: 0,
            presentToday: 0,
            absentToday: 0,
            markedToday: 0,
            todayPercentage: 0,
            recentActivity: [],
            authorizedSections: []
        });
    }

    const scope = buildSectionScopeSql(sections, "u");

    try {
        const [studentCountRows] = await pool.query(
            `SELECT COUNT(*) AS totalStudents
             FROM users u
             WHERE u.role = 'student' AND ${scope.clause}`,
            scope.params
        );

        const [todayStatsRows] = await pool.query(
            `SELECT
                SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) AS presentToday,
                SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) AS absentToday,
                COUNT(a.id) AS markedToday
             FROM attendance a
             INNER JOIN users u ON u.id = a.student_id
             WHERE u.role = 'student'
               AND a.attendance_date = ?
               AND ${scope.clause}`,
            [today, ...scope.params]
        );

        const [recentRows] = await pool.query(
            `SELECT
                a.id,
                a.student_id,
                u.name AS student_name,
                u.register_number,
                a.class_name,
                a.section,
                a.attendance_date,
                a.status,
                a.updated_at
             FROM attendance a
             INNER JOIN users u ON u.id = a.student_id
             WHERE u.role = 'student' AND ${scope.clause}
             ORDER BY a.updated_at DESC, a.attendance_date DESC, a.id DESC
             LIMIT 10`,
            scope.params
        );

        const totalStudents = Number(studentCountRows[0]?.totalStudents || 0);
        const presentToday = Number(todayStatsRows[0]?.presentToday || 0);
        const absentToday = Number(todayStatsRows[0]?.absentToday || 0);
        const markedToday = Number(todayStatsRows[0]?.markedToday || 0);
        const todayPercentage =
            markedToday > 0 ? Math.round((presentToday / markedToday) * 100) : 0;

        return res.json({
            today,
            totalStudents,
            presentToday,
            absentToday,
            markedToday,
            todayPercentage,
            recentActivity: recentRows,
            authorizedSections: sections
        });
    } catch (err) {
        console.error("Faculty dashboard error:", err);
        return res.status(500).json({ error: "Failed to load faculty dashboard data." });
    }
});

// GET /api/faculty/students
router.get("/students", async (req, res) => {
    const { className, section, search } = req.query;
    const filter = validateClassSectionFilter(req.user, className, section);
    if (filter.error) {
        return res.status(filter.status).json({ error: filter.error });
    }

    const scope = buildSectionScopeSql(filter.scopedSections, "u");
    const params = [...scope.params];
    let searchSql = "";

    if (typeof search === "string" && search.trim()) {
        const term = `%${search.trim()}%`;
        searchSql = " AND (u.name LIKE ? OR u.register_number LIKE ? OR u.email LIKE ?)";
        params.push(term, term, term);
    }

    try {
        const [rows] = await pool.query(
            `SELECT
                u.id,
                u.name,
                u.email,
                u.register_number,
                u.class_name,
                u.section,
                COUNT(a.id) AS total_classes,
                COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0) AS present_count,
                COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
             FROM users u
             LEFT JOIN attendance a ON a.student_id = u.id
             WHERE u.role = 'student' AND ${scope.clause} ${searchSql}
             GROUP BY u.id, u.name, u.email, u.register_number, u.class_name, u.section
             ORDER BY u.class_name ASC, u.section ASC, u.register_number ASC, u.name ASC`,
            params
        );

        const students = rows.map((row) => {
            const total = Number(row.total_classes || 0);
            const present = Number(row.present_count || 0);
            const absent = Number(row.absent_count || 0);
            const percentage = total > 0 ? Math.round((present / total) * 100) : 0;
            return {
                id: row.id,
                name: row.name,
                email: row.email,
                register_number: row.register_number,
                class_name: row.class_name,
                section: row.section,
                total_classes: total,
                present_count: present,
                absent_count: absent,
                attendance_percentage: percentage
            };
        });

        return res.json({ students });
    } catch (err) {
        console.error("Faculty students list error:", err);
        return res.status(500).json({ error: "Failed to load student list." });
    }
});

// GET /api/faculty/students/:studentId/history
router.get("/students/:studentId/history", async (req, res) => {
    const studentId = Number(req.params.studentId);
    if (!Number.isInteger(studentId) || studentId <= 0) {
        return res.status(400).json({ error: "Invalid student ID." });
    }

    try {
        const [studentRows] = await pool.query(
            `SELECT id, name, email, register_number, class_name, section
             FROM users
             WHERE id = ? AND role = 'student'
             LIMIT 1`,
            [studentId]
        );

        if (studentRows.length === 0) {
            return res.status(404).json({ error: "Student not found." });
        }

        const student = studentRows[0];
        if (!isSectionAuthorized(req.user, student.class_name, student.section)) {
            return res.status(403).json({
                error: "Access denied. This student does not belong to your assigned class or section."
            });
        }

        const [historyRows] = await pool.query(
            `SELECT
                a.id,
                a.attendance_date,
                a.status,
                a.class_name,
                a.section,
                a.updated_at,
                f.name AS marked_by_name
             FROM attendance a
             LEFT JOIN users f ON f.id = a.faculty_id
             WHERE a.student_id = ?
             ORDER BY a.attendance_date DESC, a.id DESC`,
            [studentId]
        );

        const totalClasses = historyRows.length;
        const presentCount = historyRows.filter((r) => r.status === "Present").length;
        const absentCount = historyRows.filter((r) => r.status === "Absent").length;
        const attendancePercentage =
            totalClasses > 0 ? Math.round((presentCount / totalClasses) * 100) : 0;

        return res.json({
            student,
            summary: {
                totalClasses,
                presentCount,
                absentCount,
                attendancePercentage
            },
            history: historyRows
        });
    } catch (err) {
        console.error("Student history error:", err);
        return res.status(500).json({ error: "Failed to load student attendance history." });
    }
});

// GET /api/faculty/attendance/sheet?className=...&section=...&date=YYYY-MM-DD
router.get("/attendance/sheet", async (req, res) => {
    const className = typeof req.query.className === "string" ? req.query.className.trim() : "";
    const section = typeof req.query.section === "string" ? req.query.section.trim() : "";
    const date = typeof req.query.date === "string" ? req.query.date.trim() : "";

    if (!className || !section) {
        return res.status(400).json({ error: "Please select both class and section." });
    }
    if (!isValidDateStr(date)) {
        return res.status(400).json({ error: "Please select a valid attendance date." });
    }
    if (!isSectionAuthorized(req.user, className, section)) {
        return res.status(403).json({
            error: `You are not authorized to view Class ${className} - Section ${section}.`
        });
    }

    try {
        const [rows] = await pool.query(
            `SELECT
                u.id AS student_id,
                u.name,
                u.register_number,
                u.email,
                u.class_name,
                u.section,
                a.id AS attendance_id,
                a.status AS existing_status
             FROM users u
             LEFT JOIN attendance a
                ON a.student_id = u.id AND a.attendance_date = ?
             WHERE u.role = 'student'
               AND UPPER(u.class_name) = UPPER(?)
               AND UPPER(u.section) = UPPER(?)
             ORDER BY u.register_number ASC, u.name ASC`,
            [date, className, section]
        );

        return res.json({
            className,
            section,
            date,
            students: rows
        });
    } catch (err) {
        console.error("Attendance sheet error:", err);
        return res.status(500).json({ error: "Failed to load class section attendance sheet." });
    }
});

// POST /api/faculty/attendance/mark
router.post("/attendance/mark", async (req, res) => {
    const className = typeof req.body.className === "string" ? req.body.className.trim() : "";
    const section = typeof req.body.section === "string" ? req.body.section.trim() : "";
    const date = typeof req.body.date === "string" ? req.body.date.trim() : "";
    const records = Array.isArray(req.body.records) ? req.body.records : [];

    if (!className || !section) {
        return res.status(400).json({ error: "Class and section are required." });
    }
    if (!isValidDateStr(date)) {
        return res.status(400).json({ error: "Please provide a valid date (YYYY-MM-DD)." });
    }
    if (isFutureDate(date)) {
        return res.status(400).json({ error: "Attendance cannot be marked for future dates." });
    }
    if (!isSectionAuthorized(req.user, className, section)) {
        return res.status(403).json({
            error: `You are not authorized to mark attendance for Class ${className} - Section ${section}.`
        });
    }
    if (records.length === 0) {
        return res.status(400).json({ error: "No student attendance records were submitted." });
    }

    const seenIds = new Set();
    const normalizedRecords = [];
    for (const item of records) {
        const studentId = Number(item.studentId);
        const status = item.status;
        if (!Number.isInteger(studentId) || studentId <= 0) {
            return res.status(400).json({ error: "Invalid student ID in attendance submission." });
        }
        if (status !== "Present" && status !== "Absent") {
            return res.status(400).json({ error: "Attendance status must be Present or Absent." });
        }
        if (seenIds.has(studentId)) {
            return res.status(400).json({ error: "Duplicate student entries found in request." });
        }
        seenIds.add(studentId);
        normalizedRecords.push({ studentId, status });
    }

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();

        const studentIds = normalizedRecords.map((r) => r.studentId);
        const placeholders = studentIds.map(() => "?").join(",");

        const [validStudents] = await conn.query(
            `SELECT id, name, class_name, section
             FROM users
             WHERE id IN (${placeholders})
               AND role = 'student'
               AND UPPER(class_name) = UPPER(?)
               AND UPPER(section) = UPPER(?)`,
            [...studentIds, className, section]
        );

        if (validStudents.length !== studentIds.length) {
            await conn.rollback();
            return res.status(403).json({
                error: "One or more selected students do not belong to your authorized class and section."
            });
        }

        const [existingRecords] = await conn.query(
            `SELECT a.student_id, u.name
             FROM attendance a
             INNER JOIN users u ON u.id = a.student_id
             WHERE a.student_id IN (${placeholders}) AND a.attendance_date = ?`,
            [...studentIds, date]
        );

        if (existingRecords.length > 0) {
            await conn.rollback();
            const names = existingRecords.slice(0, 3).map((r) => r.name).join(", ");
            const suffix = existingRecords.length > 3 ? ` and ${existingRecords.length - 3} more` : "";
            return res.status(409).json({
                error: `Attendance already exists on ${date} for ${names}${suffix}. Duplicate records are not allowed; use Update & Manage Attendance to modify existing entries.`
            });
        }

        const canonicalClass = validStudents[0].class_name;
        const canonicalSection = validStudents[0].section;

        for (const rec of normalizedRecords) {
            await conn.query(
                `INSERT INTO attendance (student_id, faculty_id, class_name, section, attendance_date, status)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [rec.studentId, req.user.id, canonicalClass, canonicalSection, date, rec.status]
            );
        }

        await conn.commit();
        return res.status(201).json({
            message: `Attendance saved successfully for ${normalizedRecords.length} student(s) on ${date}.`,
            savedCount: normalizedRecords.length
        });
    } catch (err) {
        await conn.rollback();
        if (err.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                error: "Duplicate attendance record prevented. Attendance for one or more students on this date already exists."
            });
        }
        console.error("Mark attendance error:", err);
        return res.status(500).json({ error: "Failed to save attendance records." });
    } finally {
        conn.release();
    }
});

// GET /api/faculty/attendance/records?date=...&className=...&section=...&search=...
router.get("/attendance/records", async (req, res) => {
    const { date, className, section, search } = req.query;

    if (date && !isValidDateStr(date)) {
        return res.status(400).json({ error: "Invalid date filter provided." });
    }

    const filter = validateClassSectionFilter(req.user, className, section);
    if (filter.error) {
        return res.status(filter.status).json({ error: filter.error });
    }

    const scope = buildSectionScopeSql(filter.scopedSections, "u");
    const params = [...scope.params];
    let extraWhere = "";

    if (date) {
        extraWhere += " AND a.attendance_date = ?";
        params.push(date);
    }

    if (typeof search === "string" && search.trim()) {
        const term = `%${search.trim()}%`;
        extraWhere += " AND (u.name LIKE ? OR u.register_number LIKE ?)";
        params.push(term, term);
    }

    try {
        const [rows] = await pool.query(
            `SELECT
                a.id,
                a.student_id,
                u.name AS student_name,
                u.register_number,
                u.email,
                a.class_name,
                a.section,
                a.attendance_date,
                a.status,
                a.updated_at
             FROM attendance a
             INNER JOIN users u ON u.id = a.student_id
             WHERE u.role = 'student' AND ${scope.clause} ${extraWhere}
             ORDER BY a.attendance_date DESC, u.class_name ASC, u.section ASC, u.register_number ASC, u.name ASC`,
            params
        );

        return res.json({ records: rows });
    } catch (err) {
        console.error("Fetch attendance records error:", err);
        return res.status(500).json({ error: "Failed to load attendance records." });
    }
});

// PUT /api/faculty/attendance/:attendanceId
router.put("/attendance/:attendanceId", async (req, res) => {
    const attendanceId = Number(req.params.attendanceId);
    const status = req.body.status;

    if (!Number.isInteger(attendanceId) || attendanceId <= 0) {
        return res.status(400).json({ error: "Invalid attendance record ID." });
    }
    if (status !== "Present" && status !== "Absent") {
        return res.status(400).json({ error: "Status must be Present or Absent." });
    }

    try {
        const [rows] = await pool.query(
            `SELECT a.id, a.student_id, a.attendance_date, a.status, u.name AS student_name,
                    u.register_number, u.class_name, u.section
             FROM attendance a
             INNER JOIN users u ON u.id = a.student_id
             WHERE a.id = ? AND u.role = 'student'
             LIMIT 1`,
            [attendanceId]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: "Attendance record not found." });
        }

        const existing = rows[0];
        if (!isSectionAuthorized(req.user, existing.class_name, existing.section)) {
            return res.status(403).json({
                error: "You are not authorized to update attendance for this student's class or section."
            });
        }

        await pool.query(
            `UPDATE attendance
             SET status = ?, faculty_id = ?
             WHERE id = ?`,
            [status, req.user.id, attendanceId]
        );

        const [updatedRows] = await pool.query(
            `SELECT
                a.id,
                a.student_id,
                u.name AS student_name,
                u.register_number,
                u.email,
                a.class_name,
                a.section,
                a.attendance_date,
                a.status,
                a.updated_at
             FROM attendance a
             INNER JOIN users u ON u.id = a.student_id
             WHERE a.id = ?`,
            [attendanceId]
        );

        return res.json({
            message: `Updated attendance for ${existing.student_name} (${existing.attendance_date}) to ${status}.`,
            record: updatedRows[0]
        });
    } catch (err) {
        console.error("Update attendance error:", err);
        return res.status(500).json({ error: "Failed to update attendance record." });
    }
});

// GET /api/faculty/reports?period=daily|weekly|monthly&date=YYYY-MM-DD&className=...&section=...&below75Only=true|false&search=...
router.get("/reports", async (req, res) => {
    const period = ["daily", "weekly", "monthly"].includes(req.query.period)
        ? req.query.period
        : "weekly";
    const refDate = typeof req.query.date === "string" && req.query.date.trim()
        ? req.query.date.trim()
        : getTodayDateStr();

    if (!isValidDateStr(refDate)) {
        return res.status(400).json({ error: "Invalid reference date for report." });
    }

    const { className, section, below75Only, search } = req.query;
    const filter = validateClassSectionFilter(req.user, className, section);
    if (filter.error) {
        return res.status(filter.status).json({ error: filter.error });
    }

    const { startDate, endDate } = getDateRange(period, refDate);
    const scope = buildSectionScopeSql(filter.scopedSections, "u");
    const params = [startDate, endDate, ...scope.params];

    let searchSql = "";
    if (typeof search === "string" && search.trim()) {
        const term = `%${search.trim()}%`;
        searchSql = " AND (u.name LIKE ? OR u.register_number LIKE ?)";
        params.push(term, term);
    }

    try {
        const [studentRows] = await pool.query(
            `SELECT
                u.id,
                u.name,
                u.email,
                u.register_number,
                u.class_name,
                u.section,
                COUNT(a.id) AS total_classes,
                COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0) AS present_count,
                COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0) AS absent_count
             FROM users u
             LEFT JOIN attendance a
                ON a.student_id = u.id
               AND a.attendance_date BETWEEN ? AND ?
             WHERE u.role = 'student' AND ${scope.clause} ${searchSql}
             GROUP BY u.id, u.name, u.email, u.register_number, u.class_name, u.section
             ORDER BY u.class_name ASC, u.section ASC, u.register_number ASC, u.name ASC`,
            params
        );

        let allStudents = studentRows.map((row) => {
            const totalClasses = Number(row.total_classes || 0);
            const presentCount = Number(row.present_count || 0);
            const absentCount = Number(row.absent_count || 0);
            const percentage = totalClasses > 0 ? Math.round((presentCount / totalClasses) * 100) : 0;
            const isBelow75 = totalClasses > 0 && percentage < 75;
            return {
                id: row.id,
                name: row.name,
                email: row.email,
                register_number: row.register_number,
                class_name: row.class_name,
                section: row.section,
                total_classes: totalClasses,
                present_count: presentCount,
                absent_count: absentCount,
                attendance_percentage: percentage,
                is_below_75: isBelow75
            };
        });

        const totalPresent = allStudents.reduce((acc, s) => acc + s.present_count, 0);
        const totalAbsent = allStudents.reduce((acc, s) => acc + s.absent_count, 0);
        const totalRecords = totalPresent + totalAbsent;
        const overallPercentage =
            totalRecords > 0 ? Math.round((totalPresent / totalRecords) * 100) : 0;
        const below75Count = allStudents.filter((s) => s.is_below_75).length;

        if (String(below75Only).toLowerCase() === "true") {
            allStudents = allStudents.filter((s) => s.is_below_75);
        }

        const [detailRecords] = await pool.query(
            `SELECT
                a.id,
                a.attendance_date,
                a.status,
                u.name AS student_name,
                u.register_number,
                a.class_name,
                a.section
             FROM attendance a
             INNER JOIN users u ON u.id = a.student_id
             WHERE u.role = 'student'
               AND a.attendance_date BETWEEN ? AND ?
               AND ${scope.clause} ${searchSql}
             ORDER BY a.attendance_date DESC, u.class_name ASC, u.section ASC, u.register_number ASC`,
            params
        );

        return res.json({
            range: { period, startDate, endDate },
            summary: {
                totalStudents: studentRows.length,
                totalRecords,
                totalPresent,
                totalAbsent,
                overallPercentage,
                below75Count
            },
            students: allStudents,
            records: detailRecords
        });
    } catch (err) {
        console.error("Faculty reports error:", err);
        return res.status(500).json({ error: "Failed to generate attendance report." });
    }
});

module.exports = router;
