function isValidEmail(email) {
    return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function formatDateLocal(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function getTodayDateStr() {
    return formatDateLocal(new Date());
}

function isValidDateStr(dateStr) {
    if (typeof dateStr !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return false;
    }
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function isFutureDate(dateStr) {
    return dateStr > getTodayDateStr();
}

function getDateRange(period = "weekly", refDateStr = getTodayDateStr()) {
    const baseStr = isValidDateStr(refDateStr) ? refDateStr : getTodayDateStr();
    const [y, m, d] = baseStr.split("-").map(Number);
    const ref = new Date(y, m - 1, d);

    if (period === "daily") {
        return { startDate: baseStr, endDate: baseStr };
    }

    if (period === "monthly") {
        const start = new Date(y, m - 1, 1);
        const end = new Date(y, m, 0);
        return {
            startDate: formatDateLocal(start),
            endDate: formatDateLocal(end)
        };
    }

    // Default: weekly (Monday to Sunday)
    const dayOfWeek = ref.getDay();
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(y, m - 1, d + diffToMonday);
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);

    return {
        startDate: formatDateLocal(monday),
        endDate: formatDateLocal(sunday)
    };
}

function getWeekDays(refDateStr = getTodayDateStr()) {
    const { startDate } = getDateRange("weekly", refDateStr);
    const [y, m, d] = startDate.split("-").map(Number);
    const monday = new Date(y, m - 1, d);
    const days = [];
    for (let i = 0; i < 6; i++) {
        const dt = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
        days.push({
            date: formatDateLocal(dt),
            day: dt.toLocaleDateString("en-US", { weekday: "short" }),
            fullDay: dt.toLocaleDateString("en-US", { weekday: "long" })
        });
    }
    return days;
}

module.exports = {
    isValidEmail,
    formatDateLocal,
    getTodayDateStr,
    isValidDateStr,
    isFutureDate,
    getDateRange,
    getWeekDays
};
