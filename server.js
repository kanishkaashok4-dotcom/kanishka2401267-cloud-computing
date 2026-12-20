
require("dotenv").config();

const express = require("express");
const app = express();

const mysql = require("mysql2");
const bcrypt = require("bcrypt");
const session = require("express-session");

app.use(express.static(__dirname));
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


const db = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    port: 4000,
    database: "resume_builder",
    waitForConnections: true,
    connectionLimit: 10,
    ssl: {
        minVersion: "TLSv1.2",
        rejectUnauthorized: true
    }
});


db.getConnection((err, connection) => {
    if (err) {
        console.log("Database connection failed:", err);
    } else {
        console.log("MySQL Connected Successfully!");
        connection.release();
    }
});


// LOGIN / REGISTER

app.post("/login", async (req, res) => {
    const { email, password } = req.body;

    try {
        const [users] = await db.promise().execute(
            "SELECT * FROM users WHERE email = ?",
            [email]
        );

        let userId;

        if (users.length === 0) {

            const hashedPassword = await bcrypt.hash(password, 10);

            const [result] = await db.promise().execute(
                "INSERT INTO users (email, password) VALUES (?, ?)",
                [email, hashedPassword]
            );

            userId = result.insertId;

        } else {

            const match = await bcrypt.compare(
                password,
                users[0].password
            );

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
        console.log(error);

        res.status(500).json({
            success: false,
            message: "Login failed!"
        });
    }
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
        name,
        email,
        phone,
        address,
        objective,
        degree,
        college,
        year,
        cgpa,
        skills,
        projects,
        certificates
    } = req.body;

    let connection;

    try {

        connection = await db.promise().getConnection();

        await connection.beginTransaction();

        // SAVE PERSONAL AND EDUCATION DETAILS

        const [resumeResult] = await connection.execute(
            `INSERT INTO resumes
            (user_id, full_name, email, phone, address,
             objective, degree, college, passing_year, cgpa, skills)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

        const resumeId = resumeResult.insertId;


        // SAVE MULTIPLE PROJECTS

        for (const project of projects) {

            await connection.execute(
                `INSERT INTO projects
                (resume_id, project_title, project_description)
                VALUES (?, ?, ?)`,
                [
                    resumeId,
                    project.title,
                    project.description
                ]
            );
        }


        // SAVE MULTIPLE CERTIFICATES

        for (const certificate of certificates) {

            await connection.execute(
                `INSERT INTO certifications
                (resume_id, certificate_name, platform, year)
                VALUES (?, ?, ?, ?)`,
                [
                    resumeId,
                    certificate.name,
                    certificate.platform,
                    certificate.year
                ]
            );
        }

        await connection.commit();

        res.json({
            success: true,
            message: "Resume saved successfully!",
            resumeId: resumeId
        });

    } catch (error) {

        if (connection) {
            await connection.rollback();
        }

        console.log(error);

        res.status(500).json({
            success: false,
            message: "Unable to save resume!"
        });

    } finally {

        if (connection) {
            connection.release();
        }
    }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
