const express = require("express");
const pool = require("../db/pool");
const { authenticate, requireRole } = require("../middleware/auth");
const { getTodayDateStr, getWeekDays, isValidDateStr } = require("../utils/validators");

const router = express.Router();

router.use(authenticate, requireRole("student"));

function buildWeeklyBreakdown(weekDays, rows) {
    const byDate = new Map();
    for (const r of rows) {
        const d = String(r.attendance_date).slice(0, 10);
        if (!byDate.has(d)) byDate.set(d, []);
        byDate.get(d).push({
            id: r.id,
            subject: r.subject || "General",
            status: r.status,
            facultyName: r.faculty_name || "Faculty"
        });
    }

    let present = 0;
    let absent = 0;
    const absentees = [];

    const records = weekDays.map((dayObj) => {
        const entries = byDate.get(dayObj.date) || [];
        let dayStatus = "Not Marked";

        if (entries.length > 0) {
            const dayPresent = entries.filter((e) => e.status === "Present").length;
            const dayAbsent = entries.filter((e) => e.status === "Absent").length;
            present += dayPresent;
            absent += dayAbsent;

            if (dayAbsent > 0 && dayPresent > 0) {
                dayStatus = "Partial";
            } else if (dayAbsent > 0) {
                dayStatus = "Absent";
            } else {
                dayStatus = "Present";
            }

            entries
                .filter((e) => e.status === "Absent")
                .forEach((e) => {
                    absentees.push({
                        date: dayObj.date,
                        day: dayObj.fullDay,
                        subject: e.subject,
                        facultyName: e.facultyName
                    });
                });
        }

        return {
            date: dayObj.date,
            day: dayObj.day,
            fullDay: dayObj.fullDay,
            status: dayStatus,
            entries
        };
    });

    const total = present + absent;
    const percentage = total === 0 ? 0 : Math.round((present / total) * 100);

    return {
        startDate: weekDays[0].date,
        endDate: weekDays[weekDays.length - 1].date,
        records,
        absentees,
        summary: { present, absent, total, percentage }
    };
}

// GET /api/student/dashboard
router.get("/dashboard", async (req, res) => {
    const today = getTodayDateStr();
    const weekDays = getWeekDays(today);

    try {
        const [overallRes, subjectRes, weeklyRes] = await Promise.all([
            pool.query(
                `SELECT
                    COUNT(*)::int AS total,
                    COALESCE(SUM(CASE WHEN status = 'Present' THEN 1 ELSE 0 END), 0)::int AS present,
                    COALESCE(SUM(CASE WHEN status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS absent,
                    COUNT(DISTINCT attendance_date)::int AS working_days
                 FROM attendance
                 WHERE student_id = $1`,
                [req.user.id]
            ),
            pool.query(
                `SELECT
                    COALESCE(NULLIF(subject, ''), 'General') AS subject,
                    COUNT(*)::int AS total,
                    COALESCE(SUM(CASE WHEN status = 'Present' THEN 1 ELSE 0 END), 0)::int AS present,
                    COALESCE(SUM(CASE WHEN status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS absent
                 FROM attendance
                 WHERE student_id = $1
                 GROUP BY COALESCE(NULLIF(subject, ''), 'General')
                 ORDER BY subject ASC`,
                [req.user.id]
            ),
            pool.query(
                `SELECT a.id, a.attendance_date, a.status, COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                        f.name AS faculty_name
                 FROM attendance a
                 LEFT JOIN users f ON f.id = a.faculty_id
                 WHERE a.student_id = $1
                   AND a.attendance_date BETWEEN $2 AND $3
                 ORDER BY a.attendance_date ASC, a.subject ASC`,
                [req.user.id, weekDays[0].date, weekDays[weekDays.length - 1].date]
            )
        ]);

        const ov = overallRes.rows[0] || { total: 0, present: 0, absent: 0, working_days: 0 };
        const overallPercentage = ov.total === 0 ? 0 : Math.round((ov.present / ov.total) * 100);

        const subjects = subjectRes.rows.map((s) => ({
            subject: s.subject,
            total: s.total,
            present: s.present,
            absent: s.absent,
            percentage: s.total === 0 ? 0 : Math.round((s.present / s.total) * 100)
        }));

        const weekly = buildWeeklyBreakdown(weekDays, weeklyRes.rows);

        return res.json({
            overall: {
                totalWorkingDays: ov.working_days,
                totalSessions: ov.total,
                totalPresent: ov.present,
                totalAbsent: ov.absent,
                percentage: overallPercentage
            },
            weekly,
            subjects
        });
    } catch (err) {
        console.error("Student dashboard error:", err);
        return res.status(500).json({ error: "Failed to load student dashboard." });
    }
});

// GET /api/student/weekly?date=YYYY-MM-DD
router.get("/weekly", async (req, res) => {
    const refDate = isValidDateStr(req.query.date) ? req.query.date : getTodayDateStr();
    const weekDays = getWeekDays(refDate);

    try {
        const { rows } = await pool.query(
            `SELECT a.id, a.attendance_date, a.status, COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                    f.name AS faculty_name
             FROM attendance a
             LEFT JOIN users f ON f.id = a.faculty_id
             WHERE a.student_id = $1
               AND a.attendance_date BETWEEN $2 AND $3
             ORDER BY a.attendance_date ASC, a.subject ASC`,
            [req.user.id, weekDays[0].date, weekDays[weekDays.length - 1].date]
        );

        const weekly = buildWeeklyBreakdown(weekDays, rows);
        return res.json(weekly);
    } catch (err) {
        console.error("Student weekly attendance error:", err);
        return res.status(500).json({ error: "Failed to load weekly attendance." });
    }
});

// GET /api/student/attendance?subject=...&status=...&startDate=...&endDate=...&page=1&limit=15
router.get("/attendance", async (req, res) => {
    const subject = typeof req.query.subject === "string" ? req.query.subject.trim() : "";
    const status = typeof req.query.status === "string" ? req.query.status.trim() : "";
    const startDate = isValidDateStr(req.query.startDate) ? req.query.startDate : "";
    const endDate = isValidDateStr(req.query.endDate) ? req.query.endDate : "";
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 15));
    const offset = (page - 1) * limit;

    const conditions = ["a.student_id = $1"];
    const params = [req.user.id];
    let idx = 2;

    if (subject) {
        conditions.push(`LOWER(COALESCE(NULLIF(a.subject, ''), 'General')) = LOWER($${idx++})`);
        params.push(subject);
    }
    if (status === "Present" || status === "Absent") {
        conditions.push(`a.status = $${idx++}`);
        params.push(status);
    }
    if (startDate && endDate) {
        conditions.push(`a.attendance_date BETWEEN $${idx++} AND $${idx++}`);
        params.push(startDate, endDate);
    }

    const whereClause = conditions.join(" AND ");

    try {
        const [summaryRes, countRes, listRes] = await Promise.all([
            pool.query(
                `SELECT
                    COUNT(*)::int AS total,
                    COALESCE(SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END), 0)::int AS present,
                    COALESCE(SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END), 0)::int AS absent
                 FROM attendance a
                 WHERE ${whereClause}`,
                params
            ),
            pool.query(
                `SELECT COUNT(*)::int AS count FROM attendance a WHERE ${whereClause}`,
                params
            ),
            pool.query(
                `SELECT a.id, a.attendance_date, a.status,
                        COALESCE(NULLIF(a.subject, ''), 'General') AS subject,
                        a.class_name, a.section, f.name AS faculty_name
                 FROM attendance a
                 LEFT JOIN users f ON f.id = a.faculty_id
                 WHERE ${whereClause}
                 ORDER BY a.attendance_date DESC, a.id DESC
                 LIMIT $${idx++} OFFSET $${idx++}`,
                [...params, limit, offset]
            )
        ]);

        const sum = summaryRes.rows[0] || { total: 0, present: 0, absent: 0 };
        const totalRecords = countRes.rows[0]?.count || 0;

        return res.json({
            records: listRes.rows.map((r) => ({
                id: r.id,
                date: String(r.attendance_date).slice(0, 10),
                subject: r.subject,
                status: r.status,
                class_name: r.class_name,
                section: r.section,
                faculty_name: r.faculty_name || "Faculty"
            })),
            summary: {
                present: sum.present,
                absent: sum.absent,
                total: sum.total,
                percentage: sum.total === 0 ? 0 : Math.round((sum.present / sum.total) * 100)
            },
            pagination: {
                page,
                limit,
                totalRecords,
                totalPages: Math.max(1, Math.ceil(totalRecords / limit))
            }
        });
    } catch (err) {
        console.error("Student attendance history error:", err);
        return res.status(500).json({ error: "Failed to load attendance history." });
    }
});

module.exports = router;
