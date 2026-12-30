import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { LOG_FILE } from "../../logging/logger";
import { type LogSummary, summarizeLogs } from "../../logging/summary";

const HOUR = 3_600_000;

/** Prints what happened on the site in the last `days` days. Exit: 0 ok, 2 IO. */
export async function runLogs(opts: { data: string; days: number }): Promise<number> {
    const dir = join(opts.data, "logs");
    try {
        const files = (await readdir(dir)).filter((name) => LOG_FILE.test(name)).sort();
        if (files.length > 0) {
            const texts = await Promise.all(files.map((name) => readFile(join(dir, name), "utf8")));
            const since = new Date(Date.now() - opts.days * 24 * HOUR);
            const summary = summarizeLogs(
                texts.flatMap((text) => text.split("\n")),
                since,
            );
            process.stdout.write(report(summary, opts.days));
            return 0;
        }
    } catch (e) {
        if (!(e instanceof Error && "code" in e)) throw e;
        if (e.code !== "ENOENT") {
            process.stderr.write(`${e.message}\n`);
            return 2;
        }
    }
    process.stderr.write(`No logs in ${dir}\n`);
    return 2;
}

function report(s: LogSummary, days: number): string {
    const out = [
        `Last ${days === 1 ? "24 hours" : `${days} days`} (times in UTC)`,
        "",
        `Requests: ${s.requests} (${s.failed} failed, ${s.refused} refused or not found)`,
        `Emails: ${s.mailSent} sent, ${s.mailFailed} failed`,
    ];
    if (s.dropped > 0) out.push(`Not logged: ${s.dropped} events`);
    if (s.unreadable > 0) out.push(`Unreadable lines: ${s.unreadable}`);
    if (s.failures.length > 0) {
        out.push("", "Failed requests:");
        for (const f of s.failures) {
            const cause = f.cause === "" ? "" : `  ${f.cause}`;
            out.push(`  ${f.count} x ${f.page}${cause}  (last ${minute(f.last)})`);
        }
    }
    if (s.other.length > 0) {
        out.push("", "Other problems:");
        for (const o of s.other) out.push(`  ${o.count} x ${o.event}`);
    }
    if (s.slowest.length > 0) {
        out.push("", "Slowest pages, in ms:", `  ${columns("median", "95%", "max", "requests")}`);
        for (const p of s.slowest) {
            out.push(`  ${columns(p.medianMs, p.p95Ms, p.maxMs, p.count)}  ${p.page}`);
        }
    }
    return `${out.join("\n")}\n`;
}

function columns(...cells: (string | number)[]): string {
    return cells.map((c) => String(c).padStart(10)).join("");
}

function minute(time: string): string {
    return time.slice(0, 16).replace("T", " ");
}
