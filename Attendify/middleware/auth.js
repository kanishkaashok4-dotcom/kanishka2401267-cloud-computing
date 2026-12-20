const jwt = require("jsonwebtoken");
const pool = require("../db/pool");

const JWT_SECRET = process.env.JWT_SECRET || "attendify_dev_secret_change_in_production";

function getAuthorizedSections(user) {
    const sections = [];
    const seen = new Set();

    const addSection = (className, section) => {
        if (!className || !section) return;
        const c = String(className).trim();
        const s = String(section).trim();
        const key = `${c.toUpperCase()}::${s.toUpperCase()}`;
        if (!seen.has(key)) {
            seen.add(key);
            sections.push({ class_name: c, section: s });
        }
    };

    if (user.assigned_sections) {
        try {
            const parsed =
                typeof user.assigned_sections === "string"
                    ? JSON.parse(user.assigned_sections)
                    : user.assigned_sections;
            if (Array.isArray(parsed)) {
                parsed.forEach((item) => addSection(item.class_name, item.section));
            }
        } catch (_err) {
            // Ignore malformed JSON and fall back to primary class_name/section
        }
    }

    addSection(user.class_name, user.section);
    return sections;
}

function isSectionAuthorized(user, className, section) {
    const targetClass = String(className || "").trim().toUpperCase();
    const targetSection = String(section || "").trim().toUpperCase();
    if (!targetClass || !targetSection) return false;

    const authorized = getAuthorizedSections(user);
    return authorized.some(
        (item) =>
            item.class_name.toUpperCase() === targetClass &&
            item.section.toUpperCase() === targetSection
    );
}

function buildSectionScopeSql(sections, tableAlias = "u") {
    if (!sections || sections.length === 0) {
        return { clause: "1 = 0", params: [] };
    }
    const conditions = sections.map(
        () => `(UPPER(${tableAlias}.class_name) = UPPER(?) AND UPPER(${tableAlias}.section) = UPPER(?))`
    );
    const params = [];
    sections.forEach((s) => {
        params.push(s.class_name, s.section);
    });
    return { clause: `(${conditions.join(" OR ")})`, params };
}

async function authenticate(req, res, next) {
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

    if (!token) {
        return res.status(401).json({ error: "Authentication required. Please log in." });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const [rows] = await pool.query(
            `SELECT id, name, email, role, register_number, class_name, section, assigned_sections, profile_image
             FROM users
             WHERE id = ?`,
            [decoded.userId]
        );

        if (rows.length === 0) {
            return res.status(401).json({ error: "User account not found." });
        }

        const user = rows[0];
        user.authorized_sections = user.role === "faculty" ? getAuthorizedSections(user) : [];
        req.user = user;
        next();
    } catch (err) {
        if (err.name === "TokenExpiredError" || err.name === "JsonWebTokenError") {
            return res.status(401).json({ error: "Session expired or invalid. Please log in again." });
        }
        console.error("Auth middleware error:", err);
        return res.status(500).json({ error: "Internal authentication error." });
    }
}

function requireRole(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user || !allowedRoles.includes(req.user.role)) {
            return res.status(403).json({
                error: "Access denied. You are not authorized to perform this action."
            });
        }
        next();
    };
}

module.exports = {
    JWT_SECRET,
    authenticate,
    requireRole,
    getAuthorizedSections,
    isSectionAuthorized,
    buildSectionScopeSql
};
