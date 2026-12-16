import { currentLang } from "./text";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/**
 * A time as people say it: "now", "5 minutes ago", "yesterday", "3 days ago", and from a week on
 * the date ("15 Dec 2026"), in the request's language. The exact time is {@link exactTime}.
 */
export function shortTime(iso: string | null, now = Date.now()): string {
    if (iso === null) return "–";
    const at = Date.parse(iso);
    if (Number.isNaN(at)) return iso;
    const locale = locales();
    const age = now - at;
    if (age < 0 || age >= WEEK) {
        const sameYear = new Date(at).getUTCFullYear() === new Date(now).getUTCFullYear();
        return new Intl.DateTimeFormat(locale, {
            day: "numeric",
            month: "short",
            ...(sameYear ? {} : { year: "numeric" }),
            timeZone: "UTC",
        }).format(at);
    }
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    if (age < MINUTE) return rtf.format(0, "second");
    if (age < HOUR) return rtf.format(-Math.floor(age / MINUTE), "minute");
    if (age < DAY) return rtf.format(-Math.floor(age / HOUR), "hour");
    return rtf.format(-Math.floor(age / DAY), "day");
}

/** The exact time, for a tooltip: `15 Dec 2026, 21:56 UTC`. */
export function exactTime(iso: string | null): string {
    if (iso === null) return "";
    const at = Date.parse(iso);
    if (Number.isNaN(at)) return iso;
    const text = new Intl.DateTimeFormat(locales(), {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "UTC",
    }).format(at);
    return `${text} UTC`;
}

function locales(): string {
    return currentLang() === "bn" ? "bn-BD" : "en-GB";
}
