// =========================================================
// ATTENDIFY FRONTEND - CONNECTED TO EXPRESS + MYSQL API
// =========================================================

const API_BASE = window.location.protocol === "file:" ? "http://localhost:3000/api" : "/api";
const TOKEN_STORAGE_KEY = "attendifyToken";

let currentUser = null;
let selectedProfileImage = null;
let markSheetState = {
    className: "",
    section: "",
    date: "",
    students: [],
    selections: new Map()
};
let manageRecordsCache = [];
let latestReportData = null;
let confirmResolver = null;
let studentSearchTimer = null;

// =========================================================
// UTILITIES & NOTIFICATIONS
// =========================================================

function getAuthToken() {
    return sessionStorage.getItem(TOKEN_STORAGE_KEY);
}

function setAuthToken(token) {
    if (token) {
        sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
        sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
}

async function apiRequest(endpoint, options = {}) {
    const token = getAuthToken();
    const headers = {
        "Content-Type": "application/json",
        ...(options.headers || {})
    };
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    const response = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers
    });

    const contentType = response.headers.get("content-type") || "";
    const data = contentType.includes("application/json") ? await response.json() : {};

    if (!response.ok) {
        if (response.status === 401 && currentUser) {
            logout(false);
            showToast("Session expired. Please log in again.", "warning");
        }
        throw new Error(data.error || `Request failed (${response.status})`);
    }
    return data;
}

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function getToday() {
    const today = new Date();
    const year = today.getFullYear();
    const month = String(today.getMonth() + 1).padStart(2, "0");
    const day = String(today.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function formatDateTime(value) {
    if (!value) return "--";
    const dt = new Date(String(value).replace(" ", "T"));
    if (Number.isNaN(dt.getTime())) return String(value);
    return dt.toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}

function showToast(message, type = "success") {
    const container = document.getElementById("toastContainer");
    if (!container) return;

    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
        toast.remove();
    }, 4000);
}

function showInlineAlert(elementId, message, type = "success") {
    const el = document.getElementById(elementId);
    if (!el) return;
    if (!message) {
        el.className = "inline-alert hidden";
        el.textContent = "";
        return;
    }
    el.className = `inline-alert ${type}`;
    el.textContent = message;
}

function hideInlineAlert(elementId) {
    showInlineAlert(elementId, "", "success");
}

function openConfirmModal({ title, message, confirmLabel = "Confirm" }) {
    document.getElementById("confirmTitle").textContent = title || "Confirm Action";
    document.getElementById("confirmMessage").textContent = message || "Are you sure?";
    document.getElementById("confirmOkBtn").textContent = confirmLabel;
    document.getElementById("confirmModal").classList.remove("hidden");

    return new Promise((resolve) => {
        confirmResolver = resolve;
    });
}

function resolveConfirmModal(accepted) {
    document.getElementById("confirmModal").classList.add("hidden");
    if (confirmResolver) {
        const resolver = confirmResolver;
        confirmResolver = null;
        resolver(Boolean(accepted));
    }
}

// =========================================================
// PAGE NAVIGATION & AUTH
// =========================================================

function hideAll() {
    document.querySelectorAll(".page").forEach((page) => {
        page.classList.add("hidden");
    });
}

function showHome() {
    hideAll();
    document.getElementById("homePage").classList.remove("hidden");
}

function showLogin() {
    hideAll();
    hideInlineAlert("loginAlert");
    document.getElementById("loginPage").classList.remove("hidden");
}

function showSignup() {
    hideAll();
    hideInlineAlert("signupAlert");
    toggleSignupAcademicFields();
    document.getElementById("signupPage").classList.remove("hidden");
}

function toggleSignupAcademicFields() {
    const role = document.getElementById("signupRole").value;
    const academicWrap = document.getElementById("signupAcademicFields");
    const regGroup = document.getElementById("signupRegisterGroup");
    const regInput = document.getElementById("signupRegisterNumber");
    const classInput = document.getElementById("signupClass");
    const sectionInput = document.getElementById("signupSection");

    regInput.required = false;
    classInput.required = false;
    sectionInput.required = false;

    if (role === "admin") {
        academicWrap.classList.add("hidden");
    } else if (role === "faculty") {
        academicWrap.classList.remove("hidden");
        regGroup.classList.add("hidden");
    } else {
        academicWrap.classList.remove("hidden");
        regGroup.classList.remove("hidden");
    }
}

async function signup(event) {
    event.preventDefault();
    hideInlineAlert("signupAlert");

    const name = document.getElementById("signupName").value.trim();
    const email = document.getElementById("signupEmail").value.trim().toLowerCase();
    const password = document.getElementById("signupPassword").value;
    const role = document.getElementById("signupRole").value;
    const registerNumber = document.getElementById("signupRegisterNumber").value.trim();
    const className = document.getElementById("signupClass").value.trim();
    const section = document.getElementById("signupSection").value.trim();

    try {
        const res = await apiRequest("/auth/signup", {
            method: "POST",
            body: JSON.stringify({
                name,
                email,
                password,
                role,
                registerNumber,
                className,
                section
            })
        });

        document.querySelector("#signupPage form").reset();
        showToast(res.message || "Account created successfully!", "success");
        showLogin();
    } catch (err) {
        showInlineAlert("signupAlert", err.message, "error");
    }
}

async function login(event) {
    event.preventDefault();
    hideInlineAlert("loginAlert");

    const email = document.getElementById("loginEmail").value.trim().toLowerCase();
    const password = document.getElementById("loginPassword").value;
    const role = document.getElementById("loginRole").value;

    try {
        const data = await apiRequest("/auth/login", {
            method: "POST",
            body: JSON.stringify({ email, password, role })
        });

        setAuthToken(data.token);
        currentUser = data.user;
        document.querySelector("#loginPage form").reset();
        showToast(`Welcome back, ${currentUser.name}!`, "success");
        await openDashboard();
    } catch (err) {
        showInlineAlert("loginAlert", err.message, "error");
    }
}

function logout(showNotice = true) {
    setAuthToken(null);
    currentUser = null;
    closeProfileMenu();
    showHome();
    if (showNotice) {
        showToast("Logged out successfully.", "success");
    }
}

// =========================================================
// DASHBOARD INITIALIZATION (ROLE-AWARE)
// =========================================================

async function openDashboard() {
    if (!currentUser) return;

    hideAll();
    document.getElementById("dashboardPage").classList.remove("hidden");
    updateProfileDisplay();

    const defaultNavMenu = document.getElementById("defaultNavMenu");
    const facultyNavMenu = document.getElementById("facultyNavMenu");

    const dashboardSection = document.getElementById("dashboardSection");
    const attendanceSection = document.getElementById("attendanceSection");
    const reportsSection = document.getElementById("reportsSection");

    const facultySections = [
        "facultyDashboardSection",
        "facultyMarkSection",
        "facultyManageSection",
        "facultyReportsSection",
        "facultyStudentsSection"
    ];

    // Hide all content sections initially
    dashboardSection.classList.add("hidden");
    attendanceSection.classList.add("hidden");
    reportsSection.classList.add("hidden");
    facultySections.forEach((id) => document.getElementById(id).classList.add("hidden"));

    if (currentUser.role === "faculty") {
        defaultNavMenu.classList.add("hidden");
        facultyNavMenu.classList.remove("hidden");
        initFacultyFilters();
        await showFacultySection("facultyDashboard");
        return;
    }

    // Student & Admin behavior preserved
    defaultNavMenu.classList.remove("hidden");
    facultyNavMenu.classList.add("hidden");

    document.getElementById("welcomeText").textContent = `Welcome, ${currentUser.name}!`;

    const adminMarkSection = document.getElementById("adminMarkSection");
    const adminSection = document.getElementById("adminSection");
    adminMarkSection.classList.add("hidden");
    adminSection.classList.add("hidden");

    if (currentUser.role === "admin") {
        adminMarkSection.classList.remove("hidden");
        adminSection.classList.remove("hidden");
        const today = getToday();
        const dateEl = document.getElementById("attendanceDate");
        dateEl.value = today;
        dateEl.max = today;
        await Promise.all([loadAdminStudents(), loadAdminUsers()]);
    }

    showSection("dashboard");
    await displayStudentOrAdminAttendance();
}

// =========================================================
// STUDENT & ADMIN EXISTING DASHBOARD (MYSQL-BACKED)
// =========================================================

async function loadAdminStudents() {
    try {
        const data = await apiRequest("/admin/students");
        const select = document.getElementById("studentSelect");
        select.innerHTML = "";

        if (data.students.length === 0) {
            const opt = document.createElement("option");
            opt.value = "";
            opt.textContent = "No students registered";
            select.appendChild(opt);
            return;
        }

        data.students.forEach((student) => {
            const opt = document.createElement("option");
            opt.value = student.id;
            const labelMeta = student.class_name ? ` (${student.class_name}-${student.section || ""})` : "";
            opt.textContent = `${student.name}${labelMeta}`;
            select.appendChild(opt);
        });

        select.onchange = displayStudentOrAdminAttendance;
    } catch (err) {
        showToast(err.message, "error");
    }
}

async function loadAdminUsers() {
    try {
        const data = await apiRequest("/admin/users");
        const table = document.getElementById("usersTable");
        table.innerHTML = "";

        data.users.forEach((user) => {
            const row = document.createElement("tr");
            const classInfo = user.class_name
                ? `${user.class_name}${user.section ? "-" + user.section : ""}`
                : "--";
            row.innerHTML = `
                <td>${escapeHtml(user.name)}</td>
                <td>${escapeHtml(user.email)}</td>
                <td>${escapeHtml(user.role.toUpperCase())}</td>
                <td>${escapeHtml(classInfo)}</td>
            `;
            table.appendChild(row);
        });
    } catch (err) {
        showToast(err.message, "error");
    }
}

async function markAdminAttendance() {
    hideInlineAlert("adminMarkAlert");
    const studentId = document.getElementById("studentSelect").value;
    const date = document.getElementById("attendanceDate").value;
    const status = document.getElementById("attendanceStatus").value;

    if (!studentId || !date) {
        showInlineAlert("adminMarkAlert", "Please select a student and date.", "error");
        return;
    }

    try {
        const res = await apiRequest("/admin/attendance", {
            method: "POST",
            body: JSON.stringify({ studentId: Number(studentId), date, status })
        });
        showInlineAlert("adminMarkAlert", res.message, "success");
        await displayStudentOrAdminAttendance();
    } catch (err) {
        showInlineAlert("adminMarkAlert", err.message, "error");
    }
}

async function displayStudentOrAdminAttendance() {
    if (!currentUser || currentUser.role === "faculty") return;

    try {
        let data;
        if (currentUser.role === "admin") {
            const studentId = document.getElementById("studentSelect").value;
            if (!studentId) {
                renderWeeklyTable([], { present: 0, absent: 0, percentage: 0 });
                return;
            }
            data = await apiRequest(`/admin/attendance/weekly?studentId=${encodeURIComponent(studentId)}`);
        } else {
            data = await apiRequest("/student/weekly");
        }

        renderWeeklyTable(data.records, data.summary);
    } catch (err) {
        showToast(err.message, "error");
    }
}

function renderWeeklyTable(records, summary) {
    const table = document.getElementById("attendanceTable");
    table.innerHTML = "";

    records.forEach((item) => {
        const row = document.createElement("tr");
        const statusClass =
            item.status === "Present"
                ? "present"
                : item.status === "Absent"
                    ? "absent"
                    : "not-marked";

        row.innerHTML = `
            <td>${escapeHtml(item.day)}</td>
            <td>${escapeHtml(item.date)}</td>
            <td class="${statusClass}">${escapeHtml(item.status)}</td>
        `;
        table.appendChild(row);
    });

    document.getElementById("presentCount").textContent = summary.present;
    document.getElementById("absentCount").textContent = summary.absent;
    document.getElementById("percentage").textContent = `${summary.percentage}%`;
}

function showSection(section) {
    const sections = ["dashboard", "attendance", "reports"];
    sections.forEach((item) => {
        document.getElementById(`${item}Section`).classList.add("hidden");
        document.getElementById(`${item}Link`).classList.remove("active");
    });

    document.getElementById(`${section}Section`).classList.remove("hidden");
    document.getElementById(`${section}Link`).classList.add("active");

    const titles = {
        dashboard: "Dashboard",
        attendance: "Attendance",
        reports: "Reports"
    };
    document.getElementById("pageTitle").textContent = titles[section];
    document.getElementById("pageSubtitle").textContent = "Welcome to your attendance overview.";

    if (section === "reports") {
        document.getElementById("reportPresent").textContent =
            document.getElementById("presentCount").textContent;
        document.getElementById("reportAbsent").textContent =
            document.getElementById("absentCount").textContent;
        document.getElementById("reportPercentage").textContent =
            document.getElementById("percentage").textContent;
    }
}

// =========================================================
// FACULTY MODULE: NAVIGATION & AUTHORIZED CLASS/SECTION DROPDOWNS
// =========================================================

function getFacultyAuthorizedSections() {
    return Array.isArray(currentUser?.authorized_sections)
        ? currentUser.authorized_sections
        : [];
}

function getUniqueAuthorizedClasses() {
    const seen = new Set();
    const classes = [];
    getFacultyAuthorizedSections().forEach((item) => {
        if (!seen.has(item.class_name)) {
            seen.add(item.class_name);
            classes.push(item.class_name);
        }
    });
    return classes;
}

function getAuthorizedSectionsForClass(className, includeAllOption = false) {
    const sections = getFacultyAuthorizedSections();
    const filtered = className
        ? sections.filter((s) => s.class_name === className)
        : sections;
    const unique = [...new Set(filtered.map((s) => s.section))];
    return includeAllOption ? ["", ...unique] : unique;
}

function populateSelectOptions(selectId, values, allLabel = null) {
    const select = document.getElementById(selectId);
    if (!select) return;
    select.innerHTML = "";

    values.forEach((val) => {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = val === "" ? (allLabel || "All") : val;
        select.appendChild(opt);
    });
}

function initFacultyFilters() {
    const today = getToday();
    const classes = getUniqueAuthorizedClasses();

    // Mark Attendance selectors (strictly specific class + section)
    populateSelectOptions("markClassSelect", classes);
    onMarkClassChange();
    const markDateInput = document.getElementById("markDateInput");
    markDateInput.value = today;
    markDateInput.max = today;

    // Manage Attendance selectors
    populateSelectOptions("manageClassSelect", ["", ...classes], "All Classes");
    onManageClassChange();
    const manageDateInput = document.getElementById("manageDateInput");
    manageDateInput.value = today;
    manageDateInput.max = today;

    // Reports selectors
    populateSelectOptions("reportClassSelect", ["", ...classes], "All Classes");
    onReportClassChange();
    const reportDateInput = document.getElementById("reportDateInput");
    reportDateInput.value = today;
    reportDateInput.max = today;

    // Students selectors
    populateSelectOptions("studentsClassSelect", ["", ...classes], "All Classes");
    onStudentsClassChange();
}

function onMarkClassChange() {
    const selectedClass = document.getElementById("markClassSelect").value;
    const sections = getAuthorizedSectionsForClass(selectedClass, false);
    populateSelectOptions("markSectionSelect", sections);
}

function onManageClassChange() {
    const selectedClass = document.getElementById("manageClassSelect").value;
    const sections = getAuthorizedSectionsForClass(selectedClass, true);
    populateSelectOptions("manageSectionSelect", sections, "All Sections");
}

function onReportClassChange() {
    const selectedClass = document.getElementById("reportClassSelect").value;
    const sections = getAuthorizedSectionsForClass(selectedClass, true);
    populateSelectOptions("reportSectionSelect", sections, "All Sections");
}

function onStudentsClassChange() {
    const selectedClass = document.getElementById("studentsClassSelect").value;
    const sections = getAuthorizedSectionsForClass(selectedClass, true);
    populateSelectOptions("studentsSectionSelect", sections, "All Sections");
}

async function showFacultySection(sectionKey) {
    const map = {
        facultyDashboard: {
            sectionId: "facultyDashboardSection",
            linkId: "facultyDashboardLink",
            title: "Faculty Dashboard",
            subtitle: "Overview of today's attendance and recent activity."
        },
        facultyMark: {
            sectionId: "facultyMarkSection",
            linkId: "facultyMarkLink",
            title: "Mark Attendance",
            subtitle: "Record student attendance for your authorized class and section."
        },
        facultyManage: {
            sectionId: "facultyManageSection",
            linkId: "facultyManageLink",
            title: "Update & Manage Attendance",
            subtitle: "Review, search, and update previously saved attendance records."
        },
        facultyReports: {
            sectionId: "facultyReportsSection",
            linkId: "facultyReportsLink",
            title: "Attendance Reports",
            subtitle: "Daily, weekly, and monthly attendance analytics & CSV export."
        },
        facultyStudents: {
            sectionId: "facultyStudentsSection",
            linkId: "facultyStudentsLink",
            title: "Student Directory",
            subtitle: "Search assigned students and view individual attendance history."
        }
    };

    Object.values(map).forEach((cfg) => {
        document.getElementById(cfg.sectionId).classList.add("hidden");
        document.getElementById(cfg.linkId).classList.remove("active");
    });

    const target = map[sectionKey];
    if (!target) return;

    document.getElementById(target.sectionId).classList.remove("hidden");
    document.getElementById(target.linkId).classList.add("active");
    document.getElementById("pageTitle").textContent = target.title;
    document.getElementById("pageSubtitle").textContent = target.subtitle;

    if (sectionKey === "facultyDashboard") {
        await loadFacultyDashboard();
    } else if (sectionKey === "facultyMark") {
        if (getFacultyAuthorizedSections().length > 0 && markSheetState.students.length === 0) {
            await loadMarkAttendanceSheet();
        }
    } else if (sectionKey === "facultyManage") {
        await loadManageRecords();
    } else if (sectionKey === "facultyReports") {
        await loadFacultyReports();
    } else if (sectionKey === "facultyStudents") {
        await loadFacultyStudents();
    }
}

// =========================================================
// 1. FACULTY DASHBOARD
// =========================================================

async function loadFacultyDashboard() {
    try {
        const data = await apiRequest("/faculty/dashboard");

        document.getElementById("facultyWelcomeText").textContent = `Welcome, ${currentUser.name}!`;

        const sectionTags = (data.authorizedSections || [])
            .map((s) => `${s.class_name}-${s.section}`)
            .join(", ");
        document.getElementById("facultyAssignedSummary").textContent = sectionTags
            ? `Authorized Sections: ${sectionTags}`
            : "No class or section is currently assigned to your account.";

        document.getElementById("facTotalStudents").textContent = data.totalStudents;
        document.getElementById("facPresentToday").textContent = data.presentToday;
        document.getElementById("facAbsentToday").textContent = data.absentToday;
        document.getElementById("facTodayPercentage").textContent = `${data.todayPercentage}%`;
        document.getElementById("facTodayDateLabel").textContent = `Date: ${data.today}`;
        document.getElementById("facMarkedCountLabel").textContent = `${data.markedToday} record(s) marked today`;

        const tbody = document.getElementById("facultyRecentTable");
        tbody.innerHTML = "";

        if (!data.recentActivity || data.recentActivity.length === 0) {
            tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">No recent attendance activity recorded yet.</td></tr>`;
            return;
        }

        data.recentActivity.forEach((item) => {
            const tr = document.createElement("tr");
            const badgeClass = item.status === "Present" ? "badge-present" : "badge-absent";
            tr.innerHTML = `
                <td>${escapeHtml(item.attendance_date)}</td>
                <td>${escapeHtml(item.register_number || "--")}</td>
                <td>${escapeHtml(item.student_name)}</td>
                <td>${escapeHtml(`${item.class_name}-${item.section}`)}</td>
                <td><span class="status-badge ${badgeClass}">${escapeHtml(item.status)}</span></td>
                <td>${escapeHtml(formatDateTime(item.updated_at))}</td>
            `;
            tbody.appendChild(tr);
        });
    } catch (err) {
        showToast(err.message, "error");
    }
}

// =========================================================
// 2. MARK ATTENDANCE
// =========================================================

async function loadMarkAttendanceSheet() {
    hideInlineAlert("markAlert");

    const className = document.getElementById("markClassSelect").value;
    const section = document.getElementById("markSectionSelect").value;
    const date = document.getElementById("markDateInput").value;

    if (!className || !section) {
        showInlineAlert("markAlert", "No authorized class and section selected.", "error");
        return;
    }
    if (!date) {
        showInlineAlert("markAlert", "Please select an attendance date.", "error");
        return;
    }
    if (date > getToday()) {
        showInlineAlert("markAlert", "Future dates cannot be selected for attendance.", "error");
        return;
    }

    try {
        const params = new URLSearchParams({ className, section, date });
        const data = await apiRequest(`/faculty/attendance/sheet?${params.toString()}`);

        markSheetState = {
            className: data.className,
            section: data.section,
            date: data.date,
            students: data.students,
            selections: new Map()
        };

        data.students.forEach((student) => {
            if (!student.existing_status) {
                markSheetState.selections.set(student.student_id, "Present");
            }
        });

        renderMarkAttendanceTable();
        document.getElementById("markSheetContainer").classList.remove("hidden");

        const alreadyMarkedCount = data.students.filter((s) => Boolean(s.existing_status)).length;
        if (data.students.length === 0) {
            showInlineAlert("markAlert", `No students found in Class ${className} - Section ${section}.`, "warning");
        } else if (alreadyMarkedCount === data.students.length) {
            showInlineAlert(
                "markAlert",
                `All students in ${className}-${section} already have attendance recorded for ${date}. Use Manage Attendance to edit existing records.`,
                "warning"
            );
        } else if (alreadyMarkedCount > 0) {
            showInlineAlert(
                "markAlert",
                `${alreadyMarkedCount} student(s) already recorded on ${date} (locked to prevent duplicates). You can mark the remaining unmarked students.`,
                "warning"
            );
        }
    } catch (err) {
        document.getElementById("markSheetContainer").classList.add("hidden");
        showInlineAlert("markAlert", err.message, "error");
    }
}

function renderMarkAttendanceTable() {
    const tbody = document.getElementById("markStudentsTable");
    tbody.innerHTML = "";

    if (markSheetState.students.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="empty-cell">No students found in this section.</td></tr>`;
        updateMarkLiveSummary();
        document.getElementById("saveAttendanceBtn").disabled = true;
        return;
    }

    let unmarkedCount = 0;

    markSheetState.students.forEach((student) => {
        const tr = document.createElement("tr");
        const isAlreadyMarked = Boolean(student.existing_status);
        if (!isAlreadyMarked) unmarkedCount += 1;

        const chosenStatus = isAlreadyMarked
            ? student.existing_status
            : (markSheetState.selections.get(student.student_id) || "Present");

        const stateBadge = isAlreadyMarked
            ? `<span class="status-badge badge-warning">Already Recorded (${escapeHtml(student.existing_status)})</span>`
            : `<span class="status-badge badge-neutral">Not Marked</span>`;

        const presentBtnClass = chosenStatus === "Present" ? "active-present" : "";
        const absentBtnClass = chosenStatus === "Absent" ? "active-absent" : "";

        tr.innerHTML = `
            <td>${escapeHtml(student.register_number || "--")}</td>
            <td>${escapeHtml(student.name)}</td>
            <td>${escapeHtml(student.email)}</td>
            <td>
                <div class="status-toggle-group">
                    <button type="button"
                            class="status-pill-btn ${presentBtnClass}"
                            ${isAlreadyMarked ? "disabled" : ""}
                            onclick="setStudentMarkStatus(${student.student_id}, 'Present')">
                        Present
                    </button>
                    <button type="button"
                            class="status-pill-btn ${absentBtnClass}"
                            ${isAlreadyMarked ? "disabled" : ""}
                            onclick="setStudentMarkStatus(${student.student_id}, 'Absent')">
                        Absent
                    </button>
                </div>
            </td>
            <td>${stateBadge}</td>
        `;
        tbody.appendChild(tr);
    });

    document.getElementById("saveAttendanceBtn").disabled = unmarkedCount === 0;
    updateMarkLiveSummary();
}

function setStudentMarkStatus(studentId, status) {
    markSheetState.selections.set(studentId, status);
    renderMarkAttendanceTable();
}

function markAllStudents(status) {
    let changed = 0;
    markSheetState.students.forEach((student) => {
        if (!student.existing_status) {
            markSheetState.selections.set(student.student_id, status);
            changed += 1;
        }
    });

    if (changed === 0) {
        showToast("All students on this date are already recorded.", "warning");
        return;
    }

    renderMarkAttendanceTable();
}

function updateMarkLiveSummary() {
    let present = 0;
    let absent = 0;

    markSheetState.students.forEach((student) => {
        const status = student.existing_status
            ? student.existing_status
            : markSheetState.selections.get(student.student_id);
        if (status === "Present") present += 1;
        if (status === "Absent") absent += 1;
    });

    document.getElementById("markLiveSummary").textContent = `${present} Present · ${absent} Absent`;
}

async function submitMarkAttendance() {
    hideInlineAlert("markAlert");

    const records = [];
    markSheetState.students.forEach((student) => {
        if (!student.existing_status) {
            records.push({
                studentId: student.student_id,
                status: markSheetState.selections.get(student.student_id) || "Present"
            });
        }
    });

    if (records.length === 0) {
        showInlineAlert(
            "markAlert",
            "Attendance for all students on this date is already saved. Use Manage Attendance to update existing records.",
            "warning"
        );
        return;
    }

    const saveBtn = document.getElementById("saveAttendanceBtn");
    saveBtn.disabled = true;

    try {
        const res = await apiRequest("/faculty/attendance/mark", {
            method: "POST",
            body: JSON.stringify({
                className: markSheetState.className,
                section: markSheetState.section,
                date: markSheetState.date,
                records
            })
        });

        showToast(res.message, "success");
        await loadMarkAttendanceSheet();
        showInlineAlert("markAlert", res.message, "success");
    } catch (err) {
        showInlineAlert("markAlert", err.message, "error");
        showToast(err.message, "error");
        saveBtn.disabled = false;
    }
}

// =========================================================
// 3. UPDATE & MANAGE ATTENDANCE
// =========================================================

async function loadManageRecords() {
    hideInlineAlert("manageAlert");

    const date = document.getElementById("manageDateInput").value;
    const className = document.getElementById("manageClassSelect").value;
    const section = document.getElementById("manageSectionSelect").value;
    const search = document.getElementById("manageSearchInput").value.trim();

    const params = new URLSearchParams();
    if (date) params.set("date", date);
    if (className) params.set("className", className);
    if (section) params.set("section", section);
    if (search) params.set("search", search);

    try {
        const data = await apiRequest(`/faculty/attendance/records?${params.toString()}`);
        manageRecordsCache = data.records || [];
        renderManageRecordsTable();
    } catch (err) {
        showInlineAlert("manageAlert", err.message, "error");
    }
}

function resetManageFilters() {
    document.getElementById("manageDateInput").value = "";
    document.getElementById("manageClassSelect").value = "";
    onManageClassChange();
    document.getElementById("manageSearchInput").value = "";
    loadManageRecords();
}

function renderManageRecordsTable() {
    const tbody = document.getElementById("manageRecordsTable");
    tbody.innerHTML = "";

    if (manageRecordsCache.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">No attendance records match the selected filters.</td></tr>`;
        return;
    }

    manageRecordsCache.forEach((rec) => {
        const tr = document.createElement("tr");
        const badgeClass = rec.status === "Present" ? "badge-present" : "badge-absent";

        tr.innerHTML = `
            <td>${escapeHtml(rec.attendance_date)}</td>
            <td>${escapeHtml(rec.register_number || "--")}</td>
            <td>${escapeHtml(rec.student_name)}</td>
            <td>${escapeHtml(`${rec.class_name}-${rec.section}`)}</td>
            <td><span class="status-badge ${badgeClass}">${escapeHtml(rec.status)}</span></td>
            <td>
                <div class="inline-update-group">
                    <select id="editStatus_${rec.id}">
                        <option value="Present" ${rec.status === "Present" ? "selected" : ""}>Present</option>
                        <option value="Absent" ${rec.status === "Absent" ? "selected" : ""}>Absent</option>
                    </select>
                    <button type="button" class="primary-btn btn-sm" onclick="confirmAndUpdateAttendance(${rec.id})">
                        Update
                    </button>
                </div>
            </td>
        `;
        tbody.appendChild(tr);
    });
}

async function confirmAndUpdateAttendance(attendanceId) {
    hideInlineAlert("manageAlert");
    const existing = manageRecordsCache.find((r) => r.id === attendanceId);
    if (!existing) return;

    const selectEl = document.getElementById(`editStatus_${attendanceId}`);
    const newStatus = selectEl ? selectEl.value : existing.status;

    if (newStatus === existing.status) {
        showInlineAlert(
            "manageAlert",
            `${existing.student_name}'s status on ${existing.attendance_date} is already ${existing.status}.`,
            "warning"
        );
        return;
    }

    const confirmed = await openConfirmModal({
        title: "Confirm Attendance Update",
        message: `Update attendance for ${existing.student_name} (${existing.attendance_date}) from ${existing.status} to ${newStatus}?`,
        confirmLabel: "Yes, Update"
    });

    if (!confirmed) return;

    try {
        const res = await apiRequest(`/faculty/attendance/${attendanceId}`, {
            method: "PUT",
            body: JSON.stringify({ status: newStatus })
        });

        // Immediately reflect updated record in UI
        const idx = manageRecordsCache.findIndex((r) => r.id === attendanceId);
        if (idx !== -1 && res.record) {
            manageRecordsCache[idx] = res.record;
        }
        renderManageRecordsTable();
        showInlineAlert("manageAlert", res.message, "success");
        showToast(res.message, "success");
    } catch (err) {
        showInlineAlert("manageAlert", err.message, "error");
        showToast(err.message, "error");
    }
}

// =========================================================
// 4. ATTENDANCE REPORTS & CSV EXPORT
// =========================================================

async function loadFacultyReports() {
    hideInlineAlert("reportAlert");

    const period = document.getElementById("reportPeriodSelect").value;
    const date = document.getElementById("reportDateInput").value || getToday();
    const className = document.getElementById("reportClassSelect").value;
    const section = document.getElementById("reportSectionSelect").value;
    const search = document.getElementById("reportSearchInput").value.trim();
    const below75Only = document.getElementById("reportBelow75Toggle").checked;

    const params = new URLSearchParams({
        period,
        date,
        below75Only: String(below75Only)
    });
    if (className) params.set("className", className);
    if (section) params.set("section", section);
    if (search) params.set("search", search);

    try {
        const data = await apiRequest(`/faculty/reports?${params.toString()}`);
        latestReportData = data;

        document.getElementById("reportRangeBadge").textContent =
            `${data.range.period.toUpperCase()}: ${data.range.startDate} to ${data.range.endDate}`;

        document.getElementById("facRepPresent").textContent = data.summary.totalPresent;
        document.getElementById("facRepAbsent").textContent = data.summary.totalAbsent;
        document.getElementById("facRepPercent").textContent = `${data.summary.overallPercentage}%`;
        document.getElementById("facRepTotalRecords").textContent =
            `${data.summary.totalRecords} total record(s)`;
        document.getElementById("facRepBelow75").textContent = data.summary.below75Count;

        const tbody = document.getElementById("facultyReportsTable");
        tbody.innerHTML = "";

        if (!data.students || data.students.length === 0) {
            tbody.innerHTML = `<tr><td colspan="8" class="empty-cell">No student report records found for this filter.</td></tr>`;
            return;
        }

        data.students.forEach((st) => {
            const tr = document.createElement("tr");
            if (st.is_below_75) {
                tr.className = "row-shortage";
            }

            let standingBadge = `<span class="status-badge badge-neutral">No Records</span>`;
            if (st.total_classes > 0) {
                standingBadge = st.is_below_75
                    ? `<span class="status-badge badge-absent">Below 75%</span>`
                    : `<span class="status-badge badge-present">Good</span>`;
            }

            const barClass = st.is_below_75 ? "low" : "good";

            tr.innerHTML = `
                <td>${escapeHtml(st.register_number || "--")}</td>
                <td>${escapeHtml(st.name)}</td>
                <td>${escapeHtml(`${st.class_name}-${st.section}`)}</td>
                <td>${st.total_classes}</td>
                <td class="present">${st.present_count}</td>
                <td class="absent">${st.absent_count}</td>
                <td>
                    <div class="pct-bar-wrap">
                        <div class="pct-bar ${barClass}">
                            <div style="width: ${st.attendance_percentage}%"></div>
                        </div>
                        <strong>${st.attendance_percentage}%</strong>
                    </div>
                </td>
                <td>${standingBadge}</td>
            `;
            tbody.appendChild(tr);
        });
    } catch (err) {
        showInlineAlert("reportAlert", err.message, "error");
    }
}

function escapeCsvCell(value) {
    const str = String(value ?? "");
    if (/[",\n\r]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
}

function downloadReportCsv() {
    if (!latestReportData || !latestReportData.students || latestReportData.students.length === 0) {
        showToast("No report data available to export.", "warning");
        return;
    }

    const { range, students } = latestReportData;
    const headers = [
        "Register Number",
        "Student Name",
        "Email",
        "Class",
        "Section",
        "Period",
        "Start Date",
        "End Date",
        "Total Classes",
        "Present",
        "Absent",
        "Attendance Percentage",
        "Standing"
    ];

    const rows = students.map((st) => {
        const standing =
            st.total_classes === 0
                ? "No Records"
                : st.is_below_75
                    ? "Below 75%"
                    : "Good";
        return [
            st.register_number || "",
            st.name,
            st.email,
            st.class_name,
            st.section,
            range.period,
            range.startDate,
            range.endDate,
            st.total_classes,
            st.present_count,
            st.absent_count,
            `${st.attendance_percentage}%`,
            standing
        ]
            .map(escapeCsvCell)
            .join(",");
    });

    const csvContent = [headers.map(escapeCsvCell).join(","), ...rows].join("\r\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    link.href = url;
    link.download = `attendify_${range.period}_report_${range.startDate}_to_${range.endDate}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    showToast("Attendance report CSV downloaded.", "success");
}

// =========================================================
// 5. FACULTY STUDENT MANAGEMENT (READ-ONLY + HISTORY)
// =========================================================

function debouncedLoadFacultyStudents() {
    clearTimeout(studentSearchTimer);
    studentSearchTimer = setTimeout(() => {
        loadFacultyStudents();
    }, 250);
}

async function loadFacultyStudents() {
    hideInlineAlert("studentsAlert");

    const className = document.getElementById("studentsClassSelect").value;
    const section = document.getElementById("studentsSectionSelect").value;
    const search = document.getElementById("studentsSearchInput").value.trim();

    const params = new URLSearchParams();
    if (className) params.set("className", className);
    if (section) params.set("section", section);
    if (search) params.set("search", search);

    try {
        const data = await apiRequest(`/faculty/students?${params.toString()}`);
        const tbody = document.getElementById("facultyStudentsTable");
        tbody.innerHTML = "";

        if (!data.students || data.students.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="empty-cell">No assigned students found.</td></tr>`;
            return;
        }

        data.students.forEach((st) => {
            const tr = document.createElement("tr");
            const isLow = st.total_classes > 0 && st.attendance_percentage < 75;
            if (isLow) tr.className = "row-shortage";

            tr.innerHTML = `
                <td>${escapeHtml(st.register_number || "--")}</td>
                <td>${escapeHtml(st.name)}</td>
                <td>${escapeHtml(st.email)}</td>
                <td>${escapeHtml(`${st.class_name}-${st.section}`)}</td>
                <td>${st.present_count} / ${st.total_classes}</td>
                <td>
                    <div class="pct-bar-wrap">
                        <div class="pct-bar ${isLow ? "low" : "good"}">
                            <div style="width: ${st.attendance_percentage}%"></div>
                        </div>
                        <strong>${st.attendance_percentage}%</strong>
                    </div>
                </td>
                <td>
                    <button type="button" class="outline-btn btn-sm" onclick="viewStudentHistory(${st.id})">
                        View History
                    </button>
                </td>
            `;
            tbody.appendChild(tr);
        });
    } catch (err) {
        showInlineAlert("studentsAlert", err.message, "error");
    }
}

async function viewStudentHistory(studentId) {
    try {
        const data = await apiRequest(`/faculty/students/${studentId}/history`);
        const { student, summary, history } = data;

        document.getElementById("historyStudentName").textContent = student.name;
        document.getElementById("historyStudentMeta").textContent =
            `Register No: ${student.register_number || "--"} · Class ${student.class_name}-${student.section} · ${student.email}`;

        document.getElementById("histTotal").textContent = summary.totalClasses;
        document.getElementById("histPresent").textContent = summary.presentCount;
        document.getElementById("histAbsent").textContent = summary.absentCount;
        document.getElementById("histPercent").textContent = `${summary.attendancePercentage}%`;

        const tbody = document.getElementById("studentHistoryTable");
        tbody.innerHTML = "";

        if (!history || history.length === 0) {
            tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">No attendance history recorded for this student yet.</td></tr>`;
        } else {
            history.forEach((item) => {
                const tr = document.createElement("tr");
                const badgeClass = item.status === "Present" ? "badge-present" : "badge-absent";
                tr.innerHTML = `
                    <td>${escapeHtml(item.attendance_date)}</td>
                    <td>${escapeHtml(`${item.class_name}-${item.section}`)}</td>
                    <td><span class="status-badge ${badgeClass}">${escapeHtml(item.status)}</span></td>
                    <td>${escapeHtml(item.marked_by_name || "--")}</td>
                `;
                tbody.appendChild(tr);
            });
        }

        document.getElementById("studentHistoryModal").classList.remove("hidden");
    } catch (err) {
        showToast(err.message, "error");
    }
}

// =========================================================
// PROFILE MENU, EDIT PROFILE & SETTINGS
// =========================================================

function toggleProfileMenu() {
    document.getElementById("profileMenu").classList.toggle("hidden");
}

function closeProfileMenu() {
    document.getElementById("profileMenu").classList.add("hidden");
}

function updateProfileDisplay() {
    if (!currentUser) return;

    document.getElementById("userName").textContent = currentUser.name;
    document.getElementById("userRole").textContent = currentUser.role.toUpperCase();

    const avatar = document.getElementById("avatar");
    const profileAvatar = document.getElementById("profileAvatar");

    if (currentUser.profile_image) {
        avatar.innerHTML = `<img src="${escapeHtml(currentUser.profile_image)}" class="profile-photo" alt="Profile">`;
        profileAvatar.innerHTML = `<img src="${escapeHtml(currentUser.profile_image)}" class="profile-photo" alt="Profile">`;
    } else {
        const initial = currentUser.name.charAt(0).toUpperCase();
        avatar.textContent = initial;
        profileAvatar.textContent = initial;
    }

    document.getElementById("profileName").textContent = currentUser.name;
    document.getElementById("profileEmail").textContent = currentUser.email;
    document.getElementById("profileRole").textContent = currentUser.role.toUpperCase();
    document.getElementById("profileRoleDetail").textContent = currentUser.role.toUpperCase();

    const classRow = document.getElementById("profileClassRow");
    if (currentUser.role === "faculty" && currentUser.authorized_sections?.length) {
        classRow.classList.remove("hidden");
        document.getElementById("profileClassDetail").textContent = currentUser.authorized_sections
            .map((s) => `${s.class_name}-${s.section}`)
            .join(", ");
    } else if (currentUser.class_name) {
        classRow.classList.remove("hidden");
        document.getElementById("profileClassDetail").textContent =
            `${currentUser.class_name}${currentUser.section ? "-" + currentUser.section : ""}`;
    } else {
        classRow.classList.add("hidden");
    }
}

function viewProfile() {
    closeProfileMenu();
    updateProfileDisplay();
    document.getElementById("viewProfileModal").classList.remove("hidden");
}

function openEditProfile() {
    closeProfileMenu();
    closeModal("viewProfileModal");
    hideInlineAlert("editProfileAlert");

    document.getElementById("editName").value = currentUser.name;
    document.getElementById("editEmail").value = currentUser.email;

    selectedProfileImage = currentUser.profile_image || null;
    showProfileImage("editProfileImage", selectedProfileImage);
    document.getElementById("profileImageInput").value = "";

    document.getElementById("editProfileModal").classList.remove("hidden");
}

function previewProfileImage(event) {
    const file = event.target.files[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
        showInlineAlert("editProfileAlert", "Please select a valid image file.", "error");
        event.target.value = "";
        return;
    }

    if (file.size > 2 * 1024 * 1024) {
        showInlineAlert("editProfileAlert", "Please select an image smaller than 2 MB.", "error");
        event.target.value = "";
        return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
        selectedProfileImage = e.target.result;
        showProfileImage("editProfileImage", selectedProfileImage);
    };
    reader.readAsDataURL(file);
}

function showProfileImage(elementId, image) {
    const element = document.getElementById(elementId);
    if (image) {
        element.src = image;
        element.style.display = "block";
    } else {
        element.removeAttribute("src");
        element.style.display = "none";
    }
}

async function saveEditedProfile(event) {
    event.preventDefault();
    hideInlineAlert("editProfileAlert");

    const name = document.getElementById("editName").value.trim();
    const email = document.getElementById("editEmail").value.trim().toLowerCase();

    if (!name || !email) return;

    try {
        const res = await apiRequest("/auth/profile", {
            method: "PUT",
            body: JSON.stringify({
                name,
                email,
                profileImage: selectedProfileImage
            })
        });

        currentUser = res.user;
        updateProfileDisplay();
        closeModal("editProfileModal");
        showToast(res.message || "Profile updated successfully!", "success");
    } catch (err) {
        showInlineAlert("editProfileAlert", err.message, "error");
    }
}

function openSettings() {
    closeProfileMenu();
    hideInlineAlert("settingsAlert");
    document.getElementById("currentPasswordInput").value = "";
    document.getElementById("newPasswordInput").value = "";
    document.getElementById("settingsModal").classList.remove("hidden");
}

function saveSettings() {
    const settings = {
        theme: document.getElementById("themeControl").value
    };
    localStorage.setItem("attendifySettings", JSON.stringify(settings));
    applySettings(settings);
    closeModal("settingsModal");
    showToast("Theme preference saved.", "success");
}

function applySettings(settings) {
    document.getElementById("themeControl").value = settings.theme;
    document.body.classList.toggle("dark-mode", settings.theme === "dark");
}

async function changePassword(event) {
    event.preventDefault();
    hideInlineAlert("settingsAlert");

    const currentPassword = document.getElementById("currentPasswordInput").value;
    const newPassword = document.getElementById("newPasswordInput").value;

    try {
        const res = await apiRequest("/auth/password", {
            method: "PUT",
            body: JSON.stringify({ currentPassword, newPassword })
        });
        document.getElementById("currentPasswordInput").value = "";
        document.getElementById("newPasswordInput").value = "";
        showInlineAlert("settingsAlert", res.message, "success");
        showToast(res.message, "success");
    } catch (err) {
        showInlineAlert("settingsAlert", err.message, "error");
    }
}

function closeModal(id) {
    document.getElementById(id).classList.add("hidden");
}

// =========================================================
// BOOTSTRAP ON PAGE LOAD
// =========================================================

window.addEventListener("load", async () => {
    const settings = JSON.parse(localStorage.getItem("attendifySettings") || "null");
    if (settings) {
        applySettings(settings);
    }

    const token = getAuthToken();
    if (token) {
        try {
            const data = await apiRequest("/auth/me");
            currentUser = data.user;
            await openDashboard();
        } catch (_err) {
            setAuthToken(null);
            showHome();
        }
    }
});

// Close profile menu when clicking outside
document.addEventListener("click", (event) => {
    const profileArea = document.querySelector(".profile-area");
    if (profileArea && !profileArea.contains(event.target)) {
        closeProfileMenu();
    }
});
