
const express = require("express");
const pool = require("../db/pool");
const { authenticate, requireRole } = require("../middleware/auth");
const { getTodayDateStr, getDateRange } = require("../utils/validators");

const router = express.Router();

router.use(authenticate, requireRole("student"));

// GET /api/student/weekly
router.get("/weekly", async (req, res) => {
    const today = getTodayDateStr();
    const { startDate } = getDateRange("weekly", today);

    const [year, month, day] = startDate.split("-").map(Number);
    const monday = new Date(year, month - 1, day);
    const weekDates = [];

    for (let i = 0; i < 5; i++) {
        const dt = new Date(monday);
        dt.setDate(monday.getDate() + i);

        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, "0");
        const d = String(dt.getDate()).padStart(2, "0");

        weekDates.push({
            date: `${y}-${m}-${d}`,
            day: dt.toLocaleDateString("en-US", { weekday: "long" })
        });
    }

    try {
        const [rows] = await pool.query(
            `SELECT attendance_date, status
             FROM attendance
             WHERE student_id = ?
               AND attendance_date BETWEEN ? AND ?
             ORDER BY attendance_date`,
            [req.user.id, weekDates[0].date, weekDates[4].date]
        );

        const byDate = new Map(
            rows.map(r => [
                new Date(r.attendance_date).toISOString().slice(0, 10),
                r.status
            ])
        );

        let present = 0;
        let absent = 0;

        const records = weekDates.map(item => {
            const status = byDate.get(item.date) || "Not Marked";

            if (status === "Present") present++;
            if (status === "Absent") absent++;

            return { ...item, status };
        });

        const total = present + absent;
        const percentage = total === 0
            ? 0
            : Math.round((present / total) * 100);

        return res.json({
            records,
            summary: { present, absent, total, percentage }
        });

    } catch (err) {
        console.error("Student weekly attendance error:", err);
        return res.status(500).json({
            error: "Failed to load weekly attendance."
        });
    }
});

// GET /api/student/attendance
router.get("/attendance", async (req, res) => {
    try {
        const [rows] = await pool.query(
            `SELECT attendance_date, status
             FROM attendance
             WHERE student_id = ?
             ORDER BY attendance_date DESC`,
            [req.user.id]
        );

        const present = rows.filter(r => r.status === "Present").length;
        const absent = rows.filter(r => r.status === "Absent").length;
        const total = present + absent;

        return res.json({
            records: rows.map(r => ({
                date: new Date(r.attendance_date).toISOString().slice(0, 10),
                status: r.status
            })),
            summary: {
                present,
                absent,
                total,
                percentage: total === 0
                    ? 0
                    : Math.round((present / total) * 100)
            }
        });

    } catch (err) {
        console.error("Student attendance history error:", err);
        return res.status(500).json({
            error: "Failed to load attendance history."
        });
    }
});

module.exports = router;
