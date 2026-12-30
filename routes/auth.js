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
        department: row.department || null,
        class_name: row.class_name || null,
        section: row.section || null,
        authorized_sections: row.role === "faculty" ? getAuthorizedSections(row) : [],
        profile_image: row.profile_image || null,
        created_at: row.created_at || null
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
        return res.status(400).json({ error: "Please enter a valid full name (at least 2 characters)." });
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
    if (role === "student" && (!className || !section)) {
        return res.status(400).json({ error: "Students must provide both class and section." });
    }

    const assignedSections =
        role === "faculty" && className && section
            ? JSON.stringify([{ class_name: className, section, subject }])
            : null;

    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const { rows: existingEmail } = await client.query(
            "SELECT id FROM users WHERE email = $1 LIMIT 1",
            [email]
        );
        if (existingEmail.length > 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: "This email is already registered!" });
        }

        if (role === "student" && registerNumber) {
            const { rows: existingReg } = await client.query(
                "SELECT id FROM users WHERE register_number = $1 LIMIT 1",
                [registerNumber]
            );
            if (existingReg.length > 0) {
                await client.query("ROLLBACK");
                return res.status(409).json({ error: "This register number is already registered!" });
            }
        }

        const passwordHash = await bcrypt.hash(password, 10);

        const { rows: insertedRows } = await client.query(
            `INSERT INTO users (name, email, password_hash, role, register_number, department, class_name, section, assigned_sections)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING id`,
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

        const userId = insertedRows[0].id;

        if (role === "faculty" && className && section) {
            try {
                await client.query(
                    `INSERT INTO classes (class_name, section, subject, faculty_id)
                     VALUES ($1, $2, $3, $4)
                     ON CONFLICT (class_name, section, subject)
                     DO UPDATE SET faculty_id = COALESCE(classes.faculty_id, EXCLUDED.faculty_id)`,
                    [className, section, subject, userId]
                );
            } catch (_err) {
                // Ignore if classes table isn't present in minimal mock environments
            }
        }

        await client.query("COMMIT");
        return res.status(201).json({
            message: "Account created successfully! You can now sign in.",
            userId
        });
    } catch (err) {
        await client.query("ROLLBACK");
        if (err.code === "23505") {
            return res.status(409).json({ error: "This email or register number is already registered!" });
        }
        console.error("Signup error:", err);
        return res.status(500).json({ error: "Unable to create account due to a database error." });
    } finally {
        client.release();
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
        const { rows } = await pool.query(
            `SELECT id, name, email, password_hash, role, register_number, department, class_name, section,
                    assigned_sections, profile_image, created_at
             FROM users
             WHERE email = $1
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
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP, $4, $5)`,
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
    const department =
        typeof req.body.department === "string" ? req.body.department.trim() || null : req.user.department;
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

    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        const { rows: dup } = await client.query(
            "SELECT id FROM users WHERE email = $1 AND id <> $2 LIMIT 1",
            [email, req.user.id]
        );
        if (dup.length > 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: "This email is already registered." });
        }

        const { rows: updated } = await client.query(
            `UPDATE users
             SET name = $1, email = $2, department = $3, profile_image = $4, updated_at = CURRENT_TIMESTAMP
             WHERE id = $5
             RETURNING id, name, email, role, register_number, department, class_name, section, assigned_sections, profile_image, created_at`,
            [name, email, department, profileImage, req.user.id]
        );

        await client.query("COMMIT");
        return res.json({
            message: "Profile updated successfully!",
            user: serializeUser(updated[0])
        });
    } catch (err) {
        await client.query("ROLLBACK");
        if (err.code === "23505") {
            return res.status(409).json({ error: "This email is already registered." });
        }
        console.error("Update profile error:", err);
        return res.status(500).json({ error: "Unable to update profile." });
    } finally {
        client.release();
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
        const { rows } = await pool.query(
            "SELECT password_hash FROM users WHERE id = $1 LIMIT 1",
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
        await pool.query(
            "UPDATE users SET password_hash = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2",
            [newHash, req.user.id]
        );

        return res.json({ message: "Password updated successfully!" });
    } catch (err) {
        console.error("Password update error:", err);
        return res.status(500).json({ error: "Unable to update password." });
    }
});

module.exports = router;
