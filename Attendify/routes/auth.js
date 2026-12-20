const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const pool = require("../db/pool");
const { authenticate, JWT_SECRET, getAuthorizedSections } = require("../middleware/auth");
const { isValidEmail } = require("../utils/validators");

const router = express.Router();

function serializeUser(row) {
    return {
        id: row.id,
        name: row.name,
        email: row.email,
        role: row.role,
        register_number: row.register_number || null,
        class_name: row.class_name || null,
        section: row.section || null,
        authorized_sections: row.role === "faculty" ? getAuthorizedSections(row) : [],
        profile_image: row.profile_image || null
    };
}

// POST /api/auth/signup
router.post("/signup", async (req, res) => {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";
    const role = typeof req.body.role === "string" ? req.body.role.trim().toLowerCase() : "";
    const registerNumber =
        typeof req.body.registerNumber === "string" && req.body.registerNumber.trim()
            ? req.body.registerNumber.trim().toUpperCase()
            : null;
    const className =
        typeof req.body.className === "string" && req.body.className.trim()
            ? req.body.className.trim().toUpperCase()
            : null;
    const section =
        typeof req.body.section === "string" && req.body.section.trim()
            ? req.body.section.trim().toUpperCase()
            : null;

    if (!name || name.length < 2) {
        return res.status(400).json({ error: "Please enter a valid full name." });
    }
    if (!isValidEmail(email)) {
        return res.status(400).json({ error: "Please enter a valid email address." });
    }
    if (password.length < 6) {
        return res.status(400).json({ error: "Password must be at least 6 characters long." });
    }
    if (!["student", "faculty", "admin"].includes(role)) {
        return res.status(400).json({ error: "Invalid role selected." });
    }

    const assignedSections =
        role === "faculty" && className && section
            ? JSON.stringify([{ class_name: className, section }])
            : null;

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();

        const [existingEmail] = await conn.query(
            "SELECT id FROM users WHERE email = ? LIMIT 1",
            [email]
        );
        if (existingEmail.length > 0) {
            await conn.rollback();
            return res.status(409).json({ error: "This email is already registered!" });
        }

        if (role === "student" && registerNumber) {
            const [existingReg] = await conn.query(
                "SELECT id FROM users WHERE register_number = ? LIMIT 1",
                [registerNumber]
            );
            if (existingReg.length > 0) {
                await conn.rollback();
                return res.status(409).json({ error: "This register number is already registered!" });
            }
        }

        const passwordHash = await bcrypt.hash(password, 10);

        const [userResult] = await conn.query(
            `INSERT INTO users (name, email, password_hash, role, register_number, class_name, section, assigned_sections)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                name,
                email,
                passwordHash,
                role,
                role === "student" ? registerNumber : null,
                role === "admin" ? null : className,
                role === "admin" ? null : section,
                assignedSections
            ]
        );

        await conn.commit();
        return res.status(201).json({
            message: "Account created successfully! Please log in.",
            userId: userResult.insertId
        });
    } catch (err) {
        await conn.rollback();
        if (err.code === "ER_DUP_ENTRY") {
            return res.status(409).json({ error: "This email or register number is already registered!" });
        }
        console.error("Signup error:", err);
        return res.status(500).json({ error: "Unable to create account due to a database error." });
    } finally {
        conn.release();
    }
});

// POST /api/auth/login
router.post("/login", async (req, res) => {
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";
    const role = typeof req.body.role === "string" ? req.body.role.trim().toLowerCase() : "";

    if (!isValidEmail(email) || !password || !["student", "faculty", "admin"].includes(role)) {
        return res.status(400).json({ error: "Please provide a valid email, password, and role." });
    }

    try {
        const [rows] = await pool.query(
            `SELECT id, name, email, password_hash, role, register_number, class_name, section,
                    assigned_sections, profile_image
             FROM users
             WHERE email = ?
             LIMIT 1`,
            [email]
        );

        if (rows.length === 0 || !rows[0].password_hash) {
            return res.status(401).json({ error: "Invalid email, password, or role!" });
        }

        const userRow = rows[0];
        const passwordMatches = await bcrypt.compare(password, userRow.password_hash);
        if (!passwordMatches || userRow.role !== role) {
            return res.status(401).json({ error: "Invalid email, password, or role!" });
        }

        const ipAddress = (req.headers["x-forwarded-for"] || req.ip || "").toString().slice(0, 45) || null;
        const userAgent = (req.headers["user-agent"] || "").toString().slice(0, 255) || null;

        await pool.query(
            `INSERT INTO login (user_id, email, role, login_time, ip_address, user_agent)
             VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, ?)`,
            [userRow.id, userRow.email, userRow.role, ipAddress, userAgent]
        );

        const token = jwt.sign(
            { userId: userRow.id, role: userRow.role },
            JWT_SECRET,
            { expiresIn: "12h" }
        );

        return res.json({
            token,
            user: serializeUser(userRow)
        });
    } catch (err) {
        console.error("Login error:", err);
        return res.status(500).json({ error: "Login failed due to a database error." });
    }
});

// GET /api/auth/me
router.get("/me", authenticate, (req, res) => {
    return res.json({ user: serializeUser(req.user) });
});

// PUT /api/auth/profile
router.put("/profile", authenticate, async (req, res) => {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const profileImage =
        req.body.profileImage === null
            ? null
            : typeof req.body.profileImage === "string"
                ? req.body.profileImage
                : req.user.profile_image;

    if (!name || name.length < 2) {
        return res.status(400).json({ error: "Name must be at least 2 characters." });
    }
    if (!isValidEmail(email)) {
        return res.status(400).json({ error: "Please enter a valid email address." });
    }
    if (profileImage && profileImage.length > 3 * 1024 * 1024) {
        return res.status(400).json({ error: "Profile image is too large." });
    }

    const conn = await pool.getConnection();
    try {
        await conn.beginTransaction();

        const [dup] = await conn.query(
            "SELECT id FROM users WHERE email = ? AND id <> ? LIMIT 1",
            [email, req.user.id]
        );
        if (dup.length > 0) {
            await conn.rollback();
            return res.status(409).json({ error: "This email is already registered." });
        }

        await conn.query(
            "UPDATE users SET name = ?, email = ?, profile_image = ? WHERE id = ?",
            [name, email, profileImage, req.user.id]
        );

        const [updated] = await conn.query(
            `SELECT id, name, email, role, register_number, class_name, section, assigned_sections, profile_image
             FROM users WHERE id = ?`,
            [req.user.id]
        );

        await conn.commit();
        return res.json({
            message: "Profile updated successfully!",
            user: serializeUser(updated[0])
        });
    } catch (err) {
        await conn.rollback();
        if (err.code === "ER_DUP_ENTRY") {
            return res.status(409).json({ error: "This email is already registered." });
        }
        console.error("Update profile error:", err);
        return res.status(500).json({ error: "Unable to update profile." });
    } finally {
        conn.release();
    }
});

// PUT /api/auth/password
router.put("/password", authenticate, async (req, res) => {
    const currentPassword = typeof req.body.currentPassword === "string" ? req.body.currentPassword : "";
    const newPassword = typeof req.body.newPassword === "string" ? req.body.newPassword : "";

    if (!currentPassword || newPassword.length < 6) {
        return res.status(400).json({
            error: "Current password is required and new password must be at least 6 characters."
        });
    }

    try {
        const [rows] = await pool.query(
            "SELECT password_hash FROM users WHERE id = ? LIMIT 1",
            [req.user.id]
        );
        if (rows.length === 0 || !rows[0].password_hash) {
            return res.status(404).json({ error: "User password record not found." });
        }

        const matches = await bcrypt.compare(currentPassword, rows[0].password_hash);
        if (!matches) {
            return res.status(400).json({ error: "Incorrect current password." });
        }

        const newHash = await bcrypt.hash(newPassword, 10);
        await pool.query("UPDATE users SET password_hash = ? WHERE id = ?", [
            newHash,
            req.user.id
        ]);

        return res.json({ message: "Password updated successfully!" });
    } catch (err) {
        console.error("Password update error:", err);
        return res.status(500).json({ error: "Unable to update password." });
    }
});

module.exports = router;
