const path = require("path");
const express = require("express");
const cors = require("cors");

require("dotenv").config();

const pool = require("./db/pool");
const authRoutes = require("./routes/auth");
const facultyRoutes = require("./routes/faculty");
const studentRoutes = require("./routes/student");
const adminRoutes = require("./routes/admin");

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(cors());
app.use(express.json({ limit: "5mb" }));

app.use(express.static(path.join(__dirname, "public")));
app.get("/test-db", async (req, res) => {
    try {
        const result = await pool.query("SELECT NOW()");
        res.json({
            success: true,
            message: "Neon Connected Successfully!",
            time: result.rows[0].now
        });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false });
    }
});

app.get("/api/health", async (_req, res) => {
    try {
        await pool.query("SELECT 1");
        res.json({ status: "ok", database: "connected" });
    } catch (err) {
        console.error("Database health check error:", err.message);
        res.status(500).json({ status: "error", database: "disconnected" });
    }
});

app.use("/api/auth", authRoutes);
app.use("/api/faculty", facultyRoutes);
app.use("/api/student", studentRoutes);
app.use("/api/admin", adminRoutes);

app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found." });
});

app.get("*", (_req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.use((err, _req, res, _next) => {
    console.error("Server error:", err);
    res.status(500).json({ error: "Internal server error" });
});

if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Attendify server running on http://localhost:${PORT}`);
        console.log("PostgreSQL DATABASE_URL configured:", Boolean(process.env.DATABASE_URL));
    });
}


module.exports = app;
