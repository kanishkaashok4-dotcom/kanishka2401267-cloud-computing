const jwt = require("jsonwebtoken");
const pool = require("../db/pool");

const JWT_SECRET = process.env.JWT_SECRET || "attendify_dev_secret_change_in_production";

function getAuthorizedSections(user) {
    const sections = [];
    const seen = new Set();

    const addSection = (className, section, subject = "General") => {
        if (!className || !section) return;
        const c = String(className).trim();
        const s = String(section).trim();
        const subj = String(subject || "General").trim() || "General";
        const key = `${c.toUpperCase()}::${s.toUpperCase()}::${subj.toUpperCase()}`;
        if (!seen.has(key)) {
            seen.add(key);
            sections.push({ class_name: c, section: s, subject: subj });
        }
    };

    if (user.assigned_sections) {
        try {
            const parsed =
                typeof user.assigned_sections === "string"
                    ? JSON.parse(user.assigned_sections)
                    : user.assigned_sections;
            if (Array.isArray(parsed)) {
                parsed.forEach((item) => addSection(item.class_name, item.section, item.subject));
            }
        } catch (_err) {
            // Ignore malformed JSON and fall back to primary class_name/section
        }
    }

    if (user.class_name && user.section && sections.length === 0) {
        addSection(user.class_name, user.section, "General");
    }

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

function buildSectionScopeSql(sections, tableAlias = "u", startIndex = 1) {
    if (!sections || sections.length === 0) {
        return { clause: "1 = 0", params: [], nextIndex: startIndex };
    }
    const uniquePairs = [];
    const seen = new Set();
    for (const s of sections) {
        const key = `${s.class_name.toUpperCase()}::${s.section.toUpperCase()}`;
        if (!seen.has(key)) {
            seen.add(key);
            uniquePairs.push(s);
        }
    }

    let idx = startIndex;
    const params = [];
    const conditions = uniquePairs.map((s) => {
        const p1 = `$${idx++}`;
        const p2 = `$${idx++}`;
        params.push(s.class_name, s.section);
        return `(UPPER(${tableAlias}.class_name) = UPPER(${p1}) AND UPPER(${tableAlias}.section) = UPPER(${p2}))`;
    });
    return { clause: `(${conditions.join(" OR ")})`, params, nextIndex: idx };
}

async function authenticate(req, res, next) {
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

    if (!token) {
        return res.status(401).json({ error: "Authentication required. Please log in." });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const { rows } = await pool.query(
            `SELECT id, name, email, role, register_number, department, class_name, section, assigned_sections, profile_image
             FROM users
             WHERE id = $1`,
            [decoded.userId]
        );

        if (rows.length === 0) {
            return res.status(401).json({ error: "User account not found." });
        }

        const user = rows[0];
        if (user.role === "faculty") {
            // Merge any classes table assignments with user.assigned_sections
            let classRows = [];
            try {
                const resClasses = await pool.query(
                    `SELECT class_name, section, subject FROM classes WHERE faculty_id = $1`,
                    [user.id]
                );
                classRows = resClasses.rows;
            } catch (_err) {
                // classes table might not exist in minimal unit test mocks
            }
            const base = getAuthorizedSections(user);
            const seen = new Set(base.map((b) => `${b.class_name.toUpperCase()}::${b.section.toUpperCase()}::${b.subject.toUpperCase()}`));
            for (const c of classRows) {
                const key = `${c.class_name.toUpperCase()}::${c.section.toUpperCase()}::${(c.subject || "General").toUpperCase()}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    base.push({ class_name: c.class_name, section: c.section, subject: c.subject || "General" });
                }
            }
            user.authorized_sections = base;
            user.assigned_sections = base;
        } else {
            user.authorized_sections = [];
        }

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
