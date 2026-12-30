import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileLogger, withRequestId } from "../../src/logging/logger";

let dir: string;
const today = () => new Date("2026-12-28T00:00:00Z");
const file = (day: number) => join(dir, `shobdayon-2026-12-${day}.jsonl`);

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "shobdayon-log-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

test("filters by severity and records SMTP diagnostics without message or response content", async () => {
    const log = new FileLogger(() => dir, "warn", today);
    const mail = { provider: "resend", purpose: "verify", durationMs: 42 } as const;
    log.write("info", { event: "mail.accepted", ...mail });
    log.write(
        "error",
        { event: "mail.failed", ...mail },
        Object.assign(new Error("token=secret"), {
            code: "EAUTH",
            responseCode: 535,
            response: "person@example.org",
        }),
    );
    await log.flush();
    expect(await Bun.file(file(28)).json()).toEqual({
        ...mail,
        event: "mail.failed",
        level: "error",
        time: today().toISOString(),
        code: "EAUTH",
        smtpStatus: 535,
        error: "Error",
        at: expect.any(Array),
    });
    expect(await Bun.file(file(28)).text()).not.toMatch(/secret|person@/u);
});

test("an error's class and place are logged, never its message", async () => {
    class LookupError extends Error {}
    function findWord(): never {
        // A message that imitates a stack line must not get through either.
        throw new LookupError("person@example.org\n    at secret (/app/src/secret.ts:1:2)");
    }
    const log = new FileLogger(() => dir, "info", today);
    try {
        findWord();
    } catch (error) {
        log.write("error", { event: "search.fallback" }, error);
    }
    await log.flush();
    const text = await Bun.file(file(28)).text();
    expect(text).not.toMatch(/secret|person@/u);
    const row = JSON.parse(text);
    expect(row.error).toBe("LookupError");
    expect(row.at[0]).toMatch(/^findWord logger\.test\.ts:\d+$/u);
    expect(row.at.length).toBeLessThanOrEqual(3);
    expect(text).not.toContain(import.meta.dir);
});

test("something thrown that is not an error adds nothing", async () => {
    const log = new FileLogger(() => dir, "info", today);
    log.write("error", { event: "search.fallback" }, "token=secret");
    await log.flush();
    expect(await Bun.file(file(28)).json()).toEqual({
        event: "search.fallback",
        level: "error",
        time: today().toISOString(),
    });
});

test("keeps concurrent request IDs separate across awaits", async () => {
    const log = new FileLogger(() => dir, "info", today);
    await Promise.all(
        ["first", "second"].map((id) =>
            withRequestId(id, async () => {
                await Promise.resolve();
                log.write("warn", { event: "text.missing", lang: "bn", key: id });
            }),
        ),
    );
    await log.flush();
    const rows = (await Bun.file(file(28)).text()).trim().split("\n");
    expect(rows).toHaveLength(2);
    for (const row of rows) {
        const { requestId, key } = JSON.parse(row);
        expect(requestId).toBe(key);
    }
});

test("rotates at UTC midnight and prunes only matching logs outside 14 days", async () => {
    for (const name of [file(14), file(15), join(dir, "other.jsonl")]) await writeFile(name, "");
    let date = new Date("2026-12-27T23:59:59Z");
    const log = new FileLogger(
        () => dir,
        "info",
        () => date,
    );
    log.write("error", { event: "search.fallback" });
    await log.flush();
    expect(await Bun.file(file(14)).exists()).toBe(true);
    date = today();
    log.write("error", { event: "search.fallback" });
    await log.flush();
    expect((await readdir(dir)).sort()).toEqual([
        "other.jsonl",
        "shobdayon-2026-12-15.jsonl",
        "shobdayon-2026-12-27.jsonl",
        "shobdayon-2026-12-28.jsonl",
    ]);
});

test("recovers after a failed write and reports the dropped count", async () => {
    let destination = join(dir, "blocked");
    await writeFile(destination, "");
    const log = new FileLogger(() => destination, "info", today);
    log.write("error", { event: "search.fallback" });
    await log.flush();
    destination = dir;
    log.write("error", { event: "search.fallback" });
    await log.flush();
    const rows = (await Bun.file(file(28)).text()).trim().split("\n");
    expect(rows.map((row) => JSON.parse(row))).toMatchObject([
        { event: "logger.dropped", count: 1 },
        { event: "search.fallback" },
    ]);
});
