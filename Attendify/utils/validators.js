function isValidEmail(email) {
    return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function getTodayDateStr() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function isValidDateStr(dateStr) {
    if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return false;
    }
    const [year, month, day] = dateStr.split("-").map(Number);
    const parsed = new Date(year, month - 1, day);
    return (
        parsed.getFullYear() === year &&
        parsed.getMonth() === month - 1 &&
        parsed.getDate() === day
    );
}

function isFutureDate(dateStr) {
    return dateStr > getTodayDateStr();
}

function normalizeUpper(value) {
    return typeof value === "string" ? value.trim().toUpperCase() : "";
}

function getDateRange(period, refDateStr) {
    const baseDateStr = isValidDateStr(refDateStr) ? refDateStr : getTodayDateStr();
    const [year, month, day] = baseDateStr.split("-").map(Number);
    const refDate = new Date(year, month - 1, day);

    const fmt = (dt) => {
        const y = dt.getFullYear();
        const m = String(dt.getMonth() + 1).padStart(2, "0");
        const d = String(dt.getDate()).padStart(2, "0");
        return `${y}-${m}-${d}`;
    };

    if (period === "daily") {
        return { startDate: baseDateStr, endDate: baseDateStr };
    }

    if (period === "monthly") {
        const start = new Date(year, month - 1, 1);
        const end = new Date(year, month, 0);
        return { startDate: fmt(start), endDate: fmt(end) };
    }

    // Default: weekly (Monday to Sunday)
    const dayOfWeek = refDate.getDay();
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(year, month - 1, day + diffToMonday);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return { startDate: fmt(monday), endDate: fmt(sunday) };
}

module.exports = {
    isValidEmail,
    getTodayDateStr,
    isValidDateStr,
    isFutureDate,
    normalizeUpper,
    getDateRange
};
