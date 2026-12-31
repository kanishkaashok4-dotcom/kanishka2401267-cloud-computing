require("dotenv").config();

const express = require("express");
const path = require("path");
const { Pool } = require("@neondatabase/serverless");
const bcrypt = require("bcrypt");
const session = require("express-session");

const app = express();


if (!process.env.DATABASE_URL) {
    console.error("Missing DATABASE_URL in .env");
    process.exit(1);
}

if (!process.env.SESSION_SECRET) {
    console.error("Missing SESSION_SECRET in .env");
    process.exit(1);
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL
});

pool.on("error", (err) => {
    console.error("Neon database error:", err.message);
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: false
    }
}));

// Serve only public frontend files explicitly so Vercel bundles them reliably
// (do not expose .env, server.js, schema.sql, etc.)
app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/index.html", (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/login.html", (req, res) => {
    res.sendFile(path.join(__dirname, "login.html"));
});

app.get("/resume.html", (req, res) => {
    res.sendFile(path.join(__dirname, "resume.html"));
});

app.get("/pages.css", (req, res) => {
    res.type("text/css").sendFile(path.join(__dirname, "pages.css"));
});

app.get("/style.css", (req, res) => {
    res.type("text/css").sendFile(path.join(__dirname, "style.css"));
});

app.get("/log.js", (req, res) => {
    res.type("application/javascript").sendFile(path.join(__dirname, "log.js"));
});

app.get("/script.js", (req, res) => {
    res.type("application/javascript").sendFile(path.join(__dirname, "script.js"));
});


// HEALTH CHECK

app.get("/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");
        res.json({ success: true, database: "Neon PostgreSQL connected" });
    } catch (error) {
        console.error("Health check failed:", error.message);
        res.status(500).json({ success: false, message: "Database connection failed!" });
    }
});


// LOGIN / REGISTER

app.post("/login", async (req, res) => {
    const email = (req.body.email || "").trim().toLowerCase();
    const password = req.body.password || "";

    if (!email || !password) {
        return res.status(400).json({
            success: false,
            message: "Email and password are required!"
        });
    }

    try {
        const { rows: users } = await pool.query(
            "SELECT id, email, password FROM users WHERE email = $1",
            [email]
        );

        let userId;

        if (users.length === 0) {
            const hashedPassword = await bcrypt.hash(password, 10);

            const { rows } = await pool.query(
                "INSERT INTO users (email, password) VALUES ($1, $2) RETURNING id",
                [email, hashedPassword]
            );

            userId = rows[0].id;
        } else {
            const match = await bcrypt.compare(password, users[0].password);

            if (!match) {
                return res.status(401).json({
                    success: false,
                    message: "Incorrect password!"
                });
            }

            userId = users[0].id;
        }

        req.session.userId = userId;

        res.json({
            success: true,
            message: "Login successful!"
        });
    } catch (error) {
        console.error("Login error:", error);

        res.status(500).json({
            success: false,
            message: "Login failed!"
        });
    }
});


// LOGOUT

app.post("/logout", (req, res) => {
    req.session.destroy((err) => {
        if (err) {
            return res.status(500).json({
                success: false,
                message: "Logout failed!"
            });
        }

        res.json({
            success: true,
            message: "Logged out successfully!"
        });
    });
});


// SAVE RESUME

app.post("/save-resume", async (req, res) => {
    if (!req.session.userId) {
        return res.status(401).json({
            success: false,
            message: "Please login first!"
        });
    }

    const {
        name = "",
        email = "",
        phone = "",
        address = "",
        objective = "",
        degree = "",
        college = "",
        year = "",
        cgpa = "",
        skills = "",
        projects = [],
        certificates = []
    } = req.body;

    const projectList = Array.isArray(projects) ? projects : [];
    const certificateList = Array.isArray(certificates) ? certificates : [];

    let client;

    try {
        client = await pool.connect();

        await client.query("BEGIN");

        // SAVE PERSONAL AND EDUCATION DETAILS
        const { rows } = await client.query(
            `INSERT INTO resumes
            (user_id, full_name, email, phone, address,
             objective, degree, college, passing_year, cgpa, skills)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            RETURNING id`,
            [
                req.session.userId,
                name,
                email,
                phone,
                address,
                objective,
                degree,
                college,
                year,
                cgpa,
                skills
            ]
        );

        const resumeId = rows[0].id;

        // SAVE MULTIPLE PROJECTS
        for (const project of projectList) {
            await client.query(
                `INSERT INTO projects
                (resume_id, project_title, project_description)
                VALUES ($1, $2, $3)`,
                [
                    resumeId,
                    project.title || "",
                    project.description || ""
                ]
            );
        }

        // SAVE MULTIPLE CERTIFICATES
        for (const certificate of certificateList) {
            await client.query(
                `INSERT INTO certifications
                (resume_id, certificate_name, platform, year)
                VALUES ($1, $2, $3, $4)`,
                [
                    resumeId,
                    certificate.name || "",
                    certificate.platform || "",
                    certificate.year || ""
                ]
            );
        }

        await client.query("COMMIT");

        res.json({
            success: true,
            message: "Resume saved successfully!",
            resumeId: resumeId
        });
    } catch (error) {
        if (client) {
            await client.query("ROLLBACK");
        }

        console.error("Save resume error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to save resume!"
        });
    } finally {
        if (client) {
            client.release();
        }
    }
});


// GET LATEST SAVED RESUME FOR LOGGED-IN USER

app.get("/my-resume", async (req, res) => {
    if (!req.session.userId) {
        return res.status(401).json({
            success: false,
            message: "Please login first!"
        });
    }

    try {
        const { rows: resumes } = await pool.query(
            `SELECT id, full_name, email, phone, address, objective,
                    degree, college, passing_year, cgpa, skills, created_at
             FROM resumes
             WHERE user_id = $1
             ORDER BY created_at DESC, id DESC
             LIMIT 1`,
            [req.session.userId]
        );

        if (resumes.length === 0) {
            return res.json({ success: true, resume: null });
        }

        const resume = resumes[0];

        const { rows: projects } = await pool.query(
            `SELECT project_title AS title, project_description AS description
             FROM projects
             WHERE resume_id = $1
             ORDER BY id ASC`,
            [resume.id]
        );

        const { rows: certificates } = await pool.query(
            `SELECT certificate_name AS name, platform, year
             FROM certifications
             WHERE resume_id = $1
             ORDER BY id ASC`,
            [resume.id]
        );

        res.json({
            success: true,
            resume: {
                id: resume.id,
                name: resume.full_name,
                email: resume.email,
                phone: resume.phone,
                address: resume.address,
                objective: resume.objective,
                degree: resume.degree,
                college: resume.college,
                year: resume.passing_year,
                cgpa: resume.cgpa,
                skills: resume.skills,
                projects,
                certificates
            }
        });
    } catch (error) {
        console.error("Fetch resume error:", error);

        res.status(500).json({
            success: false,
            message: "Unable to fetch resume!"
        });
    }
});


const PORT = process.env.PORT || 3000;

if (!process.env.VERCEL) {
    pool.query("SELECT 1")
        .then(() => {
            console.log("Neon PostgreSQL Connected Successfully!");
        })
        .catch((err) => {
            console.error("Neon PostgreSQL connection failed:", err.message);
        })
        .finally(() => {
            app.listen(PORT, () => {
                console.log(`Server running at http://localhost:${PORT}`);
            });
        });
}

module.exports = app;
