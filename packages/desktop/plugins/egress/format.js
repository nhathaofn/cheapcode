// Pure display formatting for the Egress page: durations, IPs, and timestamps.

function duration(I18n, ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
    if (ms < 1000) {
        return I18n.T("duration.milliseconds", { ms: Math.round(ms) });
    }
    const totalSeconds = Math.round(ms / 1000);
    if (totalSeconds < 60) {
        return I18n.T("duration.seconds", { seconds: totalSeconds });
    }
    const totalMinutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (totalMinutes < 60) {
        if (seconds === 0) return I18n.T("duration.minutes", { minutes: totalMinutes });
        return I18n.T("duration.minutesSeconds", { minutes: totalMinutes, seconds });
    }
    const totalHours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (minutes === 0) return I18n.T("duration.hours", { hours: totalHours });
    return I18n.T("duration.hoursMinutes", { hours: totalHours, minutes });
}

function ip(value) {
    if (typeof value !== "string") return "—";
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : "—";
}

function time(I18n, ms) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
    return I18n.Date(ms, "monthDayTime");
}

module.exports = { duration, ip, time };
