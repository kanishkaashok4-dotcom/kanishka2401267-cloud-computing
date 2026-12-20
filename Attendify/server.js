
const path = require("path");
const express = require("express");
const cors = require("cors");

require("dotenv").config();

// Database connection
const pool = require("./db/pool");

// Route files
const authRoutes = require("./routes/auth");
const facultyRoutes = require("./routes/faculty");
const studentRoutes = require("./routes/student");
const adminRoutes = require("./routes/admin");

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// Middleware
app.use(cors());
app.use(express.json({ limit: "5mb" }));

// Frontend files
app.use(express.static(path.join(__dirname, "public")));

// Database health check
app.get("/api/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");

        res.json({
            status: "ok",
            database: "connected"
        });

    } catch (err) {
        console.error("Database error:", err.message);

        res.status(500).json({
            status: "error",
            database: "disconnected"
        });
    }
});

// API routes
app.use("/api/auth", authRoutes);
app.use("/api/faculty", facultyRoutes);
app.use("/api/student", studentRoutes);
app.use("/api/admin", adminRoutes);

// API not found
app.use("/api", (req, res) => {
    res.status(404).json({
        error: "API endpoint not found."
    });
});

// Frontend fallback
app.get("*", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Error handling
app.use((err, req, res, next) => {
    console.error("Server error:", err);

    res.status(500).json({
        error: "Internal server error"
    });
});

// Start server
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`Attendify server running at http://localhost:${PORT}`);
        console.log("Database:", process.env.DB_NAME);
        console.log("MySQL password loaded:", Boolean(process.env.DB_PASSWORD));
    });
}

module.exports = app;
