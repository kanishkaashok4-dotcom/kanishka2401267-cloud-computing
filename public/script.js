const API_BASE =
    window.location.protocol === "file:" ||
    ((window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1") &&
        window.location.port &&
        window.location.port !== "3000")
        ? "http://localhost:3000/api"
        : "/api";

let currentUser = null;
let authToken = localStorage.getItem("attendify_token") || null;
let currentAuthRole = "student";
let sheetState = { className: "", section: "", subject: "General", date: "", students: [] };
let lastFacultyReport = null;
let lastAdminReport = null;
let cachedFacultyList = [];

// ==================== UTILITIES ====================
function escapeHtml(str) {
    if (str === null || str === undefined) return "";
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function getTodayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
}

function showToast(message, type = "info") {
    const container = document.getElementById("toastContainer");
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
        toast.remove();
    }, 3500);
}

function showAlert(id, message, type = "error") {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = message;
    el.className = `inline-alert ${type}`;
}

function hideAlert(id) {
    const el = document.getElementById(id);
    if (el) el.className = "inline-alert hidden";
}

function togglePasswordVisibility(inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const isPassword = input.type === "password";
    input.type = isPassword ? "text" : "password";
    btn.style.color = isPassword ? "var(--primary)" : "var(--text-muted)";
}

async function apiFetch(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
    }
    const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
    let data = {};
    try {
        data = await res.json();
    } catch (_err) {
        // non-JSON
    }
    if (!res.ok) {
        if (res.status === 401 && !path.startsWith("/auth/login")) {
            logout(false);
        }
        throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
}

function downloadCsv(filename, headers, rows) {
    const escapeCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [headers.map(escapeCell).join(","), ...rows.map((r) => r.map(escapeCell).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

function renderPagination(containerId, pagination, onPageChange) {
    const container = document.getElementById(containerId);
    if (!container || !pagination) return;
    const { page, totalPages, totalRecords } = pagination;
    if (totalRecords === 0) {
        container.innerHTML = "";
        return;
    }
    container.innerHTML = `
        <span>Page ${page} of ${totalPages} (${totalRecords} records)</span>
        <div class="pagination-btns">
            <button class="btn btn-outline btn-sm" ${page <= 1 ? "disabled" : ""} id="${containerId}_prev">Previous</button>
            <button class="btn btn-outline btn-sm" ${page >= totalPages ? "disabled" : ""} id="${containerId}_next">Next</button>
        </div>
    `;
    const prev = document.getElementById(`${containerId}_prev`);
    const next = document.getElementById(`${containerId}_next`);
    if (prev && page > 1) prev.onclick = () => onPageChange(page - 1);
    if (next && page < totalPages) next.onclick = () => onPageChange(page + 1);
}

// ==================== NAVIGATION & AUTH ====================
function showPage(pageId) {
    ["homePage", "loginPage", "signupPage", "dashboardPage"].forEach((id) => {
        document.getElementById(id).classList.toggle("hidden", id !== pageId);
    });
}

function showLanding() {
    showPage("homePage");
}

function openAuth(mode, role = "student") {
    hideAlert("loginAlert");
    hideAlert("signupAlert");
    setAuthRole(mode, role);
    showPage(mode === "signup" ? "signupPage" : "loginPage");
}

function setAuthRole(mode, role) {
    currentAuthRole = role;
    const tabsId = mode === "signup" ? "signupRoleTabs" : "loginRoleTabs";
    document.querySelectorAll(`#${tabsId} .role-tab`).forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.role === role);
    });

    const roleLabel = role.charAt(0).toUpperCase() + role.slice(1);
    if (mode === "login") {
        document.getElementById("loginSubmitBtn").textContent = `Sign In as ${roleLabel}`;
    } else {
        document.getElementById("signupSubmitBtn").textContent = `Sign Up as ${roleLabel}`;
        const academic = document.getElementById("signupAcademicFields");
        const regGroup = document.getElementById("signupRegGroup");
        const subjGroup = document.getElementById("signupSubjectGroup");
        academic.classList.toggle("hidden", role === "admin");
        regGroup.classList.toggle("hidden", role !== "student");
        subjGroup.classList.toggle("hidden", role !== "faculty");
    }
}

async function handleLogin(e) {
    e.preventDefault();
    hideAlert("loginAlert");
    const email = document.getElementById("loginEmail").value.trim();
    const password = document.getElementById("loginPassword").value;

    if (!email || !password) {
        return showAlert("loginAlert", "Please enter both email and password.");
    }

    try {
        const data = await apiFetch("/auth/login", {
            method: "POST",
            body: JSON.stringify({ email, password, role: currentAuthRole })
        });
        authToken = data.token;
        currentUser = data.user;
        localStorage.setItem("attendify_token", authToken);
        showToast(`Welcome back, ${currentUser.name}!`, "success");
        enterDashboard();
    } catch (err) {
        showAlert("loginAlert", err.message);
    }
}

async function handleSignup(e) {
    e.preventDefault();
    hideAlert("signupAlert");

    const name = document.getElementById("signupName").value.trim();
    const email = document.getElementById("signupEmail").value.trim();
    const password = document.getElementById("signupPassword").value;
    const registerNumber = document.getElementById("signupRegNo").value.trim();
    const department = document.getElementById("signupDept").value.trim();
    const className = document.getElementById("signupClass").value.trim();
    const section = document.getElementById("signupSection").value.trim();
    const subject = document.getElementById("signupSubject").value.trim();

    if (name.length < 2) return showAlert("signupAlert", "Please enter your full name.");
    if (!email.includes("@")) return showAlert("signupAlert", "Please enter a valid email address.");
    if (password.length < 6) return showAlert("signupAlert", "Password must be at least 6 characters.");
    if (currentAuthRole === "student" && (!className || !section)) {
        return showAlert("signupAlert", "Students must enter their Class and Section.");
    }

    try {
        const res = await apiFetch("/auth/signup", {
            method: "POST",
            body: JSON.stringify({
                name,
                email,
                password,
                role: currentAuthRole,
                registerNumber,
                department,
                className,
                section,
                subject
            })
        });
        showToast(res.message || "Account created!", "success");
        openAuth("login", currentAuthRole);
        showAlert("loginAlert", "Account created successfully! Please sign in.", "success");
        document.getElementById("loginEmail").value = email;
    } catch (err) {
        showAlert("signupAlert", err.message);
    }
}

function logout(notify = true) {
    authToken = null;
    currentUser = null;
    localStorage.removeItem("attendify_token");
    closeProfileMenu();
    if (notify) showToast("Signed out securely.", "info");
    openAuth("login", "student");
}

// ==================== DASHBOARD SHELL ====================
const ROLE_MENUS = {
    student: [
        { id: "studentDashboardView", label: "Dashboard", title: "Student Dashboard", sub: "Your attendance overview & weekly absence tracker" },
        { id: "studentAttendanceView", label: "My Attendance", title: "My Attendance History", sub: "Search and filter all recorded sessions" },
        { id: "studentWeeklyView", label: "Weekly Reports", title: "Weekly Reports", sub: "Detailed weekly summary and absence log" }
    ],
    faculty: [
        { id: "facultyDashboardView", label: "Dashboard", title: "Faculty Dashboard", sub: "Overview of your assigned classes & weekly absentees" },
        { id: "facultyMarkView", label: "Mark Attendance", title: "Mark Daily Attendance", sub: "Submit attendance for your assigned sections" },
        { id: "facultyManageView", label: "Edit Attendance", title: "Edit Attendance", sub: "Update previously marked attendance records" },
        { id: "facultyReportsView", label: "Weekly Reports", title: "Attendance Reports", sub: "Daily, weekly & monthly reports and absentees" },
        { id: "facultyStudentsView", label: "My Students", title: "Student Roster", sub: "View attendance percentages for assigned students" }
    ],
    admin: [
        { id: "adminDashboardView", label: "Dashboard", title: "Admin Dashboard", sub: "College-wide attendance statistics & weekly absentees" },
        { id: "adminStudentsView", label: "Manage Students", title: "Student Accounts", sub: "Add, edit, search and delete student accounts" },
        { id: "adminFacultyView", label: "Manage Faculty", title: "Faculty Accounts", sub: "Add, edit, and manage faculty members" },
        { id: "adminClassesView", label: "Classes & Sections", title: "Classes & Sections", sub: "Manage classes, subjects and faculty assignments" },
        { id: "adminAttendanceView", label: "Attendance Records", title: "College Attendance Records", sub: "Inspect and update any attendance record" },
        { id: "adminReportsView", label: "College Reports", title: "College-Wide Reports", sub: "Daily, weekly & monthly reports across all sections" }
    ]
};

function enterDashboard() {
    if (!currentUser) return;
    showPage("dashboardPage");

    document.getElementById("sidebarRoleBadge").textContent = currentUser.role;
    document.getElementById("topbarUserName").textContent = currentUser.name;
    document.getElementById("topbarAvatar").textContent = (currentUser.name || "U").charAt(0).toUpperCase();

    const nav = document.getElementById("sidebarNav");
    const items = ROLE_MENUS[currentUser.role] || [];
    nav.innerHTML = items
        .map(
            (item, idx) => `
        <button class="nav-item ${idx === 0 ? "active" : ""}" data-view="${item.id}" onclick="switchRoleView('${item.id}')">
            <span>${escapeHtml(item.label)}</span>
        </button>`
        )
        .join("");

    if (items.length > 0) {
        switchRoleView(items[0].id);
    }
}

function switchRoleView(viewId) {
    document.querySelectorAll(".role-view").forEach((el) => {
        el.classList.toggle("hidden", el.id !== viewId);
    });
    document.querySelectorAll("#sidebarNav .nav-item").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.view === viewId);
    });

    const menu = (ROLE_MENUS[currentUser.role] || []).find((m) => m.id === viewId);
    if (menu) {
        document.getElementById("pageTitle").textContent = menu.title;
        document.getElementById("pageSubtitle").textContent = menu.sub;
    }
    toggleMobileSidebar(false);

    // Load view data
    if (viewId === "studentDashboardView") loadStudentDashboard();
    if (viewId === "studentAttendanceView") loadStudentHistory(1);
    if (viewId === "studentWeeklyView") {
        const ref = document.getElementById("stuWeeklyRefDate");
        if (!ref.value) ref.value = getTodayStr();
        loadStudentWeeklyReport();
    }

    if (viewId === "facultyDashboardView") loadFacultyDashboard();
    if (viewId === "facultyMarkView") initFacultyMarkView();
    if (viewId === "facultyManageView") {
        populateFacultySectionSelects();
        loadFacultyManageRecords(1);
    }
    if (viewId === "facultyReportsView") {
        populateFacultySectionSelects();
        const dt = document.getElementById("facReportDate");
        if (!dt.value) dt.value = getTodayStr();
        loadFacultyReports();
    }
    if (viewId === "facultyStudentsView") {
        populateFacultySectionSelects();
        loadFacultyStudents(1);
    }

    if (viewId === "adminDashboardView") loadAdminDashboard();
    if (viewId === "adminStudentsView") loadAdminUsers("student", 1);
    if (viewId === "adminFacultyView") loadAdminUsers("faculty", 1);
    if (viewId === "adminClassesView") loadAdminClasses();
    if (viewId === "adminAttendanceView") loadAdminAttendance(1);
    if (viewId === "adminReportsView") {
        const dt = document.getElementById("admReportDate");
        if (!dt.value) dt.value = getTodayStr();
        loadAdminReports();
    }
}

function toggleMobileSidebar(open) {
    document.getElementById("sidebar").classList.toggle("open", open);
    document.getElementById("sidebarBackdrop").classList.toggle("open", open);
}

// ==================== PROFILE & SETTINGS ====================
function toggleProfileMenu(e) {
    e.stopPropagation();
    document.getElementById("profileMenu").classList.toggle("hidden");
}

function closeProfileMenu() {
    document.getElementById("profileMenu").classList.add("hidden");
}

document.addEventListener("click", () => closeProfileMenu());

function openModal(id) {
    document.getElementById(id).classList.remove("hidden");
}

function closeModal(id) {
    document.getElementById(id).classList.add("hidden");
}

function openProfileModal() {
    if (!currentUser) return;
    const sectionsText = (currentUser.authorized_sections || [])
        .map((s) => `${s.class_name}-${s.section} (${s.subject || "General"})`)
        .join(", ");

    document.getElementById("viewProfileBody").innerHTML = `
        <div style="display:grid; gap:10px; font-size:0.94rem;">
            <div><strong>Name:</strong> ${escapeHtml(currentUser.name)}</div>
            <div><strong>Email:</strong> ${escapeHtml(currentUser.email)}</div>
            <div><strong>Role:</strong> <span class="badge badge-neutral">${escapeHtml(currentUser.role.toUpperCase())}</span></div>
            ${currentUser.department ? `<div><strong>Department:</strong> ${escapeHtml(currentUser.department)}</div>` : ""}
            ${currentUser.register_number ? `<div><strong>Register Number:</strong> ${escapeHtml(currentUser.register_number)}</div>` : ""}
            ${currentUser.class_name ? `<div><strong>Class / Section:</strong> ${escapeHtml(currentUser.class_name)} - ${escapeHtml(currentUser.section)}</div>` : ""}
            ${sectionsText ? `<div><strong>Assigned Classes:</strong> ${escapeHtml(sectionsText)}</div>` : ""}
        </div>
    `;
    openModal("viewProfileModal");
}

function openEditProfileModal() {
    if (!currentUser) return;
    document.getElementById("editProfileName").value = currentUser.name || "";
    document.getElementById("editProfileEmail").value = currentUser.email || "";
    document.getElementById("editProfileDept").value = currentUser.department || "";
    openModal("editProfileModal");
}

async function saveProfile(e) {
    e.preventDefault();
    try {
        const res = await apiFetch("/auth/profile", {
            method: "PUT",
            body: JSON.stringify({
                name: document.getElementById("editProfileName").value.trim(),
                email: document.getElementById("editProfileEmail").value.trim(),
                department: document.getElementById("editProfileDept").value.trim()
            })
        });
        currentUser = res.user;
        document.getElementById("topbarUserName").textContent = currentUser.name;
        document.getElementById("topbarAvatar").textContent = currentUser.name.charAt(0).toUpperCase();
        closeModal("editProfileModal");
        showToast("Profile updated successfully!", "success");
    } catch (err) {
        showToast(err.message, "error");
    }
}

function openSettingsModal() {
    document.getElementById("currentPasswordInput").value = "";
    document.getElementById("newPasswordInput").value = "";
    openModal("settingsModal");
}

async function changePassword(e) {
    e.preventDefault();
    try {
        const res = await apiFetch("/auth/password", {
            method: "PUT",
            body: JSON.stringify({
                currentPassword: document.getElementById("currentPasswordInput").value,
                newPassword: document.getElementById("newPasswordInput").value
            })
        });
        closeModal("settingsModal");
        showToast(res.message || "Password updated!", "success");
    } catch (err) {
        showToast(err.message, "error");
    }
}

function confirmAction(title, message, onConfirm) {
    document.getElementById("confirmModalTitle").textContent = title;
    document.getElementById("confirmModalMessage").textContent = message;
    const btn = document.getElementById("confirmModalOkBtn");
    btn.onclick = async () => {
        closeModal("confirmModal");
        await onConfirm();
    };
    openModal("confirmModal");
}

// ==================== STUDENT PORTAL ====================
async function loadStudentDashboard() {
    document.getElementById("stuWelcomeName").textContent = `Welcome, ${currentUser.name}`;
    document.getElementById("stuWelcomeMeta").textContent = [
        currentUser.register_number ? `Reg No: ${currentUser.register_number}` : null,
        currentUser.class_name ? `Class: ${currentUser.class_name}-${currentUser.section}` : null,
        currentUser.department ? `Dept: ${currentUser.department}` : null
    ].filter(Boolean).join("  •  ");

    try {
        const data = await apiFetch("/student/dashboard");
        const ov = data.overall;
        document.getElementById("stuOverallPct").textContent = `${ov.percentage}%`;
        document.getElementById("stuWorkingDays").textContent = ov.totalWorkingDays;
        document.getElementById("stuTotalSessions").textContent = `${ov.totalSessions} total sessions`;
        document.getElementById("stuPresentDays").textContent = ov.totalPresent;
        document.getElementById("stuAbsentDays").textContent = ov.totalAbsent;

        // Weekly chart & pills
        const wk = data.weekly;
        document.getElementById("stuWeekRangeLabel").textContent = `${wk.startDate} to ${wk.endDate}`;
        document.getElementById("stuWeeklyChart").innerHTML = wk.records
            .map((r) => {
                const total = r.entries.length;
                const pres = r.entries.filter((e) => e.status === "Present").length;
                const pct = total === 0 ? 10 : Math.max(12, Math.round((pres / total) * 100));
                const color = r.status === "Absent" ? "var(--danger)" : r.status === "Not Marked" ? "#cbd5e1" : "var(--primary)";
                return `
                    <div class="chart-bar-col">
                        <div class="chart-bar-track">
                            <div class="chart-bar-fill" style="height:${pct}%; background:${color};"></div>
                        </div>
                        <span class="chart-bar-label">${escapeHtml(r.day)}</span>
                    </div>
                `;
            })
            .join("");

        document.getElementById("stuWeeklyPills").innerHTML = wk.records
            .map((r) => {
                const cls = r.status === "Present" ? "badge-present" : r.status === "Absent" ? "badge-absent" : r.status === "Partial" ? "badge-warning" : "badge-neutral";
                return `<span class="badge ${cls}">${escapeHtml(r.day)}: ${escapeHtml(r.status)}</span>`;
            })
            .join("");

        // Weekly absence list
        document.getElementById("stuWeeklyAbsentCount").textContent = `${wk.absentees.length} Absence(s)`;
        const absWrap = document.getElementById("stuWeeklyAbsenteesWrap");
        if (wk.absentees.length === 0) {
            absWrap.innerHTML = `<div class="empty-state">No absences recorded this week. Great job!</div>`;
        } else {
            absWrap.innerHTML = `
                <div class="table-responsive">
                    <table>
                        <thead><tr><th>Date</th><th>Day</th><th>Subject</th></tr></thead>
                        <tbody>
                            ${wk.absentees.map((a) => `
                                <tr>
                                    <td>${escapeHtml(a.date)}</td>
                                    <td>${escapeHtml(a.day)}</td>
                                    <td><span class="badge badge-absent">${escapeHtml(a.subject)}</span></td>
                                </tr>
                            `).join("")}
                        </tbody>
                    </table>
                </div>
            `;
        }

        // Subject-wise table
        const subjBody = document.getElementById("stuSubjectTableBody");
        if (data.subjects.length === 0) {
            subjBody.innerHTML = `<tr><td colspan="5"><div class="empty-state">No subject attendance records available yet.</div></td></tr>`;
        } else {
            subjBody.innerHTML = data.subjects
                .map(
                    (s) => `
                <tr>
                    <td><strong>${escapeHtml(s.subject)}</strong></td>
                    <td>${s.total}</td>
                    <td style="color:var(--success); font-weight:600;">${s.present}</td>
                    <td style="color:var(--danger); font-weight:600;">${s.absent}</td>
                    <td>
                        <span class="badge ${s.percentage >= 75 ? "badge-present" : "badge-absent"}">${s.percentage}%</span>
                    </td>
                </tr>`
                )
                .join("");
        }
    } catch (err) {
        showToast(err.message, "error");
    }
}

async function loadStudentHistory(page = 1) {
    const tbody = document.getElementById("stuHistoryTableBody");
    tbody.innerHTML = `<tr><td colspan="5"><div class="loader-bar">Loading attendance history...</div></td></tr>`;

    const params = new URLSearchParams({ page, limit: 15 });
    const subj = document.getElementById("stuHistSubject").value.trim();
    const status = document.getElementById("stuHistStatus").value;
    const start = document.getElementById("stuHistStart").value;
    const end = document.getElementById("stuHistEnd").value;
    if (subj) params.set("subject", subj);
    if (status) params.set("status", status);
    if (start && end) {
        params.set("startDate", start);
        params.set("endDate", end);
    }

    try {
        const data = await apiFetch(`/student/attendance?${params.toString()}`);
        if (data.records.length === 0) {
            tbody.innerHTML = `<tr><td colspan="5"><div class="empty-state">No attendance records match your filters.</div></td></tr>`;
        } else {
            tbody.innerHTML = data.records
                .map(
                    (r) => `
                <tr>
                    <td>${escapeHtml(r.date)}</td>
                    <td><strong>${escapeHtml(r.subject)}</strong></td>
                    <td>${escapeHtml(r.class_name)}-${escapeHtml(r.section)}</td>
                    <td>${escapeHtml(r.faculty_name)}</td>
                    <td><span class="badge ${r.status === "Present" ? "badge-present" : "badge-absent"}">${escapeHtml(r.status)}</span></td>
                </tr>`
                )
                .join("");
        }
        renderPagination("stuHistoryPagination", data.pagination, loadStudentHistory);
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="5"><div class="empty-state">${escapeHtml(err.message)}</div></td></tr>`;
    }
}

async function loadStudentWeeklyReport() {
    const wrap = document.getElementById("stuWeeklyReportContent");
    wrap.innerHTML = `<div class="loader-bar">Loading weekly report...</div>`;
    const refDate = document.getElementById("stuWeeklyRefDate").value || getTodayStr();
    try {
        const wk = await apiFetch(`/student/weekly?date=${encodeURIComponent(refDate)}`);
        wrap.innerHTML = `
            <div class="stats-grid">
                <div class="stat-card"><div class="stat-label">Week Range</div><div style="font-weight:700;">${wk.startDate} to ${wk.endDate}</div></div>
                <div class="stat-card"><div class="stat-label">Present</div><div class="stat-value" style="color:var(--success);">${wk.summary.present}</div></div>
                <div class="stat-card"><div class="stat-label">Absent</div><div class="stat-value" style="color:var(--danger);">${wk.summary.absent}</div></div>
                <div class="stat-card"><div class="stat-label">Weekly %</div><div class="stat-value" style="color:var(--primary);">${wk.summary.percentage}%</div></div>
            </div>
            <h4 style="margin-bottom:10px;">Weekly Absence Details</h4>
            ${
                wk.absentees.length === 0
                    ? `<div class="empty-state">No absences recorded during this week.</div>`
                    : `<div class="table-responsive"><table>
                        <thead><tr><th>Date</th><th>Day</th><th>Subject</th><th>Faculty</th></tr></thead>
                        <tbody>${wk.absentees.map((a) => `<tr><td>${escapeHtml(a.date)}</td><td>${escapeHtml(a.day)}</td><td>${escapeHtml(a.subject)}</td><td>${escapeHtml(a.facultyName)}</td></tr>`).join("")}</tbody>
                      </table></div>`
            }
        `;
    } catch (err) {
        wrap.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    }
}

async function downloadStudentReport() {
    try {
        const data = await apiFetch("/student/attendance?limit=100");
        downloadCsv(
            `attendify_student_report_${getTodayStr()}.csv`,
            ["Date", "Subject", "Class", "Section", "Faculty", "Status"],
            data.records.map((r) => [r.date, r.subject, r.class_name, r.section, r.faculty_name, r.status])
        );
        showToast("Student report downloaded!", "success");
    } catch (err) {
        showToast(err.message, "error");
    }
}

// ==================== FACULTY PORTAL ====================
function populateFacultySectionSelects() {
    const sections = currentUser.authorized_sections || [];
    const options = sections.map(
        (s) => `<option value="${escapeHtml(s.class_name)}::${escapeHtml(s.section)}::${escapeHtml(s.subject || "General")}">${escapeHtml(s.class_name)} - Sec ${escapeHtml(s.section)} (${escapeHtml(s.subject || "General")})</option>`
    );

    const markSel = document.getElementById("facMarkSectionSelect");
    if (markSel) {
        markSel.innerHTML = options.length ? options.join("") : `<option value="">No assigned classes</option>`;
    }

    ["facManageSectionSelect", "facReportSectionSelect", "facStudentsSectionSelect"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) {
            el.innerHTML = `<option value="">All Assigned Sections</option>` + options.join("");
        }
    });
}

function parseSectionVal(val) {
    if (!val) return { className: "", section: "", subject: "" };
    const [className, section, subject] = val.split("::");
    return { className: className || "", section: section || "", subject: subject || "General" };
}

async function loadFacultyDashboard() {
    document.getElementById("facWelcomeName").textContent = `Welcome, ${currentUser.name}`;
    const secs = (currentUser.authorized_sections || [])
        .map((s) => `${s.class_name}-${s.section} (${s.subject || "General"})`)
        .join(", ");
    document.getElementById("facAssignedSummary").textContent = secs
        ? `Assigned Classes: ${secs}`
        : "No classes assigned yet. Contact Admin to assign sections.";

    try {
        const data = await apiFetch("/faculty/dashboard");
        document.getElementById("facTotalStudents").textContent = data.totalStudents;
        document.getElementById("facPresentToday").textContent = data.presentToday;
        document.getElementById("facAbsentToday").textContent = data.absentToday;
        document.getElementById("facTodayPct").textContent = `${data.todayPercentage}%`;

        document.getElementById("facWeeklyAbsentBadge").textContent = `${data.weeklyAbsentees.length}`;
        const absWrap = document.getElementById("facWeeklyAbsenteesWrap");
        if (data.weeklyAbsentees.length === 0) {
            absWrap.innerHTML = `<div class="empty-state">No absentees recorded this week in your classes.</div>`;
        } else {
            absWrap.innerHTML = `
                <div class="table-responsive"><table>
                    <thead><tr><th>Date</th><th>Student</th><th>Class/Sec</th><th>Subject</th></tr></thead>
                    <tbody>${data.weeklyAbsentees.map((a) => `
                        <tr>
                            <td>${escapeHtml(a.attendance_date)}</td>
                            <td>${escapeHtml(a.student_name)}</td>
                            <td>${escapeHtml(a.class_name)}-${escapeHtml(a.section)}</td>
                            <td><span class="badge badge-absent">${escapeHtml(a.subject)}</span></td>
                        </tr>`).join("")}
                    </tbody>
                </table></div>
            `;
        }

        const actWrap = document.getElementById("facRecentActivityWrap");
        if (data.recentActivity.length === 0) {
            actWrap.innerHTML = `<div class="empty-state">No recent attendance activity.</div>`;
        } else {
            actWrap.innerHTML = `
                <div class="table-responsive"><table>
                    <thead><tr><th>Date</th><th>Student</th><th>Subject</th><th>Status</th></tr></thead>
                    <tbody>${data.recentActivity.map((r) => `
                        <tr>
                            <td>${escapeHtml(r.attendance_date)}</td>
                            <td>${escapeHtml(r.student_name)}</td>
                            <td>${escapeHtml(r.subject)}</td>
                            <td><span class="badge ${r.status === "Present" ? "badge-present" : "badge-absent"}">${escapeHtml(r.status)}</span></td>
                        </tr>`).join("")}
                    </tbody>
                </table></div>
            `;
        }
    } catch (err) {
        showToast(err.message, "error");
    }
}

function initFacultyMarkView() {
    populateFacultySectionSelects();
    const dt = document.getElementById("facMarkDateInput");
    if (!dt.value) dt.value = getTodayStr();
    onFacultyMarkSectionChange();
}

function onFacultyMarkSectionChange() {
    const val = document.getElementById("facMarkSectionSelect").value;
    const { subject } = parseSectionVal(val);
    if (subject) {
        document.getElementById("facMarkSubjectInput").value = subject;
    }
}

async function loadFacultySheet() {
    const { className, section } = parseSectionVal(document.getElementById("facMarkSectionSelect").value);
    const subject = document.getElementById("facMarkSubjectInput").value.trim() || "General";
    const date = document.getElementById("facMarkDateInput").value;
    const body = document.getElementById("facMarkSheetBody");

    if (!className || !section) {
        body.innerHTML = `<div class="empty-state">No assigned class/section selected.</div>`;
        return;
    }
    body.innerHTML = `<div class="loader-bar">Loading student sheet...</div>`;

    try {
        const data = await apiFetch(
            `/faculty/attendance/sheet?className=${encodeURIComponent(className)}&section=${encodeURIComponent(section)}&subject=${encodeURIComponent(subject)}&date=${encodeURIComponent(date)}`
        );
        if (data.students.length === 0) {
            document.getElementById("facSheetActions").classList.add("hidden");
            body.innerHTML = `<div class="empty-state">No students registered in ${escapeHtml(className)}-${escapeHtml(section)}.</div>`;
            return;
        }

        sheetState = {
            className,
            section,
            subject,
            date,
            alreadyMarked: data.alreadyMarked,
            students: data.students.map((s) => ({
                ...s,
                selectedStatus: s.existing_status || "Present"
            }))
        };
        document.getElementById("facSheetActions").classList.remove("hidden");
        renderFacultySheet();
    } catch (err) {
        body.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    }
}

function renderFacultySheet() {
    const body = document.getElementById("facMarkSheetBody");
    const notice = sheetState.alreadyMarked
        ? `<div class="inline-alert error">Attendance for ${escapeHtml(sheetState.date)} (${escapeHtml(sheetState.subject)}) is already marked. Use "Edit Attendance" to modify existing records.</div>`
        : "";

    body.innerHTML = `
        ${notice}
        <div class="table-responsive">
            <table>
                <thead><tr><th>Reg No</th><th>Student Name</th><th>Class / Sec</th><th>Mark Status</th></tr></thead>
                <tbody>
                    ${sheetState.students
                        .map(
                            (s, idx) => `
                        <tr>
                            <td>${escapeHtml(s.register_number || "—")}</td>
                            <td><strong>${escapeHtml(s.name)}</strong></td>
                            <td>${escapeHtml(s.class_name)}-${escapeHtml(s.section)}</td>
                            <td>
                                <div class="status-toggle-group">
                                    <button type="button" class="status-btn ${s.selectedStatus === "Present" ? "active-present" : ""}" onclick="setSheetStudentStatus(${idx}, 'Present')">Present</button>
                                    <button type="button" class="status-btn ${s.selectedStatus === "Absent" ? "active-absent" : ""}" onclick="setSheetStudentStatus(${idx}, 'Absent')">Absent</button>
                                </div>
                            </td>
                        </tr>`
                        )
                        .join("")}
                </tbody>
            </table>
        </div>
        <div style="margin-top:16px; display:flex; justify-content:flex-end;">
            <button class="btn btn-primary" onclick="submitFacultyAttendance()" ${sheetState.alreadyMarked ? "disabled" : ""}>Submit Attendance</button>
        </div>
    `;
}

function setSheetStudentStatus(index, status) {
    sheetState.students[index].selectedStatus = status;
    renderFacultySheet();
}

function markAllSheet(status) {
    sheetState.students.forEach((s) => {
        s.selectedStatus = status;
    });
    renderFacultySheet();
}

async function submitFacultyAttendance() {
    try {
        const res = await apiFetch("/faculty/attendance/mark", {
            method: "POST",
            body: JSON.stringify({
                className: sheetState.className,
                section: sheetState.section,
                subject: sheetState.subject,
                date: sheetState.date,
                records: sheetState.students.map((s) => ({ studentId: s.id, status: s.selectedStatus }))
            })
        });
        showToast(res.message, "success");
        loadFacultySheet();
    } catch (err) {
        showToast(err.message, "error");
    }
}

async function loadFacultyManageRecords(page = 1) {
    const tbody = document.getElementById("facManageTableBody");
    tbody.innerHTML = `<tr><td colspan="7"><div class="loader-bar">Loading records...</div></td></tr>`;

    const { className, section } = parseSectionVal(document.getElementById("facManageSectionSelect").value);
    const params = new URLSearchParams({ page, limit: 20 });
    if (className) params.set("className", className);
    if (section) params.set("section", section);
    const date = document.getElementById("facManageDateInput").value;
    const subject = document.getElementById("facManageSubjectInput").value.trim();
    const status = document.getElementById("facManageStatusSelect").value;
    const search = document.getElementById("facManageSearchInput").value.trim();
    if (date) params.set("date", date);
    if (subject) params.set("subject", subject);
    if (status) params.set("status", status);
    if (search) params.set("search", search);

    try {
        const data = await apiFetch(`/faculty/attendance/records?${params.toString()}`);
        if (data.records.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7"><div class="empty-state">No attendance records found.</div></td></tr>`;
        } else {
            tbody.innerHTML = data.records
                .map(
                    (r) => `
                <tr>
                    <td>${escapeHtml(r.attendance_date)}</td>
                    <td><strong>${escapeHtml(r.student_name)}</strong></td>
                    <td>${escapeHtml(r.register_number || "—")}</td>
                    <td>${escapeHtml(r.class_name)}-${escapeHtml(r.section)}</td>
                    <td>${escapeHtml(r.subject)}</td>
                    <td><span class="badge ${r.status === "Present" ? "badge-present" : "badge-absent"}">${escapeHtml(r.status)}</span></td>
                    <td>
                        <button class="btn btn-soft btn-sm" onclick="toggleFacultyRecord(${r.id}, '${r.status === "Present" ? "Absent" : "Present"}')">
                            Mark ${r.status === "Present" ? "Absent" : "Present"}
                        </button>
                    </td>
                </tr>`
                )
                .join("");
        }
        renderPagination("facManagePagination", data.pagination, loadFacultyManageRecords);
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="7"><div class="empty-state">${escapeHtml(err.message)}</div></td></tr>`;
    }
}

async function toggleFacultyRecord(id, newStatus) {
    try {
        const res = await apiFetch(`/faculty/attendance/${id}`, {
            method: "PUT",
            body: JSON.stringify({ status: newStatus })
        });
        showToast(res.message, "success");
        loadFacultyManageRecords(1);
    } catch (err) {
        showToast(err.message, "error");
    }
}

async function loadFacultyReports() {
    const wrap = document.getElementById("facReportsContent");
    wrap.innerHTML = `<div class="loader-bar">Generating report...</div>`;

    const period = document.getElementById("facReportPeriod").value;
    const date = document.getElementById("facReportDate").value || getTodayStr();
    const { className, section } = parseSectionVal(document.getElementById("facReportSectionSelect").value);
    const subject = document.getElementById("facReportSubject").value.trim();
    const below75 = document.getElementById("facReportBelow75").checked;

    const params = new URLSearchParams({ period, date, below75: String(below75) });
    if (className) params.set("className", className);
    if (section) params.set("section", section);
    if (subject) params.set("subject", subject);

    try {
        const data = await apiFetch(`/faculty/reports?${params.toString()}`);
        lastFacultyReport = data;
        wrap.innerHTML = renderReportSummaryHtml(data);
    } catch (err) {
        wrap.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    }
}

function downloadFacultyReportCSV() {
    if (!lastFacultyReport) return showToast("Generate a report first.", "warning");
    downloadCsv(
        `attendify_faculty_report_${lastFacultyReport.startDate}_to_${lastFacultyReport.endDate}.csv`,
        ["Student Name", "Register No", "Class", "Section", "Total", "Present", "Absent", "Percentage"],
        lastFacultyReport.students.map((s) => [s.name, s.register_number || "", s.class_name, s.section, s.totalDays, s.presentDays, s.absentDays, `${s.percentage}%`])
    );
    showToast("Faculty report downloaded!", "success");
}

async function loadFacultyStudents(page = 1) {
    const tbody = document.getElementById("facStudentsTableBody");
    tbody.innerHTML = `<tr><td colspan="6"><div class="loader-bar">Loading students...</div></td></tr>`;
    const { className, section } = parseSectionVal(document.getElementById("facStudentsSectionSelect").value);
    const search = document.getElementById("facStudentsSearch").value.trim();

    const params = new URLSearchParams({ page, limit: 15 });
    if (className) params.set("className", className);
    if (section) params.set("section", section);
    if (search) params.set("search", search);

    try {
        const data = await apiFetch(`/faculty/students?${params.toString()}`);
        if (data.students.length === 0) {
            tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state">No students found in your assigned sections.</div></td></tr>`;
        } else {
            tbody.innerHTML = data.students
                .map(
                    (s) => `
                <tr>
                    <td><strong>${escapeHtml(s.name)}</strong></td>
                    <td>${escapeHtml(s.register_number || "—")}</td>
                    <td>${escapeHtml(s.class_name)}-${escapeHtml(s.section)}</td>
                    <td>${s.presentDays} / ${s.totalDays}</td>
                    <td><span class="badge ${s.percentage >= 75 ? "badge-present" : "badge-absent"}">${s.percentage}%</span></td>
                    <td><button class="btn btn-soft btn-sm" onclick="viewStudentHistoryModal(${s.id})">History</button></td>
                </tr>`
                )
                .join("");
        }
        renderPagination("facStudentsPagination", data.pagination, loadFacultyStudents);
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state">${escapeHtml(err.message)}</div></td></tr>`;
    }
}

async function viewStudentHistoryModal(studentId) {
    const body = document.getElementById("stuHistoryModalBody");
    body.innerHTML = `<div class="loader-bar">Loading student history...</div>`;
    openModal("studentHistoryModal");
    try {
        const data = await apiFetch(`/faculty/students/${studentId}/history`);
        document.getElementById("stuHistoryModalTitle").textContent = `${data.student.name} (${data.student.class_name}-${data.student.section})`;
        body.innerHTML = `
            <p style="margin-bottom:14px; color:var(--text-muted);">Overall: <strong>${data.summary.percentage}%</strong> (${data.summary.presentDays}/${data.summary.totalDays} present)</p>
            ${
                data.records.length === 0
                    ? `<div class="empty-state">No attendance records yet.</div>`
                    : `<div class="table-responsive"><table>
                        <thead><tr><th>Date</th><th>Subject</th><th>Status</th><th>Marked By</th></tr></thead>
                        <tbody>${data.records.map((r) => `<tr><td>${escapeHtml(r.attendance_date)}</td><td>${escapeHtml(r.subject)}</td><td><span class="badge ${r.status === "Present" ? "badge-present" : "badge-absent"}">${escapeHtml(r.status)}</span></td><td>${escapeHtml(r.marked_by_name || "Faculty")}</td></tr>`).join("")}</tbody>
                      </table></div>`
            }
        `;
    } catch (err) {
        body.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    }
}

// ==================== ADMIN PORTAL ====================
async function loadAdminDashboard() {
    try {
        const data = await apiFetch("/admin/dashboard");
        document.getElementById("admTotalStudents").textContent = data.totalStudents;
        document.getElementById("admTotalFaculty").textContent = data.totalFaculty;
        document.getElementById("admTotalClasses").textContent = data.totalClasses;
        document.getElementById("admOverallPct").textContent = `${data.overallPercentage}%`;

        document.getElementById("admWeeklyAbsentBadge").textContent = `${data.weeklyAbsentees.length}`;
        const absWrap = document.getElementById("admWeeklyAbsenteesWrap");
        if (data.weeklyAbsentees.length === 0) {
            absWrap.innerHTML = `<div class="empty-state">No absentees recorded this week across college.</div>`;
        } else {
            absWrap.innerHTML = `
                <div class="table-responsive"><table>
                    <thead><tr><th>Date</th><th>Student</th><th>Class/Sec</th><th>Subject</th></tr></thead>
                    <tbody>${data.weeklyAbsentees.map((a) => `
                        <tr>
                            <td>${escapeHtml(a.attendance_date)}</td>
                            <td>${escapeHtml(a.student_name)}</td>
                            <td>${escapeHtml(a.class_name)}-${escapeHtml(a.section)}</td>
                            <td><span class="badge badge-absent">${escapeHtml(a.subject)}</span></td>
                        </tr>`).join("")}
                    </tbody>
                </table></div>
            `;
        }

        const actWrap = document.getElementById("admRecentActivityWrap");
        if (data.recentActivity.length === 0) {
            actWrap.innerHTML = `<div class="empty-state">No recent attendance activity.</div>`;
        } else {
            actWrap.innerHTML = `
                <div class="table-responsive"><table>
                    <thead><tr><th>Date</th><th>Student</th><th>Subject</th><th>Status</th></tr></thead>
                    <tbody>${data.recentActivity.map((r) => `
                        <tr>
                            <td>${escapeHtml(r.attendance_date)}</td>
                            <td>${escapeHtml(r.student_name)}</td>
                            <td>${escapeHtml(r.subject)}</td>
                            <td><span class="badge ${r.status === "Present" ? "badge-present" : "badge-absent"}">${escapeHtml(r.status)}</span></td>
                        </tr>`).join("")}
                    </tbody>
                </table></div>
            `;
        }
    } catch (err) {
        showToast(err.message, "error");
    }
}

async function loadAdminUsers(role, page = 1) {
    const tbodyId = role === "student" ? "admStudentsTableBody" : "admFacultyTableBody";
    const pagId = role === "student" ? "admStudentsPagination" : "admFacultyPagination";
    const colSpan = role === "student" ? 6 : 5;
    const tbody = document.getElementById(tbodyId);
    tbody.innerHTML = `<tr><td colspan="${colSpan}"><div class="loader-bar">Loading ${role}s...</div></td></tr>`;

    const params = new URLSearchParams({ role, page, limit: 15 });
    if (role === "student") {
        const s = document.getElementById("admStuSearch").value.trim();
        const c = document.getElementById("admStuClassFilter").value.trim();
        const sec = document.getElementById("admStuSectionFilter").value.trim();
        if (s) params.set("search", s);
        if (c) params.set("className", c);
        if (sec) params.set("section", sec);
    } else {
        const s = document.getElementById("admFacSearch").value.trim();
        if (s) params.set("search", s);
    }

    try {
        const data = await apiFetch(`/admin/users?${params.toString()}`);
        if (role === "faculty" && page === 1 && !document.getElementById("admFacSearch").value.trim()) {
            cachedFacultyList = data.users;
        }
        if (data.users.length === 0) {
            tbody.innerHTML = `<tr><td colspan="${colSpan}"><div class="empty-state">No ${role} accounts found.</div></td></tr>`;
        } else {
            tbody.innerHTML = data.users
                .map((u) => {
                    const userJson = escapeHtml(JSON.stringify(u));
                    if (role === "student") {
                        return `
                        <tr>
                            <td><strong>${escapeHtml(u.name)}</strong></td>
                            <td>${escapeHtml(u.email)}</td>
                            <td>${escapeHtml(u.register_number || "—")}</td>
                            <td>${escapeHtml(u.class_name || "—")}-${escapeHtml(u.section || "—")}</td>
                            <td>${escapeHtml(u.department || "—")}</td>
                            <td>
                                <button class="btn btn-soft btn-sm" onclick='openAdminUserModal("student", ${userJson})'>Edit</button>
                                <button class="btn btn-danger btn-sm" onclick="deleteAdminUser(${u.id}, 'student', '${escapeHtml(u.name)}')">Delete</button>
                            </td>
                        </tr>`;
                    }
                    const assigned = Array.isArray(u.assigned_sections)
                        ? u.assigned_sections.map((s) => `${s.class_name}-${s.section} (${s.subject || "General"})`).join(", ")
                        : u.class_name ? `${u.class_name}-${u.section}` : "Unassigned";
                    return `
                    <tr>
                        <td><strong>${escapeHtml(u.name)}</strong></td>
                        <td>${escapeHtml(u.email)}</td>
                        <td>${escapeHtml(u.department || "—")}</td>
                        <td>${escapeHtml(assigned)}</td>
                        <td>
                            <button class="btn btn-soft btn-sm" onclick='openAdminUserModal("faculty", ${userJson})'>Edit</button>
                            <button class="btn btn-danger btn-sm" onclick="deleteAdminUser(${u.id}, 'faculty', '${escapeHtml(u.name)}')">Delete</button>
                        </td>
                    </tr>`;
                })
                .join("");
        }
        renderPagination(pagId, data.pagination, (p) => loadAdminUsers(role, p));
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="${colSpan}"><div class="empty-state">${escapeHtml(err.message)}</div></td></tr>`;
    }
}

function openAdminUserModal(role, userObj = null) {
    document.getElementById("admUserId").value = userObj ? userObj.id : "";
    document.getElementById("admUserRole").value = role;
    document.getElementById("adminUserModalTitle").textContent = userObj
        ? `Edit ${role === "student" ? "Student" : "Faculty"}`
        : `Add ${role === "student" ? "Student" : "Faculty"}`;
    document.getElementById("admUserName").value = userObj ? userObj.name : "";
    document.getElementById("admUserEmail").value = userObj ? userObj.email : "";
    document.getElementById("admUserPassword").value = "";
    document.getElementById("admUserPassword").required = !userObj;
    document.getElementById("admUserPwdHint").textContent = userObj ? "(leave blank to keep unchanged)" : "(required)";
    document.getElementById("admUserRegNo").value = userObj?.register_number || "";
    document.getElementById("admUserDept").value = userObj?.department || "";
    document.getElementById("admUserClass").value = userObj?.class_name || "";
    document.getElementById("admUserSection").value = userObj?.section || "";
    document.getElementById("admUserSubject").value = "";

    document.getElementById("admUserRegGroup").classList.toggle("hidden", role !== "student");
    document.getElementById("admUserSubjectGroup").classList.toggle("hidden", role !== "faculty" || Boolean(userObj));
    openModal("adminUserModal");
}

async function saveAdminUser(e) {
    e.preventDefault();
    const id = document.getElementById("admUserId").value;
    const role = document.getElementById("admUserRole").value;
    const payload = {
        role,
        name: document.getElementById("admUserName").value.trim(),
        email: document.getElementById("admUserEmail").value.trim(),
        password: document.getElementById("admUserPassword").value,
        registerNumber: document.getElementById("admUserRegNo").value.trim(),
        department: document.getElementById("admUserDept").value.trim(),
        className: document.getElementById("admUserClass").value.trim(),
        section: document.getElementById("admUserSection").value.trim(),
        subject: document.getElementById("admUserSubject").value.trim()
    };

    try {
        const res = id
            ? await apiFetch(`/admin/users/${id}`, { method: "PUT", body: JSON.stringify(payload) })
            : await apiFetch("/admin/users", { method: "POST", body: JSON.stringify(payload) });
        closeModal("adminUserModal");
        showToast(res.message, "success");
        loadAdminUsers(role, 1);
    } catch (err) {
        showToast(err.message, "error");
    }
}

function deleteAdminUser(id, role, name) {
    confirmAction(
        `Delete ${role === "student" ? "Student" : "Faculty"}`,
        `Are you sure you want to permanently delete "${name}"? This will also remove their attendance records.`,
        async () => {
            try {
                const res = await apiFetch(`/admin/users/${id}`, { method: "DELETE" });
                showToast(res.message, "success");
                loadAdminUsers(role, 1);
            } catch (err) {
                showToast(err.message, "error");
            }
        }
    );
}

async function loadAdminClasses() {
    const tbody = document.getElementById("admClassesTableBody");
    tbody.innerHTML = `<tr><td colspan="6"><div class="loader-bar">Loading classes...</div></td></tr>`;
    try {
        const [clsRes, facRes] = await Promise.all([
            apiFetch("/admin/classes"),
            apiFetch("/admin/users?role=faculty&limit=100")
        ]);
        cachedFacultyList = facRes.users || [];
        if (clsRes.classes.length === 0) {
            tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state">No classes created yet. Click "+ Add Class / Section" to create one.</div></td></tr>`;
        } else {
            tbody.innerHTML = clsRes.classes
                .map((c) => {
                    const clsJson = escapeHtml(JSON.stringify(c));
                    return `
                    <tr>
                        <td><strong>${escapeHtml(c.class_name)}</strong></td>
                        <td>${escapeHtml(c.section)}</td>
                        <td>${escapeHtml(c.subject)}</td>
                        <td>${c.faculty_name ? escapeHtml(c.faculty_name) : `<span class="badge badge-warning">Unassigned</span>`}</td>
                        <td>${c.student_count}</td>
                        <td>
                            <button class="btn btn-soft btn-sm" onclick='openAdminClassModal(${clsJson})'>Edit / Assign</button>
                            <button class="btn btn-danger btn-sm" onclick="deleteAdminClass(${c.id}, '${escapeHtml(c.class_name)}-${escapeHtml(c.section)}')">Delete</button>
                        </td>
                    </tr>`;
                })
                .join("");
        }
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state">${escapeHtml(err.message)}</div></td></tr>`;
    }
}

function openAdminClassModal(clsObj = null) {
    document.getElementById("admClassId").value = clsObj ? clsObj.id : "";
    document.getElementById("adminClassModalTitle").textContent = clsObj ? "Edit Class / Assign Faculty" : "Add Class / Section";
    document.getElementById("admClassName").value = clsObj ? clsObj.class_name : "";
    document.getElementById("admClassSection").value = clsObj ? clsObj.section : "";
    document.getElementById("admClassSubject").value = clsObj ? clsObj.subject : "";

    const sel = document.getElementById("admClassFacultySelect");
    sel.innerHTML = `<option value="">-- Unassigned --</option>` +
        cachedFacultyList.map((f) => `<option value="${f.id}">${escapeHtml(f.name)} (${escapeHtml(f.email)})</option>`).join("");
    sel.value = clsObj?.faculty_id ? String(clsObj.faculty_id) : "";
    openModal("adminClassModal");
}

async function saveAdminClass(e) {
    e.preventDefault();
    const id = document.getElementById("admClassId").value;
    const payload = {
        className: document.getElementById("admClassName").value.trim(),
        section: document.getElementById("admClassSection").value.trim(),
        subject: document.getElementById("admClassSubject").value.trim(),
        facultyId: document.getElementById("admClassFacultySelect").value || null
    };

    try {
        const res = id
            ? await apiFetch(`/admin/classes/${id}`, { method: "PUT", body: JSON.stringify(payload) })
            : await apiFetch("/admin/classes", { method: "POST", body: JSON.stringify(payload) });
        closeModal("adminClassModal");
        showToast(res.message, "success");
        loadAdminClasses();
    } catch (err) {
        showToast(err.message, "error");
    }
}

function deleteAdminClass(id, label) {
    confirmAction("Delete Class", `Are you sure you want to delete class "${label}"?`, async () => {
        try {
            const res = await apiFetch(`/admin/classes/${id}`, { method: "DELETE" });
            showToast(res.message, "success");
            loadAdminClasses();
        } catch (err) {
            showToast(err.message, "error");
        }
    });
}

async function loadAdminAttendance(page = 1) {
    const tbody = document.getElementById("admAttendanceTableBody");
    tbody.innerHTML = `<tr><td colspan="7"><div class="loader-bar">Loading college attendance...</div></td></tr>`;

    const params = new URLSearchParams({ page, limit: 20 });
    const date = document.getElementById("admAttDate").value;
    const className = document.getElementById("admAttClass").value.trim();
    const section = document.getElementById("admAttSection").value.trim();
    const subject = document.getElementById("admAttSubject").value.trim();
    const status = document.getElementById("admAttStatus").value;
    const search = document.getElementById("admAttSearch").value.trim();
    if (date) params.set("date", date);
    if (className) params.set("className", className);
    if (section) params.set("section", section);
    if (subject) params.set("subject", subject);
    if (status) params.set("status", status);
    if (search) params.set("search", search);

    try {
        const data = await apiFetch(`/admin/attendance/records?${params.toString()}`);
        if (data.records.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7"><div class="empty-state">No attendance records match your filters.</div></td></tr>`;
        } else {
            tbody.innerHTML = data.records
                .map(
                    (r) => `
                <tr>
                    <td>${escapeHtml(r.attendance_date)}</td>
                    <td><strong>${escapeHtml(r.student_name)}</strong></td>
                    <td>${escapeHtml(r.register_number || "—")}</td>
                    <td>${escapeHtml(r.class_name)}-${escapeHtml(r.section)}</td>
                    <td>${escapeHtml(r.subject)}</td>
                    <td><span class="badge ${r.status === "Present" ? "badge-present" : "badge-absent"}">${escapeHtml(r.status)}</span></td>
                    <td>
                        <button class="btn btn-soft btn-sm" onclick="toggleAdminRecord(${r.id}, '${r.status === "Present" ? "Absent" : "Present"}')">
                            Mark ${r.status === "Present" ? "Absent" : "Present"}
                        </button>
                    </td>
                </tr>`
                )
                .join("");
        }
        renderPagination("admAttendancePagination", data.pagination, loadAdminAttendance);
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="7"><div class="empty-state">${escapeHtml(err.message)}</div></td></tr>`;
    }
}

async function toggleAdminRecord(id, newStatus) {
    try {
        const res = await apiFetch(`/admin/attendance/${id}`, {
            method: "PUT",
            body: JSON.stringify({ status: newStatus })
        });
        showToast(res.message, "success");
        loadAdminAttendance(1);
    } catch (err) {
        showToast(err.message, "error");
    }
}

async function loadAdminReports() {
    const wrap = document.getElementById("admReportsContent");
    wrap.innerHTML = `<div class="loader-bar">Generating college report...</div>`;

    const period = document.getElementById("admReportPeriod").value;
    const date = document.getElementById("admReportDate").value || getTodayStr();
    const className = document.getElementById("admReportClass").value.trim();
    const section = document.getElementById("admReportSection").value.trim();
    const subject = document.getElementById("admReportSubject").value.trim();
    const below75 = document.getElementById("admReportBelow75").checked;

    const params = new URLSearchParams({ period, date, below75: String(below75) });
    if (className) params.set("className", className);
    if (section) params.set("section", section);
    if (subject) params.set("subject", subject);

    try {
        const data = await apiFetch(`/admin/reports?${params.toString()}`);
        lastAdminReport = data;
        wrap.innerHTML = renderReportSummaryHtml(data);
    } catch (err) {
        wrap.innerHTML = `<div class="empty-state">${escapeHtml(err.message)}</div>`;
    }
}

function downloadAdminReportCSV() {
    if (!lastAdminReport) return showToast("Generate a report first.", "warning");
    downloadCsv(
        `attendify_college_report_${lastAdminReport.startDate}_to_${lastAdminReport.endDate}.csv`,
        ["Student Name", "Register No", "Class", "Section", "Total", "Present", "Absent", "Percentage"],
        lastAdminReport.students.map((s) => [s.name, s.register_number || "", s.class_name, s.section, s.totalDays, s.presentDays, s.absentDays, `${s.percentage}%`])
    );
    showToast("College report downloaded!", "success");
}

function renderReportSummaryHtml(data) {
    const s = data.summary;
    const dailyChart = data.dailyBreakdown.length
        ? `<div class="chart-bars" style="margin-bottom:20px;">
            ${data.dailyBreakdown.map((d) => {
                const pct = d.total === 0 ? 0 : Math.round((d.present / d.total) * 100);
                return `
                    <div class="chart-bar-col">
                        <div class="chart-bar-track"><div class="chart-bar-fill" style="height:${Math.max(8, pct)}%;"></div></div>
                        <span class="chart-bar-label">${escapeHtml(d.attendance_date.slice(5))} (${pct}%)</span>
                    </div>`;
            }).join("")}
          </div>`
        : "";

    const absenteesHtml = data.absentees.length === 0
        ? `<div class="empty-state" style="margin-bottom:18px;">No absentees recorded in this period.</div>`
        : `<div class="table-responsive" style="margin-bottom:20px;"><table>
            <thead><tr><th>Date</th><th>Student</th><th>Reg No</th><th>Class / Sec</th><th>Subject</th></tr></thead>
            <tbody>${data.absentees.map((a) => `
                <tr>
                    <td>${escapeHtml(a.attendance_date)}</td>
                    <td><strong>${escapeHtml(a.student_name)}</strong></td>
                    <td>${escapeHtml(a.register_number || "—")}</td>
                    <td>${escapeHtml(a.class_name)}-${escapeHtml(a.section)}</td>
                    <td><span class="badge badge-absent">${escapeHtml(a.subject)}</span></td>
                </tr>`).join("")}
            </tbody>
          </table></div>`;

    const studentsHtml = data.students.length === 0
        ? `<div class="empty-state">No students match the selected criteria.</div>`
        : `<div class="table-responsive"><table>
            <thead><tr><th>Name</th><th>Reg No</th><th>Class / Sec</th><th>Present</th><th>Absent</th><th>Total</th><th>Percentage</th></tr></thead>
            <tbody>${data.students.map((st) => `
                <tr>
                    <td><strong>${escapeHtml(st.name)}</strong></td>
                    <td>${escapeHtml(st.register_number || "—")}</td>
                    <td>${escapeHtml(st.class_name)}-${escapeHtml(st.section)}</td>
                    <td style="color:var(--success); font-weight:600;">${st.presentDays}</td>
                    <td style="color:var(--danger); font-weight:600;">${st.absentDays}</td>
                    <td>${st.totalDays}</td>
                    <td><span class="badge ${st.percentage >= 75 ? "badge-present" : "badge-absent"}">${st.percentage}%</span></td>
                </tr>`).join("")}
            </tbody>
          </table></div>`;

    return `
        <div class="stats-grid">
            <div class="stat-card"><div class="stat-label">Period</div><div style="font-weight:700;">${data.startDate} to ${data.endDate}</div></div>
            <div class="stat-card"><div class="stat-label">Present Entries</div><div class="stat-value" style="color:var(--success);">${s.presentCount}</div></div>
            <div class="stat-card"><div class="stat-label">Absent Entries</div><div class="stat-value" style="color:var(--danger);">${s.absentCount}</div></div>
            <div class="stat-card"><div class="stat-label">Overall %</div><div class="stat-value" style="color:var(--primary);">${s.overallPercentage}%</div></div>
        </div>
        ${dailyChart}
        <h4 style="margin-bottom:10px;">Absentees List (${data.absentees.length})</h4>
        ${absenteesHtml}
        <h4 style="margin-bottom:10px;">Student Attendance Summary (${data.students.length})</h4>
        ${studentsHtml}
    `;
}

// ==================== BOOTSTRAP ====================
(async function initApp() {
    if (authToken) {
        try {
            const res = await apiFetch("/auth/me");
            currentUser = res.user;
            enterDashboard();
            return;
        } catch (_err) {
            authToken = null;
            localStorage.removeItem("attendify_token");
        }
    }
    showLanding();
})();
