import { AsyncLocalStorage } from "node:async_hooks";
import { appendFile, mkdir, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { settings } from "../config/settings";

type Level = "info" | "warn" | "error";
type Provider = "mailpit" | "resend" | "smtp";
type Event =
    | { event: "logger.prune_failed" }
    | { event: "http.request"; method: string; route: string; status: number; durationMs: number }
    | {
          event: "mail.configuration";
          provider: Provider;
          reason: "missing_key" | "missing_sender" | "invalid_transport";
      }
    | {
          event: "mail.accepted" | "mail.failed";
          provider: Provider;
          purpose: "verify" | "reset";
          durationMs: number;
      }
    | { event: "text.missing"; lang: string; key: string }
    | { event: "search.fallback" }
    | { event: "audit.cleanup_failed" }
    | { event: "health.failed" };

const priorities = { info: 0, warn: 1, error: 2 };
const requestIds = new AsyncLocalStorage<string>();
const DAY = 86_400_000;
const MAX_PENDING = 2048;
const PLACES = 3;

/** The name of a day's log file. */
export const LOG_FILE = /^shobdayon-(\d{4}-\d{2}-\d{2})\.jsonl$/u;

/** Codes, class and place only: SMTP replies and exception messages can contain secrets. */
function diagnostic(error: unknown) {
    if (!error || typeof error !== "object") return {};
    const code = "code" in error ? error.code : undefined;
    const response = "responseCode" in error ? error.responseCode : undefined;
    return {
        code:
            typeof code === "string" && /^(E[A-Z0-9_]{1,30}|SQLITE_[A-Z_]{1,30})$/u.test(code)
                ? code
                : undefined,
        smtpStatus:
            typeof response === "number" &&
            Number.isInteger(response) &&
            response >= 400 &&
            response < 600
                ? response
                : undefined,
        ...(error instanceof Error ? { error: className(error), at: places(error) } : {}),
    };
}

function className(error: Error): string {
    const name = error.name === "Error" ? error.constructor.name : error.name;
    return /^\w{1,60}$/u.test(name) ? name : "Error";
}

/**
 * Where in this project the error came from, innermost first, such as `readEntry db_Ab12.mjs:912`.
 * The stack repeats the message, so that is cut off, and each line must look like a place.
 */
function places(error: Error): string[] {
    const stack = error.stack ?? "";
    const message = stack.indexOf(error.message);
    const frames = message < 0 ? "" : stack.slice(message + error.message.length);
    return frames
        .split("\n")
        .filter((line) => !line.includes("/node_modules/"))
        .flatMap((line) => {
            const [, where, file, row] =
                /^\s+at (?:(?:async )?([\w$.<>]{1,60}) \()?\/(?:[^:]*\/)?([\w.$[\]@-]{1,80}):(\d+):\d+\)?$/u.exec(
                    line,
                ) ?? [];
            return file === undefined ? [] : [`${where ?? "<anonymous>"} ${file}:${row}`];
        })
        .slice(0, PLACES);
}

/** Daily JSON Lines with bounded buffering. Writes are serialized off the request path. */
export class FileLogger {
    private readonly pending: { day: string; line: string }[] = [];
    private writing: Promise<void> | undefined;
    private currentDay = "";
    private lost = 0;
    constructor(
        private readonly directory: () => string,
        private readonly minimum: Level = "info",
        private readonly clock: () => Date = () => new Date(),
    ) {}

    write(level: Level, event: Event, error?: unknown): void {
        if (priorities[level] < priorities[this.minimum]) return;
        if (this.pending.length >= MAX_PENDING) {
            this.lost++;
            return;
        }
        const time = this.clock().toISOString();
        const line = JSON.stringify({
            time,
            level,
            requestId: requestIds.getStore(),
            ...event,
            ...diagnostic(error),
        });
        this.pending.push({ day: time.slice(0, 10), line });
        this.writing ??= this.drain();
    }

    /** Wait for queued writes before a short-lived command exits. */
    async flush(): Promise<void> {
        await this.writing;
    }

    private async drain(): Promise<void> {
        // Yield once to collect events produced during the same turn.
        await Promise.resolve();
        while (this.pending.length) {
            const first = this.pending[0];
            if (!first) break;
            const day = first.day;
            const end = this.pending.findIndex((row) => row.day !== day);
            const batch = this.pending.splice(0, end < 0 ? this.pending.length : end);
            try {
                const dir = this.directory();
                if (day !== this.currentDay) {
                    await mkdir(dir, { recursive: true, mode: 0o700 });
                    await prune(dir, day).catch(() => {
                        this.write("warn", { event: "logger.prune_failed" });
                    });
                    this.currentDay = day;
                }
                const dropped = this.lost;
                const notice = dropped
                    ? `${JSON.stringify({
                          time: this.clock().toISOString(),
                          level: "warn",
                          event: "logger.dropped",
                          count: dropped,
                      })}\n`
                    : "";
                await appendFile(
                    join(dir, `shobdayon-${day}.jsonl`),
                    `${notice}${batch.map((row) => row.line).join("\n")}\n`,
                    { mode: 0o600 },
                );
                this.lost -= dropped;
            } catch {
                // Full disks or read-only mounts must not take down the site.
                this.currentDay = "";
                this.lost += batch.length;
            }
        }
        this.writing = undefined;
    }
}

async function prune(dir: string, day: string): Promise<void> {
    const cutoff = new Date(Date.parse(day) - 13 * DAY).toISOString().slice(0, 10);
    for (const name of await readdir(dir)) {
        const date = LOG_FILE.exec(name)?.[1];
        if (date && date < cutoff) await unlink(join(dir, name));
    }
}

const level = process.env["SHOBDAYON_LOG_LEVEL"];
export const logger = new FileLogger(
    () => join(settings().data.dir, "logs"),
    level === "warn" || level === "error" ? level : "info",
);

/** Carry a server-generated ID through asynchronous request and delivery events. */
export function withRequestId<T>(id: string, run: () => T): T {
    return requestIds.run(id, run);
}

export function currentRequestId(): string | undefined {
    return requestIds.getStore();
}
