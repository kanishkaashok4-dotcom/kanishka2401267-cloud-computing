const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const pool = require("./pool");

async function hasColumn(client, tableName, columnName) {
    const { rows } = await client.query(
        `SELECT 1
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = $1
           AND column_name = $2
         LIMIT 1`,
        [tableName, columnName]
    );
    return rows.length > 0;
}

async function ensureSchemaCompatibility(client) {
    const columnAlterations = [
        { table: "users", column: "password_hash", ddl: "ADD COLUMN password_hash VARCHAR(255) NULL" },
        { table: "users", column: "register_number", ddl: "ADD COLUMN register_number VARCHAR(50) NULL UNIQUE" },
        { table: "users", column: "department", ddl: "ADD COLUMN department VARCHAR(80) NULL" },
        { table: "users", column: "class_name", ddl: "ADD COLUMN class_name VARCHAR(50) NULL" },
        { table: "users", column: "section", ddl: "ADD COLUMN section VARCHAR(20) NULL" },
        { table: "users", column: "assigned_sections", ddl: "ADD COLUMN assigned_sections JSONB NULL" },
        { table: "users", column: "profile_image", ddl: "ADD COLUMN profile_image TEXT NULL" },
        { table: "login", column: "login_time", ddl: "ADD COLUMN login_time TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP" },
        { table: "login", column: "ip_address", ddl: "ADD COLUMN ip_address VARCHAR(45) NULL" },
        { table: "login", column: "user_agent", ddl: "ADD COLUMN user_agent VARCHAR(255) NULL" },
        { table: "attendance", column: "faculty_id", ddl: "ADD COLUMN faculty_id INT NULL REFERENCES users(id) ON DELETE SET NULL" },
        { table: "attendance", column: "class_name", ddl: "ADD COLUMN class_name VARCHAR(50) NOT NULL DEFAULT ''" },
        { table: "attendance", column: "section", ddl: "ADD COLUMN section VARCHAR(20) NOT NULL DEFAULT ''" },
        { table: "attendance", column: "subject", ddl: "ADD COLUMN subject VARCHAR(100) NOT NULL DEFAULT 'General'" }
    ];

    for (const item of columnAlterations) {
        if (!(await hasColumn(client, item.table, item.column))) {
            await client.query(`ALTER TABLE ${item.table} ${item.ddl}`);
        }
    }

    // Safely migrate legacy single-date unique constraint to (student_id, attendance_date, subject)
    const { rows: oldConstraint } = await client.query(
        `SELECT 1
         FROM pg_constraint c
         INNER JOIN pg_class t ON t.oid = c.conrelid
         WHERE t.relname = 'attendance'
           AND c.conname = 'uq_student_attendance_date'
         LIMIT 1`
    );
    if (oldConstraint.length > 0) {
        await client.query(`ALTER TABLE attendance DROP CONSTRAINT uq_student_attendance_date`);
    }

    const { rows: newConstraint } = await client.query(
        `SELECT 1
         FROM pg_constraint c
         INNER JOIN pg_class t ON t.oid = c.conrelid
         WHERE t.relname = 'attendance'
           AND c.conname = 'uq_student_attendance_date_subject'
         LIMIT 1`
    );
    if (newConstraint.length === 0) {
        await client.query(
            `ALTER TABLE attendance
             ADD CONSTRAINT uq_student_attendance_date_subject UNIQUE (student_id, attendance_date, subject)`
        );
    }
}

async function initDb() {
    if (!process.env.DATABASE_URL || !process.env.DATABASE_URL.trim()) {
        throw new Error(
            "DATABASE_URL is not set. Add your Neon PostgreSQL connection URL to .env before running init-db."
        );
    }

    const schemaPath = path.join(__dirname, "..", "schema.sql");
    const schemaSql = fs.readFileSync(schemaPath, "utf8");
    const client = await pool.connect();

    try {
        await client.query(schemaSql);
        await ensureSchemaCompatibility(client);
        console.log("PostgreSQL database verified and initialized successfully (no existing data overwritten).");
    } finally {
        client.release();
        await pool.end();
    }
}

if (require.main === module) {
    initDb().catch((err) => {
        console.error("Failed to initialize PostgreSQL database:", err.message || err.code || err);
        process.exit(1);
    });
}

module.exports = { initDb, ensureSchemaCompatibility };
