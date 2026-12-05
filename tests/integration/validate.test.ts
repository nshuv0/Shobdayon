import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { type Connection, openDatabase } from "../../src/db/open";
import { senses, sources as sourcesTable } from "../../src/db/schema";
import type { LexicalEntry } from "../../src/schema/entry";
import { buildSchemaFiles } from "../../src/schema/generate";
import { checkDataset } from "../../src/validation/dataset-rules";
import { hasErrors, renderJson, renderText } from "../../src/validation/report";
import { createSchemaValidators } from "../../src/validation/schema-validator";
import type { ValidationReport } from "../../src/validation/types";
import { checkEntryValue, DatasetIOError, validateDatabase } from "../../src/validation/validate";
import { cleanupDatasets, dbPath, makeDataset } from "../helpers/dataset";
import { defaultSources, first, loadFixture, makeEntry } from "../helpers/factory";

afterEach(cleanupDatasets);

const MEDIA = {
    "audio/000/bn-000003-p1.opus": new Uint8Array([1]),
    "images/000/bn-000003-i1.webp": new Uint8Array([1]),
};

function fixtures(): LexicalEntry[] {
    return ["matha.json", "bhalo.json", "with-media.json"].map(loadFixture);
}

/** Validates a makeDataset dir; `edit` may change the database first (as a direct edit would). */
function validate(
    dir: string,
    opts: { strict?: boolean; schemaDir?: string } = {},
    edit?: (db: Connection) => void,
): ValidationReport {
    const db = openDatabase(dbPath(dir));
    try {
        edit?.(db);
        const o: { strict: boolean; dataDir: string; schemaDir?: string } = {
            strict: opts.strict ?? false,
            dataDir: dir,
        };
        if (opts.schemaDir !== undefined) o.schemaDir = opts.schemaDir;
        return validateDatabase(db, o);
    } finally {
        db.$client.close();
    }
}

describe("validateDatabase", () => {
    test("valid dataset", async () => {
        const dir = await makeDataset(MEDIA, fixtures());
        const report = validate(dir);
        expect(report.findings).toEqual([]);
        expect(report.entryCount).toBe(3);
    });

    test("default schema dir works from any cwd", async () => {
        const dir = await makeDataset(MEDIA, fixtures());
        const cwd = process.cwd();
        const elsewhere = await mkdtemp(join(tmpdir(), "shobdayon-cwd-"));
        try {
            process.chdir(elsewhere);
            expect(validate(dir).entryCount).toBe(3);
        } finally {
            process.chdir(cwd);
            await rm(elsewhere, { recursive: true, force: true });
        }
    });

    test("empty database", async () => {
        const dir = await makeDataset();
        const report = validate(dir);
        expect(report.findings).toEqual([]);
        expect(report.entryCount).toBe(0);
    });

    test("missing media is reported against the entry", async () => {
        const dir = await makeDataset({}, [loadFixture("with-media.json")]);
        const codes = validate(dir).findings.map((f) => [f.code, f.file, f.path, f.severity]);
        expect(codes).toContainEqual([
            "audio-missing",
            "bn:000003",
            "/pronunciations/0/audio/file",
            "error",
        ]);
    });

    test("a schema-invalid row edited into the database is a schema error", async () => {
        const dir = await makeDataset({}, [makeEntry()]);
        const report = validate(dir, {}, (db) => {
            db.update(senses)
                .set({ part_of_speech: "bogus" })
                .where(eq(senses.id, "bn:000001:s1"))
                .run();
        });
        expect(report.findings.length).toBeGreaterThan(0);
        for (const f of report.findings) {
            expect(f).toMatchObject({ code: "schema", file: "bn:000001", severity: "error" });
        }
        expect(report.findings.some((f) => f.path === "/senses/0/part_of_speech")).toBe(true);
        expect(report.entryCount).toBe(1);
    });

    test("a valid registry is synced into the database", async () => {
        const dir = await makeDataset();
        const changed = [{ ...first([...defaultSources().values()]), notes: "Changed." }];
        await Bun.write(join(dir, "sources/sources.json"), JSON.stringify(changed));
        validate(dir);
        const db = openDatabase(dbPath(dir));
        const row = db.select({ notes: sourcesTable.notes }).from(sourcesTable).get();
        db.$client.close();
        expect(row?.notes).toBe("Changed.");
    });

    test("strict promotes warnings", async () => {
        const entry = makeEntry((e) => {
            first(e.senses).labels.push("not-a-real-label");
        });
        const dir = await makeDataset({}, [entry]);
        const loose = validate(dir);
        expect(loose.findings).toHaveLength(1);
        expect(first(loose.findings)).toMatchObject({
            code: "unknown-label",
            file: "bn:000001",
            path: "/senses/0/labels/1",
            severity: "warning",
        });
        expect(hasErrors(loose)).toBe(false);

        const strict = validate(dir, { strict: true });
        expect(first(strict.findings)).toMatchObject({ code: "unknown-label", severity: "error" });
        expect(hasErrors(strict)).toBe(true);
    });

    test("registry problems", async () => {
        const dir = await makeDataset({ "sources/sources.json": "[]" });
        const report = validate(dir);
        expect(report.findings).toHaveLength(1);
        expect(first(report.findings)).toMatchObject({
            code: "schema",
            file: "sources/sources.json",
            severity: "error",
        });
    });

    test("registry that is not JSON is a json-parse error", async () => {
        const dir = await makeDataset({ "sources/sources.json": "[ nope" });
        expect(first(validate(dir).findings)).toMatchObject({
            code: "json-parse",
            file: "sources/sources.json",
            severity: "error",
        });
    });

    test("duplicate source id in registry", async () => {
        const record = first([...defaultSources().values()]);
        const dir = await makeDataset({ "sources/sources.json": JSON.stringify([record, record]) });
        const report = validate(dir);
        expect(report.findings).toHaveLength(1);
        expect(first(report.findings)).toMatchObject({
            code: "duplicate-id",
            file: "sources/sources.json",
            path: "/1/id",
        });
    });

    test("missing registry and missing data dir are IO errors", async () => {
        const dir = await makeDataset();
        await rm(join(dir, "sources/sources.json"));
        expect(() => validate(dir)).toThrow(DatasetIOError);
        expect(() => validate(dir)).toThrow(/sources\.json/);
        const db = openDatabase(dbPath(dir));
        const missing = join(dir, "nope");
        try {
            expect(() => validateDatabase(db, { strict: false, dataDir: missing })).toThrow(
                `Data directory not found: ${missing}`,
            );
        } finally {
            db.$client.close();
        }
    });

    test("unloadable schema dir is an IO error", async () => {
        const dir = await makeDataset();
        expect(() => validate(dir, { schemaDir: join(dir, "no-schema") })).toThrow(DatasetIOError);
    });
});

describe("report", () => {
    async function reportWithOneError(): Promise<ValidationReport> {
        const entry = makeEntry((e) => {
            first(e.senses).labels.push("not-a-real-label");
        });
        const dir = await makeDataset({}, [entry]);
        return validate(dir, { strict: true });
    }

    test("renderText summary", async () => {
        const text = renderText(await reportWithOneError());
        expect(text).toContain("bn:000001");
        expect(text).toContain("unknown-label");
        expect(text).toContain("1 error");
        expect(text).toContain("1 entry");
    });

    test("renderText orders files and paths and prints per-code counts", async () => {
        const report = {
            strict: false,
            entryCount: 2,
            findings: [
                { code: "schema", severity: "error", file: "b.json", path: "/z", message: "m1" },
                { code: "schema", severity: "error", file: "a.json", path: "/y", message: "m2" },
                { code: "schema", severity: "error", file: "a.json", path: "/x", message: "m3" },
                {
                    code: "unknown-label",
                    severity: "warning",
                    file: "a.json",
                    path: "/w",
                    message: "m4",
                },
            ],
        } as const;
        const text = renderText({ ...report, findings: [...report.findings] });
        const pos = (needle: string) => text.indexOf(needle);
        expect(pos("a.json")).toBeLessThan(pos("b.json"));
        expect(pos("/w")).toBeLessThan(pos("/x"));
        expect(pos("/x")).toBeLessThan(pos("/y"));
        expect(text).toContain("2 entries checked: 3 errors, 1 warning");
        expect(text).toContain("  schema (error): 3");
        expect(text).toContain("  unknown-label (warning): 1");
    });

    test("renderJson round-trips", async () => {
        const report = await reportWithOneError();
        const parsed = JSON.parse(renderJson(report));
        expect(parsed.findings).toEqual(report.findings);
        expect(parsed.summary).toEqual({ errors: 1, warnings: 0, byCode: { "unknown-label": 1 } });
    });
});

describe("single-entry validation (backend use)", () => {
    const deps = () => ({
        validators: createSchemaValidators(buildSchemaFiles()),
        sources: defaultSources(),
        mediaExists: () => true,
    });

    test("a submission checked against an existing index carries the duplicate findings", () => {
        const existing = ["matha.json", "bhalo.json"].map((name) => {
            const entry = loadFixture(name);
            const checked = checkEntryValue(entry.id, entry, deps());
            expect(checked.findings).toEqual([]);
            if (checked.index === null) throw new Error(`no index for ${name}`);
            return checked.index;
        });

        // The submission reuses bhalo's ID (bn:000002). Its label is free-form.
        const submission = checkEntryValue("submissions/42", loadFixture("bhalo.json"), deps());
        expect(submission.findings).toEqual([]);
        if (submission.index === null) throw new Error("submission not indexed");

        const findings = checkDataset([...existing, submission.index]);
        const duplicateIds = findings.filter((f) => f.code === "duplicate-id");
        expect(duplicateIds.length).toBeGreaterThan(0);
        for (const f of duplicateIds) {
            expect(f).toMatchObject({ severity: "error", file: "submissions/42" });
        }
        expect(duplicateIds).toContainEqual({
            code: "duplicate-id",
            severity: "error",
            file: "submissions/42",
            entry_id: "bn:000002",
            path: "/id",
            message: 'ID "bn:000002" is already used in bn:000002.',
        });
    });

    test("a schema-invalid submission has findings and no index", () => {
        const checked = checkEntryValue("submissions/43", { id: "nope" }, deps());
        expect(checked.index).toBeNull();
        expect(checked.findings.length).toBeGreaterThan(0);
        for (const f of checked.findings) {
            expect(f).toMatchObject({ code: "schema", severity: "error", file: "submissions/43" });
        }
    });
});
