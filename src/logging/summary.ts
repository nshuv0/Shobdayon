export type LogSummary = {
    requests: number;
    /** Answered with 4xx: not found, not allowed, over a limit. */
    refused: number;
    /** Answered with 5xx. */
    failed: number;
    /** Requests that failed, by page and cause, most frequent first. */
    failures: Failure[];
    /** Pages by how long 95% of their requests stay under, slowest first. */
    slowest: PageTime[];
    mailSent: number;
    mailFailed: number;
    /** Other warnings and errors, by event. */
    other: { event: string; count: number }[];
    /** Events the site could not write down (a full disk, a flood). */
    dropped: number;
    /** Lines that are not log rows, such as one cut short by a crash. */
    unreadable: number;
};

export type Failure = { page: string; cause: string; count: number; last: string };
export type PageTime = {
    page: string;
    count: number;
    medianMs: number;
    p95Ms: number;
    maxMs: number;
};

type Row = Record<string, unknown>;

const SLOWEST = 10;

/** What the site's log (`logger.ts`) says happened since a time. */
export function summarizeLogs(lines: Iterable<string>, since: Date): LogSummary {
    const from = since.toISOString();
    const failures = new Map<string, Failure>();
    const times = new Map<string, number[]>();
    const other = new Map<string, number>();
    const s = { requests: 0, refused: 0, failed: 0, mailSent: 0, mailFailed: 0 };
    let dropped = 0;
    let unreadable = 0;
    for (const line of lines) {
        if (line === "") continue;
        const row = parseRow(line);
        if (row === null) {
            unreadable++;
            continue;
        }
        const time = String(row["time"]);
        if (time < from) continue;
        const event = String(row["event"]);
        if (event === "http.request") {
            const page = `${row["method"]} ${row["route"]}`;
            const status = Number(row["status"]);
            s.requests++;
            if (status >= 500) {
                s.failed++;
                addFailure(failures, page, causeOf(row), time);
            } else if (status >= 400) s.refused++;
            // A visitor over the limit is turned away at once, which says nothing about the page.
            if (status !== 429) push(times, page, Number(row["durationMs"]));
        } else if (event === "mail.accepted") s.mailSent++;
        else if (event === "mail.failed") s.mailFailed++;
        else if (event === "logger.dropped") dropped += Number(row["count"]);
        else if (row["level"] !== "info") other.set(event, (other.get(event) ?? 0) + 1);
    }
    return {
        ...s,
        failures: [...failures.values()].sort((a, b) => b.count - a.count),
        slowest: [...times]
            .map(([page, ms]) => pageTime(page, ms))
            .sort((a, b) => b.p95Ms - a.p95Ms)
            .slice(0, SLOWEST),
        other: [...other]
            .map(([event, count]) => ({ event, count }))
            .sort((a, b) => b.count - a.count || a.event.localeCompare(b.event)),
        dropped,
        unreadable,
    };
}

function parseRow(line: string): Row | null {
    try {
        const value: unknown = JSON.parse(line);
        return typeof value === "object" && value !== null && "time" in value
            ? (value as Row)
            : null;
    } catch {
        return null;
    }
}

function addFailure(found: Map<string, Failure>, page: string, cause: string, time: string): void {
    const key = `${page} ${cause}`;
    const known = found.get(key);
    if (known === undefined) found.set(key, { page, cause, count: 1, last: time });
    else {
        known.count++;
        if (time > known.last) known.last = time;
    }
}

/** The error's class, or its code, and the place it came from. */
function causeOf(row: Row): string {
    const what = row["code"] ?? row["error"];
    const at = Array.isArray(row["at"]) ? row["at"][0] : undefined;
    if (what === undefined) return "";
    return at === undefined ? String(what) : `${what} at ${at}`;
}

function pageTime(page: string, ms: readonly number[]): PageTime {
    const sorted = ms.toSorted((a, b) => a - b);
    const under = (share: number): number => sorted[Math.ceil(share * sorted.length) - 1] ?? 0;
    return {
        page,
        count: sorted.length,
        medianMs: under(0.5),
        p95Ms: under(0.95),
        maxMs: under(1),
    };
}

function push(lists: Map<string, number[]>, key: string, value: number): void {
    const list = lists.get(key);
    if (list === undefined) lists.set(key, [value]);
    else list.push(value);
}
