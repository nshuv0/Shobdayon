import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HealthCheck } from "../../src/db/health";
import { openDatabase } from "../../src/db/open";
import { FileLogger } from "../../src/logging/logger";

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "shobdayon-health-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

test("is healthy while the database answers, also when it holds no words", () => {
    const db = openDatabase(":memory:");
    const check = new HealthCheck(() => db, new FileLogger(() => dir));
    expect(check.ok()).toBe(true);
    db.$client.close();
    expect(check.ok()).toBe(false);
});

test("logs a failure once, and again only after it recovered", async () => {
    const log = new FileLogger(
        () => dir,
        "info",
        () => new Date("2026-12-28T00:00:00Z"),
    );
    const db = openDatabase(":memory:");
    let broken = true;
    const check = new HealthCheck(() => {
        if (broken) throw new Error("/private/path is gone");
        return db;
    }, log);
    expect([check.ok(), check.ok()]).toEqual([false, false]);
    broken = false;
    expect(check.ok()).toBe(true);
    broken = true;
    expect(check.ok()).toBe(false);
    await log.flush();
    const text = await Bun.file(join(dir, "shobdayon-2026-12-28.jsonl")).text();
    const rows = text.trim().split("\n");
    expect(rows.map((r) => JSON.parse(r).event)).toEqual(["health.failed", "health.failed"]);
    expect(text).not.toContain("/private/path");
    db.$client.close();
});
