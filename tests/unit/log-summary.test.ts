import { expect, test } from "bun:test";
import { summarizeLogs } from "../../src/logging/summary";

const SINCE = new Date("2026-12-30T00:00:00Z");
const row = (fields: Record<string, unknown>, time = "2026-12-30T10:00:00.000Z"): string =>
    JSON.stringify({ time, level: "info", ...fields });
const request = (route: string, status: number, durationMs: number, more = {}): string =>
    row({ event: "http.request", method: "GET", route, status, durationMs, ...more });

test("counts requests by outcome and leaves out older rows", () => {
    const s = summarizeLogs(
        [
            request("/", 200, 5),
            request("/", 302, 5),
            request("unmatched", 404, 1),
            request("/search", 429, 0),
            request("/", 500, 5),
            row({ event: "http.request", route: "/", status: 200 }, "2026-12-29T23:59:59.999Z"),
        ],
        SINCE,
    );
    expect(s.requests).toBe(5);
    expect(s.refused).toBe(2);
    expect(s.failed).toBe(1);
});

test("groups failures by page and cause, most frequent first, with the latest time", () => {
    const cause = { error: "TypeError", at: ["readEntry db.mjs:9", "getEntry db.mjs:2"] };
    const s = summarizeLogs(
        [
            request("/browse", 500, 1),
            request("/word/[id]", 500, 1, cause),
            request("/word/[id]", 500, 1, { ...cause, time: "2026-12-30T12:00:00.000Z" }),
        ],
        SINCE,
    );
    expect(s.failures).toEqual([
        {
            page: "GET /word/[id]",
            cause: "TypeError at readEntry db.mjs:9",
            count: 2,
            last: "2026-12-30T12:00:00.000Z",
        },
        { page: "GET /browse", cause: "", count: 1, last: "2026-12-30T10:00:00.000Z" },
    ]);
});

test("lists the slowest pages by the time 95% of requests stay under", () => {
    const fast = Array.from({ length: 20 }, () => request("/", 200, 10));
    const slow = [100, 200, 300].map((ms) => request("/browse", 200, ms));
    const s = summarizeLogs([...fast, request("/", 200, 900), ...slow], SINCE);
    expect(s.slowest).toEqual([
        { page: "GET /browse", count: 3, medianMs: 200, p95Ms: 300, maxMs: 300 },
        { page: "GET /", count: 21, medianMs: 10, p95Ms: 10, maxMs: 900 },
    ]);
});

test("counts emails and other warnings, and says what it could not read", () => {
    const s = summarizeLogs(
        [
            row({ event: "mail.accepted", purpose: "verify" }),
            row({ event: "mail.failed", level: "error", purpose: "reset", code: "EAUTH" }),
            row({ event: "text.missing", level: "warn", key: "a.b" }),
            row({ event: "health.failed", level: "error" }),
            row({ event: "logger.dropped", level: "warn", count: 4 }),
            '{"time":"2026-12-30T1',
            "[]",
            "",
        ],
        SINCE,
    );
    expect(s.mailSent).toBe(1);
    expect(s.mailFailed).toBe(1);
    expect(s.other).toEqual([
        { event: "health.failed", count: 1 },
        { event: "text.missing", count: 1 },
    ]);
    expect(s.dropped).toBe(4);
    expect(s.unreadable).toBe(2);
});
