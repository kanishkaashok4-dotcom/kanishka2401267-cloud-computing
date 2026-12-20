const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const bcrypt = require("bcryptjs");

const {
    isValidEmail,
    isValidDateStr,
    isFutureDate,
    getTodayDateStr,
    getDateRange
} = require("../utils/validators");
const {
    getAuthorizedSections,
    isSectionAuthorized
} = require("../middleware/auth");
const pool = require("../db/pool");

function loadAppWithMockPool(mockQueryFn) {
    pool.query = mockQueryFn;
    pool.getConnection = async () => ({
        beginTransaction: async () => {},
        commit: async () => {},
        rollback: async () => {},
        release: () => {},
        query: mockQueryFn
    });

    return require("../server");
}

function requestJson(server, method, urlPath, { token, body } = {}) {
    return new Promise((resolve, reject) => {
        const addr = server.address();
        const payload = body ? JSON.stringify(body) : null;
        const headers = {
            "Content-Type": "application/json"
        };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (payload) headers["Content-Length"] = Buffer.byteLength(payload);

        const req = http.request(
            {
                hostname: "127.0.0.1",
                port: addr.port,
                path: urlPath,
                method,
                headers
            },
            (res) => {
                let raw = "";
                res.on("data", (chunk) => {
                    raw += chunk;
                });
                res.on("end", () => {
                    let parsed = raw;
                    try {
                        parsed = JSON.parse(raw);
                    } catch (_err) {
                        // non-JSON response
                    }
                    resolve({ status: res.statusCode, body: parsed });
                });
            }
        );

        req.on("error", reject);
        if (payload) req.write(payload);
        req.end();
    });
}

test("Validators: email, date, future-date, and report ranges", () => {
    assert.equal(isValidEmail("user@example.com"), true);
    assert.equal(isValidEmail("bad-email"), false);
    assert.equal(isValidDateStr("2026-12-18"), true);
    assert.equal(isValidDateStr("2026-02-30"), false);
    assert.equal(isFutureDate("2099-01-01"), true);
    assert.equal(isFutureDate(getTodayDateStr()), false);

    assert.deepEqual(getDateRange("daily", "2026-12-18"), {
        startDate: "2026-12-18",
        endDate: "2026-12-18"
    });
    assert.deepEqual(getDateRange("weekly", "2026-12-18"), {
        startDate: "2026-12-14",
        endDate: "2026-12-20"
    });
    assert.deepEqual(getDateRange("monthly", "2026-12-18"), {
        startDate: "2026-12-01",
        endDate: "2026-12-31"
    });
});

test("Section authorization helpers scope faculty strictly to assigned sections", () => {
    const facultyUser = {
        class_name: "CSE",
        section: "A",
        assigned_sections: JSON.stringify([
            { class_name: "CSE", section: "A" },
            { class_name: "CSE", section: "B" }
        ])
    };

    const sections = getAuthorizedSections(facultyUser);
    assert.equal(sections.length, 2);
    assert.equal(isSectionAuthorized(facultyUser, "cse", "a"), true);
    assert.equal(isSectionAuthorized(facultyUser, "CSE", "B"), true);
    assert.equal(isSectionAuthorized(facultyUser, "ECE", "A"), false);
});

test("Database-backed signup, duplicate email check, bcrypt login, and login history insertion", async () => {
    const storedUsers = [];
    const loginHistory = [];
    let nextUserId = 1;

    const mockQuery = async (sql, params = []) => {
        const q = sql.trim();

        // Signup duplicate email check
        if (q.startsWith("SELECT id FROM users WHERE email = ?")) {
            const match = storedUsers.find((u) => u.email === params[0]);
            return [match ? [{ id: match.id }] : []];
        }

        // Signup insert into users
        if (q.startsWith("INSERT INTO users")) {
            const [name, email, password_hash, role, register_number, class_name, section, assigned_sections] = params;
            const newUser = {
                id: nextUserId++,
                name,
                email,
                password_hash,
                role,
                register_number,
                class_name,
                section,
                assigned_sections,
                profile_image: null
            };
            storedUsers.push(newUser);
            return [{ insertId: newUser.id }];
        }

        // Login query from users table
        if (q.includes("FROM users") && q.includes("WHERE email = ?") && q.includes("password_hash")) {
            const match = storedUsers.find((u) => u.email === params[0]);
            return [match ? [match] : []];
        }

        // Auth middleware lookup by id
        if (q.includes("FROM users") && q.includes("WHERE id = ?")) {
            const match = storedUsers.find((u) => u.id === params[0]);
            return [match ? [match] : []];
        }

        // Login history insertion
        if (q.startsWith("INSERT INTO login")) {
            const [user_id, email, role, ip_address, user_agent] = params;
            loginHistory.push({ user_id, email, role, ip_address, user_agent });
            return [{ insertId: loginHistory.length }];
        }

        return [[]];
    };

    const app = loadAppWithMockPool(mockQuery);
    const server = await new Promise((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });

    try {
        // 1. Sign up a new faculty user
        const signupRes = await requestJson(server, "POST", "/api/auth/signup", {
            body: {
                name: "Test Faculty",
                email: "new.faculty@college.edu",
                password: "StrongPassword!9",
                role: "faculty",
                className: "CSE",
                section: "A"
            }
        });
        assert.equal(signupRes.status, 201);
        assert.equal(storedUsers.length, 1);
        assert.notEqual(storedUsers[0].password_hash, "StrongPassword!9");
        assert.equal(await bcrypt.compare("StrongPassword!9", storedUsers[0].password_hash), true);

        // 2. Duplicate email registration rejected
        const dupSignup = await requestJson(server, "POST", "/api/auth/signup", {
            body: {
                name: "Duplicate User",
                email: "new.faculty@college.edu",
                password: "AnotherPassword1",
                role: "student"
            }
        });
        assert.equal(dupSignup.status, 409);

        // 3. Wrong password rejected
        const badPassLogin = await requestJson(server, "POST", "/api/auth/login", {
            body: {
                email: "new.faculty@college.edu",
                password: "WrongPassword",
                role: "faculty"
            }
        });
        assert.equal(badPassLogin.status, 401);
        assert.equal(loginHistory.length, 0);

        // 4. Wrong role rejected
        const badRoleLogin = await requestJson(server, "POST", "/api/auth/login", {
            body: {
                email: "new.faculty@college.edu",
                password: "StrongPassword!9",
                role: "admin"
            }
        });
        assert.equal(badRoleLogin.status, 401);

        // 5. Valid login succeeds, stores login history, and returns JWT + user without password_hash
        const loginRes = await requestJson(server, "POST", "/api/auth/login", {
            body: {
                email: "new.faculty@college.edu",
                password: "StrongPassword!9",
                role: "faculty"
            }
        });
        assert.equal(loginRes.status, 200);
        assert.ok(loginRes.body.token);
        assert.equal(loginRes.body.user.role, "faculty");
        assert.equal(loginRes.body.user.password_hash, undefined);
        assert.equal(loginHistory.length, 1);
        assert.equal(loginHistory[0].user_id, storedUsers[0].id);

        // 6. Second login adds another history entry
        const secondLogin = await requestJson(server, "POST", "/api/auth/login", {
            body: {
                email: "new.faculty@college.edu",
                password: "StrongPassword!9",
                role: "faculty"
            }
        });
        assert.equal(secondLogin.status, 200);
        assert.equal(loginHistory.length, 2);

        // 7. Faculty cannot access admin routes
        const adminCheck = await requestJson(server, "GET", "/api/admin/users", {
            token: loginRes.body.token
        });
        assert.equal(adminCheck.status, 403);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test("Faculty APIs: dashboard, duplicate attendance prevention, updates, and reports", async () => {
    const passwordHash = await bcrypt.hash("FacultySecret!1", 4);
    const facultyRow = {
        id: 1,
        name: "Faculty Member",
        email: "faculty.member@college.edu",
        password_hash: passwordHash,
        role: "faculty",
        register_number: null,
        class_name: "CSE",
        section: "A",
        assigned_sections: JSON.stringify([{ class_name: "CSE", section: "A" }]),
        profile_image: null
    };

    let duplicateMode = false;
    const mockQuery = async (sql, params = []) => {
        const q = sql.trim();
        if (q.includes("FROM users") && q.includes("WHERE email = ?") && q.includes("password_hash")) {
            return [[facultyRow]];
        }
        if (q.includes("FROM users") && q.includes("WHERE id = ?")) {
            return [[facultyRow]];
        }
        if (q.startsWith("INSERT INTO login")) {
            return [{ insertId: 1 }];
        }
        if (q.includes("AS totalStudents")) {
            return [[{ totalStudents: 5 }]];
        }
        if (q.includes("AS presentToday")) {
            return [[{ presentToday: 4, absentToday: 1, markedToday: 5 }]];
        }
        if (q.includes("ORDER BY a.updated_at DESC")) {
            return [[]];
        }
        if (q.includes("WHERE id IN") && q.includes("AND role = 'student'")) {
            return [[{ id: 4, name: "Student One", class_name: "CSE", section: "A" }]];
        }
        if (q.includes("WHERE a.student_id IN")) {
            return [duplicateMode ? [{ student_id: 4, name: "Student One" }] : []];
        }
        if (q.startsWith("INSERT INTO attendance")) {
            return [{ insertId: 101 }];
        }
        if (q.includes("WHERE a.id = ? AND u.role = 'student'")) {
            return [[
                {
                    id: 10,
                    student_id: 4,
                    attendance_date: getTodayDateStr(),
                    status: "Present",
                    student_name: "Student One",
                    register_number: "CSE2026001",
                    class_name: "CSE",
                    section: "A"
                }
            ]];
        }
        if (q.startsWith("UPDATE attendance")) {
            return [{ affectedRows: 1 }];
        }
        if (q.includes("WHERE a.id = ?")) {
            return [[
                {
                    id: 10,
                    student_id: 4,
                    student_name: "Student One",
                    register_number: "CSE2026001",
                    email: "student.one@college.edu",
                    class_name: "CSE",
                    section: "A",
                    attendance_date: getTodayDateStr(),
                    status: params[0] === 10 ? "Absent" : "Present",
                    updated_at: "2026-12-18 09:15:00"
                }
            ]];
        }
        if (q.includes("COUNT(a.id) AS total_classes")) {
            return [[
                {
                    id: 4,
                    name: "Student One",
                    email: "student.one@college.edu",
                    register_number: "CSE2026001",
                    class_name: "CSE",
                    section: "A",
                    total_classes: 4,
                    present_count: 2,
                    absent_count: 2
                }
            ]];
        }
        return [[]];
    };

    const app = loadAppWithMockPool(mockQuery);
    const server = await new Promise((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });

    try {
        const loginRes = await requestJson(server, "POST", "/api/auth/login", {
            body: {
                email: "faculty.member@college.edu",
                password: "FacultySecret!1",
                role: "faculty"
            }
        });
        assert.equal(loginRes.status, 200);
        const token = loginRes.body.token;

        const dashRes = await requestJson(server, "GET", "/api/faculty/dashboard", { token });
        assert.equal(dashRes.status, 200);
        assert.equal(dashRes.body.todayPercentage, 80);

        const markRes = await requestJson(server, "POST", "/api/faculty/attendance/mark", {
            token,
            body: {
                className: "CSE",
                section: "A",
                date: getTodayDateStr(),
                records: [{ studentId: 4, status: "Present" }]
            }
        });
        assert.equal(markRes.status, 201);

        duplicateMode = true;
        const dupRes = await requestJson(server, "POST", "/api/faculty/attendance/mark", {
            token,
            body: {
                className: "CSE",
                section: "A",
                date: getTodayDateStr(),
                records: [{ studentId: 4, status: "Present" }]
            }
        });
        assert.equal(dupRes.status, 409);

        const updateRes = await requestJson(server, "PUT", "/api/faculty/attendance/10", {
            token,
            body: { status: "Absent" }
        });
        assert.equal(updateRes.status, 200);
        assert.equal(updateRes.body.record.status, "Absent");

        const reportRes = await requestJson(
            server,
            "GET",
            `/api/faculty/reports?period=weekly&date=${getTodayDateStr()}&below75Only=true`,
            { token }
        );
        assert.equal(reportRes.status, 200);
        assert.equal(reportRes.body.summary.below75Count, 1);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
