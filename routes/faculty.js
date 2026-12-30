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
        const filtered = sections.filter((item) => item.class_name.toUpperCase() === c.toUpperCase());
        if (filtered.length === 0) {
            return { error: `You are not authorized to access Class ${c}.`, status: 403 };
        }
        return { scopedSections: filtered };
    }

    if (!c && s) {
        const filtered = sections.filter((item) => item.section.toUpperCase() === s.toUpperCase());
        if (filtered.length === 0) {
            return { error: `You are not authorized to access Section ${s}.`, status: 403 };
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
    const weekRange = getDateRange("weekly", today);

    if (sections.length === 0) {
        return res.json({
            totalStudents: 0,
            presentToday: 0,
            absentToday: 0,
            markedToday: 0,
            todayPercentage: 0,
            recentActivity: [],
            weeklyAbsentees: [],
            authorizedSections: []
        });
    }

    try {
        const countScope = buildSectionScopeSql(sections, "u", 1);
        const todayScope = buildSectionScopeSql(sections, "u", 2);
        const recentScope = buildSectionScopeSql(sections, "u", 1);
        const weekScope = buildSectionScopeSql(sections, "u", 3);

        const [studentCountRes, todayStatsRes, recentRes, weeklyAbsRes] = await Promise.all([
            pool.query(
                `SELECT COUNT(*)::int AS "totalStudents"
                 FROM users u
                 WHERE u.role = 'student' AND ${countScope.clause}`,
                countScope.params
            ),
            pool.query(
                `SELECT
                    COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0)::int AS "presentToday",
                    COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS "absentToday",
                    COUNT(a.id)::int AS "markedToday"
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 WHERE u.role = 'student'
                   AND a.attendance_date = $1
                   AND ${todayScope.clause}`,
                [today, ...todayScope.params]
            ),
            pool.query(
                `SELECT a.id, a.student_id, a.attendance_date, a.status,
                        COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                        a.updated_at, u.name AS student_name, u.register_number, u.class_name, u.section
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 WHERE u.role = 'student' AND ${recentScope.clause}
                 ORDER BY a.attendance_date DESC, a.updated_at DESC
                 LIMIT 10`,
                recentScope.params
            ),
            pool.query(
                `SELECT a.id, a.attendance_date, COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                        u.id AS student_id, u.name AS student_name, u.register_number, u.class_name, u.section
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 WHERE u.role = 'student'
                   AND a.status = 'Absent'
                   AND a.attendance_date BETWEEN $1 AND $2
                   AND ${weekScope.clause}
                 ORDER BY a.attendance_date DESC, u.class_name ASC, u.section ASC, u.name ASC
                 LIMIT 50`,
                [weekRange.startDate, weekRange.endDate, ...weekScope.params]
            )
        ]);

        const totalStudents = studentCountRes.rows[0]?.totalStudents || 0;
        const presentToday = todayStatsRes.rows[0]?.presentToday || 0;
        const absentToday = todayStatsRes.rows[0]?.absentToday || 0;
        const markedToday = todayStatsRes.rows[0]?.markedToday || 0;
        const todayPercentage = markedToday === 0 ? 0 : Math.round((presentToday / markedToday) * 100);

        return res.json({
            totalStudents,
            presentToday,
            absentToday,
            markedToday,
            todayPercentage,
            recentActivity: recentRes.rows.map((r) => ({
                ...r,
                attendance_date: String(r.attendance_date).slice(0, 10)
            })),
            weeklyAbsentees: weeklyAbsRes.rows.map((r) => ({
                ...r,
                attendance_date: String(r.attendance_date).slice(0, 10)
            })),
            weekRange,
            authorizedSections: sections
        });
    } catch (err) {
        console.error("Faculty dashboard error:", err);
        return res.status(500).json({ error: "Failed to load faculty dashboard." });
    }
});

// GET /api/faculty/students
router.get("/students", async (req, res) => {
    const filter = validateClassSectionFilter(req.user, req.query.className, req.query.section);
    if (filter.error) {
        return res.status(filter.status).json({ error: filter.error });
    }

    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 15));
    const offset = (page - 1) * limit;

    try {
        const scope = buildSectionScopeSql(filter.scopedSections, "u", 1);
        const params = [...scope.params];
        let idx = scope.nextIndex;
        let searchClause = "";

        if (search) {
            searchClause = ` AND (u.name ILIKE $${idx} OR COALESCE(u.register_number, '') ILIKE $${idx} OR u.email ILIKE $${idx})`;
            params.push(`%${search}%`);
            idx++;
        }

        const [countRes, rowsRes] = await Promise.all([
            pool.query(
                `SELECT COUNT(*)::int AS count
                 FROM users u
                 WHERE u.role = 'student' AND ${scope.clause}${searchClause}`,
                params
            ),
            pool.query(
                `SELECT u.id, u.name, u.email, u.register_number, u.department, u.class_name, u.section,
                        COUNT(a.id)::int AS "totalDays",
                        COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0)::int AS "presentDays",
                        COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS "absentDays"
                 FROM users u
                 LEFT JOIN attendance a ON a.student_id = u.id
                 WHERE u.role = 'student' AND ${scope.clause}${searchClause}
                 GROUP BY u.id
                 ORDER BY u.class_name ASC, u.section ASC, u.register_number ASC NULLS LAST, u.name ASC
                 LIMIT $${idx} OFFSET $${idx + 1}`,
                [...params, limit, offset]
            )
        ]);

        const totalRecords = countRes.rows[0]?.count || 0;
        const students = rowsRes.rows.map((r) => ({
            ...r,
            percentage: r.totalDays === 0 ? 0 : Math.round((r.presentDays / r.totalDays) * 100)
        }));

        return res.json({
            students,
            pagination: {
                page,
                limit,
                totalRecords,
                totalPages: Math.max(1, Math.ceil(totalRecords / limit))
            }
        });
    } catch (err) {
        console.error("Faculty students error:", err);
        return res.status(500).json({ error: "Failed to load students." });
    }
});

// GET /api/faculty/students/:studentId/history
router.get("/students/:studentId/history", async (req, res) => {
    const studentId = Number(req.params.studentId);
    if (!Number.isInteger(studentId) || studentId <= 0) {
        return res.status(400).json({ error: "Invalid student ID." });
    }

    try {
        const { rows: studentRows } = await pool.query(
            `SELECT id, name, email, register_number, department, class_name, section
             FROM users
             WHERE id = $1 AND role = 'student'
             LIMIT 1`,
            [studentId]
        );
        if (studentRows.length === 0) {
            return res.status(404).json({ error: "Student not found." });
        }

        const student = studentRows[0];
        if (!isSectionAuthorized(req.user, student.class_name, student.section)) {
            return res.status(403).json({ error: "You are not authorized to view this student's history." });
        }

        const { rows: records } = await pool.query(
            `SELECT a.id, a.attendance_date, a.status, COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                    a.updated_at, f.name AS marked_by_name
             FROM attendance a
             LEFT JOIN users f ON f.id = a.faculty_id
             WHERE a.student_id = $1
             ORDER BY a.attendance_date DESC, a.id DESC`,
            [studentId]
        );

        const totalDays = records.length;
        const presentDays = records.filter((r) => r.status === "Present").length;
        const absentDays = records.filter((r) => r.status === "Absent").length;
        const percentage = totalDays === 0 ? 0 : Math.round((presentDays / totalDays) * 100);

        return res.json({
            student,
            summary: { totalDays, presentDays, absentDays, percentage },
            records: records.map((r) => ({
                ...r,
                attendance_date: String(r.attendance_date).slice(0, 10)
            }))
        });
    } catch (err) {
        console.error("Faculty student history error:", err);
        return res.status(500).json({ error: "Failed to load student attendance history." });
    }
});

// GET /api/faculty/attendance/sheet?className=...&section=...&subject=...&date=...
router.get("/attendance/sheet", async (req, res) => {
    const className = typeof req.query.className === "string" ? req.query.className.trim() : "";
    const section = typeof req.query.section === "string" ? req.query.section.trim() : "";
    const subject = typeof req.query.subject === "string" && req.query.subject.trim()
        ? req.query.subject.trim()
        : "General";
    const date = typeof req.query.date === "string" ? req.query.date.trim() : getTodayDateStr();

    if (!className || !section) {
        return res.status(400).json({ error: "Class and section are required." });
    }
    if (!isValidDateStr(date)) {
        return res.status(400).json({ error: "Invalid date format. Use YYYY-MM-DD." });
    }
    if (!isSectionAuthorized(req.user, className, section)) {
        return res.status(403).json({
            error: `You are not authorized to access Class ${className} - Section ${section}.`
        });
    }

    try {
        const { rows: students } = await pool.query(
            `SELECT u.id, u.name, u.register_number, u.email, u.class_name, u.section,
                    a.id AS attendance_id, a.status AS existing_status
             FROM users u
             LEFT JOIN attendance a
               ON a.student_id = u.id
              AND a.attendance_date = $1
              AND LOWER(COALESCE(NULLIF(a.subject, ''), 'General')) = LOWER($2)
             WHERE u.role = 'student'
               AND UPPER(u.class_name) = UPPER($3)
               AND UPPER(u.section) = UPPER($4)
             ORDER BY u.register_number ASC NULLS LAST, u.name ASC`,
            [date, subject, className, section]
        );

        return res.json({
            className,
            section,
            subject,
            date,
            alreadyMarked: students.some((s) => s.attendance_id !== null),
            students
        });
    } catch (err) {
        console.error("Faculty attendance sheet error:", err);
        return res.status(500).json({ error: "Failed to load attendance sheet." });
    }
});

// POST /api/faculty/attendance/mark
router.post("/attendance/mark", async (req, res) => {
    const className = typeof req.body.className === "string" ? req.body.className.trim() : "";
    const section = typeof req.body.section === "string" ? req.body.section.trim() : "";
    const subject = typeof req.body.subject === "string" && req.body.subject.trim()
        ? req.body.subject.trim()
        : "General";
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
        return res.status(400).json({ error: "No student attendance records provided." });
    }

    const normalizedRecords = [];
    for (const r of records) {
        const sid = Number(r.studentId);
        const status = r.status;
        if (!Number.isInteger(sid) || sid <= 0) {
            return res.status(400).json({ error: "Invalid student ID in attendance list." });
        }
        if (status !== "Present" && status !== "Absent") {
            return res.status(400).json({ error: "Status must be Present or Absent." });
        }
        normalizedRecords.push({ studentId: sid, status });
    }

    const studentIds = normalizedRecords.map((r) => r.studentId);
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const { rows: validStudents } = await client.query(
            `SELECT id, class_name, section
             FROM users
             WHERE role = 'student'
               AND UPPER(class_name) = UPPER($1)
               AND UPPER(section) = UPPER($2)
               AND id = ANY($3::int[])`,
            [className, section, studentIds]
        );

        if (validStudents.length !== new Set(studentIds).size) {
            await client.query("ROLLBACK");
            return res.status(403).json({
                error: "One or more selected students do not belong to this assigned class and section."
            });
        }

        const { rows: existing } = await client.query(
            `SELECT student_id
             FROM attendance
             WHERE attendance_date = $1
               AND LOWER(COALESCE(NULLIF(subject, ''), 'General')) = LOWER($2)
               AND student_id = ANY($3::int[])
             LIMIT 1`,
            [date, subject, studentIds]
        );
        if (existing.length > 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                error: `Attendance for ${className}-${section} (${subject}) on ${date} is already marked. Use Edit Attendance to modify it.`
            });
        }

        for (const rec of normalizedRecords) {
            await client.query(
                `INSERT INTO attendance (student_id, faculty_id, class_name, section, subject, attendance_date, status)
                 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [rec.studentId, req.user.id, className, section, subject, date, rec.status]
            );
        }

        await client.query("COMMIT");
        return res.status(201).json({
            message: `Attendance submitted for ${normalizedRecords.length} student(s) in ${className}-${section} (${subject}) on ${date}.`,
            count: normalizedRecords.length
        });
    } catch (err) {
        await client.query("ROLLBACK");
        if (err.code === "23505") {
            return res.status(409).json({
                error: `Attendance for ${date} (${subject}) has already been marked. Use Edit Attendance to update.`
            });
        }
        console.error("Faculty mark attendance error:", err);
        return res.status(500).json({ error: "Failed to save attendance records." });
    } finally {
        client.release();
    }
});

// GET /api/faculty/attendance/records
router.get("/attendance/records", async (req, res) => {
    const filter = validateClassSectionFilter(req.user, req.query.className, req.query.section);
    if (filter.error) {
        return res.status(filter.status).json({ error: filter.error });
    }

    const date = typeof req.query.date === "string" ? req.query.date.trim() : "";
    const subject = typeof req.query.subject === "string" ? req.query.subject.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const offset = (page - 1) * limit;

    if (date && !isValidDateStr(date)) {
        return res.status(400).json({ error: "Invalid date format." });
    }

    try {
        const scope = buildSectionScopeSql(filter.scopedSections, "u", 1);
        const conditions = [`u.role = 'student'`, scope.clause];
        const params = [...scope.params];
        let idx = scope.nextIndex;

        if (date) {
            conditions.push(`a.attendance_date = $${idx++}`);
            params.push(date);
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
                        a.updated_at, u.name AS student_name, u.register_number, u.class_name, u.section,
                        f.name AS marked_by_name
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
        console.error("Faculty attendance records error:", err);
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
        const { rows: existing } = await pool.query(
            `SELECT a.id, a.student_id, a.attendance_date, u.class_name, u.section, u.name AS student_name
             FROM attendance a
             INNER JOIN users u ON u.id = a.student_id
             WHERE a.id = $1
             LIMIT 1`,
            [attendanceId]
        );

        if (existing.length === 0) {
            return res.status(404).json({ error: "Attendance record not found." });
        }

        const record = existing[0];
        if (!isSectionAuthorized(req.user, record.class_name, record.section)) {
            return res.status(403).json({
                error: "You are not authorized to modify attendance for this student's section."
            });
        }

        await pool.query(
            `UPDATE attendance
             SET status = $1, faculty_id = $2, updated_at = CURRENT_TIMESTAMP
             WHERE id = $3`,
            [status, req.user.id, attendanceId]
        );

        return res.json({
            message: `Updated ${record.student_name}'s attendance (${String(record.attendance_date).slice(0, 10)}) to ${status}.`
        });
    } catch (err) {
        console.error("Faculty update attendance error:", err);
        return res.status(500).json({ error: "Failed to update attendance record." });
    }
});

// GET /api/faculty/reports
router.get("/reports", async (req, res) => {
    const filter = validateClassSectionFilter(req.user, req.query.className, req.query.section);
    if (filter.error) {
        return res.status(filter.status).json({ error: filter.error });
    }

    const period = ["daily", "weekly", "monthly"].includes(req.query.period) ? req.query.period : "weekly";
    const refDate = isValidDateStr(req.query.date) ? req.query.date : getTodayDateStr();
    const subject = typeof req.query.subject === "string" ? req.query.subject.trim() : "";
    const below75Only = req.query.below75 === "true";
    const { startDate, endDate } = getDateRange(period, refDate);

    try {
        const scope = buildSectionScopeSql(filter.scopedSections, "u", 3);
        const params = [startDate, endDate, ...scope.params];
        let subjectClause = "";
        if (subject) {
            subjectClause = ` AND LOWER(COALESCE(NULLIF(a.subject, ''), 'General')) = LOWER($${scope.nextIndex})`;
            params.push(subject);
        }

        const [summaryRes, breakdownRes, dailyRes, absenteeRes] = await Promise.all([
            pool.query(
                `SELECT
                    COUNT(a.id)::int AS "totalRecords",
                    COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0)::int AS "presentCount",
                    COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS "absentCount"
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 WHERE u.role = 'student'
                   AND a.attendance_date BETWEEN $1 AND $2
                   AND ${scope.clause}${subjectClause}`,
                params
            ),
            pool.query(
                `SELECT
                    u.id AS student_id, u.name, u.register_number, u.class_name, u.section,
                    COUNT(a.id)::int AS "totalDays",
                    COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0)::int AS "presentDays",
                    COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS "absentDays"
                 FROM users u
                 LEFT JOIN attendance a
                   ON a.student_id = u.id
                  AND a.attendance_date BETWEEN $1 AND $2
                  ${subject ? `AND LOWER(COALESCE(NULLIF(a.subject, ''), 'General')) = LOWER($${scope.nextIndex})` : ""}
                 WHERE u.role = 'student' AND ${scope.clause}
                 GROUP BY u.id
                 ORDER BY u.class_name ASC, u.section ASC, u.name ASC`,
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
                 WHERE u.role = 'student'
                   AND a.attendance_date BETWEEN $1 AND $2
                   AND ${scope.clause}${subjectClause}
                 GROUP BY a.attendance_date
                 ORDER BY a.attendance_date ASC`,
                params
            ),
            pool.query(
                `SELECT a.id, a.attendance_date, COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                        u.id AS student_id, u.name AS student_name, u.register_number, u.class_name, u.section
                 FROM attendance a
                 INNER JOIN users u ON u.id = a.student_id
                 WHERE u.role = 'student'
                   AND a.status = 'Absent'
                   AND a.attendance_date BETWEEN $1 AND $2
                   AND ${scope.clause}${subjectClause}
                 ORDER BY a.attendance_date DESC, u.class_name ASC, u.section ASC, u.name ASC`,
                params
            )
        ]);

        const totalRecords = summaryRes.rows[0]?.totalRecords || 0;
        const presentCount = summaryRes.rows[0]?.presentCount || 0;
        const absentCount = summaryRes.rows[0]?.absentCount || 0;
        const overallPercentage = totalRecords === 0 ? 0 : Math.round((presentCount / totalRecords) * 100);

        let students = breakdownRes.rows.map((r) => ({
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
            summary: { totalRecords, presentCount, absentCount, overallPercentage },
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
        console.error("Faculty reports error:", err);
        return res.status(500).json({ error: "Failed to generate attendance report." });
    }
});

module.exports = router;
