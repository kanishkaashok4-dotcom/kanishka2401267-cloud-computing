const express = require("express");
const pool = require("../db/pool");
const { authenticate, requireRole } = require("../middleware/auth");
const {
    getTodayDateStr,
    isValidDateStr,
    isFutureDate,
    getDateRange
} = require("../utils/validators");

const router = express.Router();

// Strictly admin only: faculty cannot access any /api/admin/* route
router.use(authenticate, requireRole("admin"));

// GET /api/admin/users
router.get("/users", async (_req, res) => {
    try {
        const [rows] = await pool.query(
            `SELECT id, name, email, role, register_number, class_name, section, created_at
             FROM users
             ORDER BY role ASC, name ASC`
        );
        return res.json({ users: rows });
    } catch (err) {
        console.error("Admin users error:", err);
        return res.status(500).json({ error: "Failed to load registered users." });
    }
});

// GET /api/admin/students
router.get("/students", async (_req, res) => {
    try {
        const [rows] = await pool.query(
            `SELECT id, name, email, register_number, class_name, section
             FROM users
             WHERE role = 'student'
             ORDER BY class_name ASC, section ASC, name ASC`
        );
        return res.json({ students: rows });
    } catch (err) {
        console.error("Admin students error:", err);
        return res.status(500).json({ error: "Failed to load students." });
    }
});

// GET /api/admin/attendance/weekly?studentId=...
router.get("/attendance/weekly", async (req, res) => {
    const studentId = Number(req.query.studentId);
    if (!Number.isInteger(studentId) || studentId <= 0) {
        return res.status(400).json({ error: "Valid studentId is required." });
    }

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
             WHERE student_id = ? AND attendance_date BETWEEN ? AND ?`,
            [studentId, weekDates[0].date, weekDates[4].date]
        );

        const byDate = new Map(rows.map((r) => [r.attendance_date, r.status]));
        let present = 0;
        let absent = 0;

        const records = weekDates.map((item) => {
            const status = byDate.get(item.date) || "Not Marked";
            if (status === "Present") present += 1;
            if (status === "Absent") absent += 1;
            return { day: item.day, date: item.date, status };
        });

        const total = present + absent;
        const percentage = total === 0 ? 0 : Math.round((present / total) * 100);
        return res.json({ records, summary: { present, absent, percentage } });
    } catch (err) {
        console.error("Admin weekly attendance error:", err);
        return res.status(500).json({ error: "Failed to load weekly attendance." });
    }
});

// POST /api/admin/attendance
router.post("/attendance", async (req, res) => {
    const studentId = Number(req.body.studentId);
    const date = typeof req.body.date === "string" ? req.body.date.trim() : "";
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
        const [students] = await pool.query(
            "SELECT id, class_name, section FROM users WHERE id = ? AND role = 'student' LIMIT 1",
            [studentId]
        );
        if (students.length === 0) {
            return res.status(404).json({ error: "Student not found." });
        }

        const student = students[0];
        await pool.query(
            `INSERT INTO attendance (student_id, faculty_id, class_name, section, attendance_date, status)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE status = VALUES(status), faculty_id = VALUES(faculty_id)`,
            [
                student.id,
                req.user.id,
                student.class_name || "",
                student.section || "",
                date,
                status
            ]
        );

        return res.json({ message: "Attendance saved successfully!" });
    } catch (err) {
        console.error("Admin save attendance error:", err);
        return res.status(500).json({ error: "Failed to save attendance." });
    }
});

module.exports = router;
