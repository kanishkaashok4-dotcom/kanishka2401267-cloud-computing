const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

async function hasColumn(conn, dbName, tableName, columnName) {
    const [rows] = await conn.query(
        `SELECT COUNT(*) AS cnt
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
        [dbName, tableName, columnName]
    );
    return rows[0].cnt > 0;
}

async function hasIndex(conn, dbName, tableName, indexName) {
    const [rows] = await conn.query(
        `SELECT COUNT(*) AS cnt
         FROM INFORMATION_SCHEMA.STATISTICS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ?`,
        [dbName, tableName, indexName]
    );
    return rows[0].cnt > 0;
}

async function ensureSchemaCompatibility(conn, dbName) {
    const columnAlterations = [
        {
            table: "users",
            column: "password_hash",
            ddl: "ADD COLUMN password_hash VARCHAR(255) NULL AFTER email"
        },
        {
            table: "users",
            column: "register_number",
            ddl: "ADD COLUMN register_number VARCHAR(50) NULL UNIQUE AFTER role"
        },
        {
            table: "users",
            column: "class_name",
            ddl: "ADD COLUMN class_name VARCHAR(50) NULL AFTER register_number"
        },
        {
            table: "users",
            column: "section",
            ddl: "ADD COLUMN section VARCHAR(20) NULL AFTER class_name"
        },
        {
            table: "users",
            column: "assigned_sections",
            ddl: "ADD COLUMN assigned_sections JSON NULL AFTER section"
        },
        {
            table: "users",
            column: "profile_image",
            ddl: "ADD COLUMN profile_image LONGTEXT NULL AFTER assigned_sections"
        },
        {
            table: "login",
            column: "login_time",
            ddl: "ADD COLUMN login_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP AFTER role"
        },
        {
            table: "login",
            column: "ip_address",
            ddl: "ADD COLUMN ip_address VARCHAR(45) NULL AFTER login_time"
        },
        {
            table: "login",
            column: "user_agent",
            ddl: "ADD COLUMN user_agent VARCHAR(255) NULL AFTER ip_address"
        },
        {
            table: "attendance",
            column: "faculty_id",
            ddl: "ADD COLUMN faculty_id INT NULL AFTER student_id"
        },
        {
            table: "attendance",
            column: "class_name",
            ddl: "ADD COLUMN class_name VARCHAR(50) NOT NULL DEFAULT '' AFTER faculty_id"
        },
        {
            table: "attendance",
            column: "section",
            ddl: "ADD COLUMN section VARCHAR(20) NOT NULL DEFAULT '' AFTER class_name"
        }
    ];

    for (const item of columnAlterations) {
        if (!(await hasColumn(conn, dbName, item.table, item.column))) {
            await conn.query(`ALTER TABLE ${item.table} ${item.ddl}`);
        }
    }

    // Ensure login table supports multiple login history entries per user
    if (!(await hasIndex(conn, dbName, "login", "idx_login_user_time"))) {
        await conn.query("ALTER TABLE login ADD INDEX idx_login_user_time (user_id, login_time)");
    }

    const [uniqueLoginIndexes] = await conn.query(
        `SELECT DISTINCT INDEX_NAME
         FROM INFORMATION_SCHEMA.STATISTICS
         WHERE TABLE_SCHEMA = ?
           AND TABLE_NAME = 'login'
           AND NON_UNIQUE = 0
           AND INDEX_NAME <> 'PRIMARY'`,
        [dbName]
    );
    for (const idx of uniqueLoginIndexes) {
        await conn.query(`ALTER TABLE login DROP INDEX \`${idx.INDEX_NAME}\``);
    }

    // If an older login table had password_hash NOT NULL, make it nullable and backfill users.password_hash
    if (await hasColumn(conn, dbName, "login", "password_hash")) {
        await conn.query("ALTER TABLE login MODIFY COLUMN password_hash VARCHAR(255) NULL");
        await conn.query(
            `UPDATE users u
             INNER JOIN login l ON l.user_id = u.id
             SET u.password_hash = l.password_hash
             WHERE (u.password_hash IS NULL OR u.password_hash = '')
               AND l.password_hash IS NOT NULL`
        );
    }

    if (!(await hasIndex(conn, dbName, "attendance", "uq_student_attendance_date"))) {
        await conn.query(
            "ALTER TABLE attendance ADD UNIQUE KEY uq_student_attendance_date (student_id, attendance_date)"
        );
    }
}

async function initDb() {
    const dbName = process.env.DB_NAME || "attendify";
    const schemaPath = path.join(__dirname, "..", "schema.sql");
    const schemaSql = fs.readFileSync(schemaPath, "utf8");

    const conn = await mysql.createConnection({
        host: process.env.DB_HOST || "localhost",
        port: Number(process.env.DB_PORT) || 3306,
        user: process.env.DB_USER || "root",
        password: process.env.DB_PASSWORD || "",
        multipleStatements: true
    });

    try {
        await conn.query(schemaSql);
        await conn.query(`USE \`${dbName}\``);
        await ensureSchemaCompatibility(conn, dbName);
        console.log("MySQL database verified and initialized successfully (no existing data overwritten).");
    } finally {
        await conn.end();
    }
}

if (require.main === module) {
    initDb().catch((err) => {
        console.error("Failed to initialize database:", err.message || err.code || err);
        process.exit(1);
    });
}

module.exports = { initDb };
