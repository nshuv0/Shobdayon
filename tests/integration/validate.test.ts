import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSchemaFiles } from "../../src/schema/generate";
import { canonicalizeEntry } from "../../src/store/canonical";
import { checkDataset } from "../../src/validation/dataset-rules";
import { hasErrors, renderJson, renderText } from "../../src/validation/report";
import { createSchemaValidators } from "../../src/validation/schema-validator";
import { checkEntryFile, DatasetIOError, validateDataset } from "../../src/validation/validate";
import { cleanupDatasets, entryFile, makeDataset } from "../helpers/dataset";
import { defaultSources, first, loadFixture, makeEntry } from "../helpers/factory";

afterEach(cleanupDatasets);

const strictOff = { strict: false };
const enc = (s: string) => new TextEncoder().encode(s);

function fixtureFiles(): Record<string, string | Uint8Array> {
    const files: Record<string, string | Uint8Array> = {};
    for (const name of ["matha.json", "bhalo.json", "with-media.json"]) {
        const [path, text] = entryFile(loadFixture(name));
        files[path] = text;
    }
    files["audio/000/bn-000003-p1.opus"] = new Uint8Array([1]);
    files["images/000/bn-000003-i1.webp"] = new Uint8Array([1]);
    return files;
}

describe("validateDataset", () => {
    test("valid dataset", async () => {
        const dir = await makeDataset(fixtureFiles());
        const report = await validateDataset(dir, strictOff);
        expect(report.findings).toEqual([]);
        expect(report.entryCount).toBe(3);
    });

    test("default schema dir works from any cwd", async () => {
        const dir = await makeDataset(fixtureFiles());
        const cwd = process.cwd();
        const elsewhere = await mkdtemp(join(tmpdir(), "shobdayon-cwd-"));
        try {
            process.chdir(elsewhere);
            const report = await validateDataset(dir, strictOff);
            expect(report.entryCount).toBe(3);
        } finally {
            process.chdir(cwd);
            await rm(elsewhere, { recursive: true, force: true });
        }
    });

    test("empty dataset", async () => {
        const dir = await makeDataset({ "entries/.gitkeep": "" });
        const report = await validateDataset(dir, strictOff);
        expect(report.findings).toEqual([]);
        expect(report.entryCount).toBe(0);
    });

    test("stray files", async () => {
        const dir = await makeDataset({
            "entries/.gitkeep": "",
            "entries/000/.gitkeep": "",
            "entries/000/.DS_Store": new Uint8Array([0, 1, 2, 255]),
        });
        const report = await validateDataset(dir, strictOff);
        expect(report.findings).toHaveLength(1);
        expect(first(report.findings)).toMatchObject({
            code: "file-path-mismatch",
            file: "entries/000/.DS_Store",
            severity: "error",
        });
    });

    test("symlinked, broken-symlink and FIFO entries are not regular files", async () => {
        const [path, text] = entryFile(loadFixture("matha.json"));
        const dir = await makeDataset({ "outside/bn-000001.json": text });
        await mkdir(join(dir, "entries/000"), { recursive: true });
        await symlink(join(dir, "outside/bn-000001.json"), join(dir, path));
        await symlink(join(dir, "missing.json"), join(dir, "entries/000/bn-000002.json"));
        const fifo = Bun.spawnSync(["mkfifo", join(dir, "entries/000/bn-000003.json")]);
        const report = await validateDataset(dir, strictOff);
        const files = [
            path,
            "entries/000/bn-000002.json",
            ...(fifo.success ? ["entries/000/bn-000003.json"] : []),
        ];
        expect(report.findings).toEqual(
            files.map((file) => ({
                code: "file-path-mismatch",
                severity: "error",
                file,
                path: "",
                message:
                    "Not a regular file (symlink or special file); entry files must be regular files.",
            })),
        );
        expect(report.entryCount).toBe(0);
    });

    test("BOM and CRLF", async () => {
        const [p1, t1] = entryFile(loadFixture("matha.json"));
        const [p2, t2] = entryFile(loadFixture("bhalo.json"));
        const dir = await makeDataset({
            [p1]: `\uFEFF${t1}`,
            [p2]: t2.replaceAll("\n", "\r\n"),
        });
        const report = await validateDataset(dir, strictOff);
        expect(report.findings).toHaveLength(2);
        expect(report.findings.every((f) => f.code === "not-canonical-format")).toBe(true);
        expect(report.findings.every((f) => f.severity === "warning" && f.path === "")).toBe(true);
        expect(report.findings.map((f) => f.file).sort()).toEqual([p1, p2].sort());
        expect(report.entryCount).toBe(2);
    });

    test("invalid UTF-8", async () => {
        const [good, text] = entryFile(loadFixture("matha.json"));
        const dir = await makeDataset({
            [good]: text,
            "entries/000/bn-000002.json": new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
        });
        const report = await validateDataset(dir, strictOff);
        expect(report.findings).toHaveLength(1);
        expect(first(report.findings)).toMatchObject({
            code: "json-parse",
            file: "entries/000/bn-000002.json",
            severity: "error",
        });
        expect(report.entryCount).toBe(1);
    });

    test("duplicate key is a json-parse error with its pointer", async () => {
        const [path, text] = entryFile(
            makeEntry((e) => {
                first(e.senses).definition_en = "head";
            }),
        );
        const dup = text.replace(
            '"definition_en": "head",',
            '"definition_en": "head", "definition_en": null,',
        );
        expect(dup).not.toBe(text);
        const dir = await makeDataset({ [path]: dup });
        const report = await validateDataset(dir, strictOff);
        expect(report.findings).toEqual([
            {
                code: "json-parse",
                severity: "error",
                file: path,
                path: "/senses/0/definition_en",
                message: 'Duplicate key "definition_en" at /senses/0.',
            },
        ]);
        expect(report.entryCount).toBe(0);
    });

    test("inexact number is a json-parse error with its pointer", async () => {
        const [path, text] = entryFile(
            makeEntry((e) => {
                e.extensions = { shobdayon: { n: 0 } };
            }),
        );
        const big = text.replace('"n": 0', '"n": 12345678901234567890');
        expect(big).not.toBe(text);
        const dir = await makeDataset({ [path]: big });
        const report = await validateDataset(dir, strictOff);
        expect(report.findings).toEqual([
            {
                code: "json-parse",
                severity: "error",
                file: path,
                path: "/extensions/shobdayon/n",
                message:
                    "Number 12345678901234567890 at /extensions/shobdayon/n cannot be represented exactly; store it as a string.",
            },
        ]);
    });

    test("schema-invalid entry does not crash rules", async () => {
        const bad = { ...makeEntry(), senses: "x" };
        const dir = await makeDataset({ "entries/000/bn-000001.json": JSON.stringify(bad) });
        const report = await validateDataset(dir, strictOff);
        expect(report.findings.length).toBeGreaterThan(0);
        for (const f of report.findings) {
            expect(f).toMatchObject({ code: "schema", file: "entries/000/bn-000001.json" });
        }
        expect(report.findings.some((f) => f.path === "/senses")).toBe(true);
        expect(report.entryCount).toBe(0);
    });

    test("file path mismatch", async () => {
        const entry = makeEntry((e) => {
            e.id = "bn:000002";
            for (const s of e.senses) s.id = s.id.replace("bn:000001", "bn:000002");
            for (const s of e.senses)
                for (const ex of s.examples) ex.id = ex.id.replace("bn:000001", "bn:000002");
        });
        const dir = await makeDataset({
            "entries/000/bn-000001.json": canonicalizeEntry(entry),
        });
        const report = await validateDataset(dir, strictOff);
        const found = report.findings.filter((f) => f.code === "file-path-mismatch");
        expect(found).toHaveLength(1);
        expect(first(found)).toMatchObject({
            file: "entries/000/bn-000001.json",
            path: "/id",
            entry_id: "bn:000002",
            severity: "error",
        });
        expect(report.entryCount).toBe(1);
    });

    test("duplicate id across files is found by orchestration", async () => {
        const [path, text] = entryFile(makeEntry());
        const dir = await makeDataset({ [path]: text, "entries/000/zz-copy.json": text });
        const report = await validateDataset(dir, strictOff);
        expect(
            report.findings.some(
                (f) =>
                    f.code === "duplicate-id" &&
                    f.file === "entries/000/zz-copy.json" &&
                    f.path === "/id",
            ),
        ).toBe(true);
    });

    test("valid entry at a non-canonical file name is a path mismatch", async () => {
        const [, text] = entryFile(makeEntry());
        const dir = await makeDataset({ "entries/000/zz-copy.json": text });
        const report = await validateDataset(dir, strictOff);
        const found = report.findings.filter((f) => f.code === "file-path-mismatch");
        expect(found).toHaveLength(1);
        expect(first(found)).toMatchObject({
            file: "entries/000/zz-copy.json",
            path: "/id",
            entry_id: "bn:000001",
            severity: "error",
        });
        expect(report.entryCount).toBe(1);
    });

    test("unreadable entry file is a DatasetIOError naming the file", async () => {
        if (process.getuid?.() === 0) return; // root ignores file modes
        const [path, text] = entryFile(makeEntry());
        const dir = await makeDataset({ [path]: text });
        await chmod(join(dir, path), 0o000);
        try {
            const err = await validateDataset(dir, strictOff).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(DatasetIOError);
            expect(String((err as Error).message)).toContain(path);
            expect((err as Error).cause).toBeDefined();
        } finally {
            await chmod(join(dir, path), 0o644);
        }
    });

    test("processing failure in one file is a DatasetIOError naming the file", async () => {
        const entry = makeEntry();
        const [path] = entryFile(entry);
        // Valid JSON, valid per schema (extensions values are free-form), but too deep to canonicalize.
        const depth = 200_000;
        const text = `${JSON.stringify({ ...entry, extensions: { x: 0 } }).slice(0, -3)}${"[".repeat(depth)}${"]".repeat(depth)}}}`;
        const dir = await makeDataset({ [path]: text });
        const err = await validateDataset(dir, strictOff).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(DatasetIOError);
        expect(String((err as Error).message)).toContain(path);
        expect((err as Error).cause).toBeDefined();
    });

    test("strict promotes warnings", async () => {
        const entry = makeEntry((e) => {
            first(e.senses).labels.push("not-a-real-label");
        });
        const dir = await makeDataset({ [entryFile(entry)[0]]: canonicalizeEntry(entry) });
        const loose = await validateDataset(dir, strictOff);
        expect(loose.findings).toHaveLength(1);
        expect(first(loose.findings)).toMatchObject({
            code: "unknown-label",
            path: "/senses/0/labels/1",
            severity: "warning",
        });
        expect(hasErrors(loose)).toBe(false);

        const strict = await validateDataset(dir, { strict: true });
        expect(first(strict.findings)).toMatchObject({ code: "unknown-label", severity: "error" });
        expect(hasErrors(strict)).toBe(true);
    });

    test("registry problems", async () => {
        const dir = await makeDataset({
            "entries/.gitkeep": "",
            "sources/sources.json": "[]",
        });
        const report = await validateDataset(dir, strictOff);
        expect(report.findings).toHaveLength(1);
        expect(first(report.findings)).toMatchObject({
            code: "schema",
            file: "sources/sources.json",
            severity: "error",
        });
    });

    test("duplicate source id in registry", async () => {
        const base = await makeDataset({ "entries/.gitkeep": "" });
        const text = await Bun.file(join(base, "sources/sources.json")).text();
        const record = first(JSON.parse(text) as unknown[]);
        const dir = await makeDataset({
            "entries/.gitkeep": "",
            "sources/sources.json": JSON.stringify([record, record]),
        });
        const report = await validateDataset(dir, strictOff);
        expect(report.findings).toHaveLength(1);
        expect(first(report.findings)).toMatchObject({
            code: "duplicate-id",
            file: "sources/sources.json",
            path: "/1/id",
        });
    });

    test("missing registry", async () => {
        const dir = await makeDataset({ "entries/.gitkeep": "" });
        await rm(join(dir, "sources/sources.json"));
        await expect(validateDataset(dir, strictOff)).rejects.toThrow(DatasetIOError);
        await expect(validateDataset(dir, strictOff)).rejects.toThrow(/sources\.json/);
    });

    test("missing entries dir and missing data dir", async () => {
        const dir = await makeDataset({});
        await expect(validateDataset(dir, strictOff)).rejects.toThrow(/entries/);
        const missing = join(dir, "nope");
        await expect(validateDataset(missing, strictOff)).rejects.toThrow(DatasetIOError);
        await expect(validateDataset(missing, strictOff)).rejects.toThrow(
            `Data directory not found: ${missing}`,
        );
    });

    test("unloadable schema dir is an IO error", async () => {
        const dir = await makeDataset({ "entries/.gitkeep": "" });
        await expect(
            validateDataset(dir, { strict: false, schemaDir: join(dir, "no-schema") }),
        ).rejects.toThrow(DatasetIOError);
    });
});

describe("report", () => {
    async function reportWithOneError() {
        const dir = await makeDataset({ "entries/000/bn-000001.json": enc("{") });
        return validateDataset(dir, strictOff);
    }

    test("renderText summary", async () => {
        const text = renderText(await reportWithOneError());
        expect(text).toContain("entries/000/bn-000001.json");
        expect(text).toContain("json-parse");
        expect(text).toContain("1 error");
        expect(text).toContain("0 entries");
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
        expect(parsed.summary).toEqual({ errors: 1, warnings: 0, byCode: { "json-parse": 1 } });
    });
});

describe("single-entry validation (backend use)", () => {
    test("a submission checked against an existing index carries the duplicate findings", () => {
        const deps = {
            validators: createSchemaValidators(buildSchemaFiles()),
            sources: defaultSources(),
            mediaExists: () => true,
        };
        const existing = ["matha.json", "bhalo.json"].map((name) => {
            const [file, text] = entryFile(loadFixture(name));
            const checked = checkEntryFile(file, enc(text), deps);
            expect(checked.findings).toEqual([]);
            if (checked.index === null) throw new Error(`no index for ${file}`);
            return checked.index;
        });

        // The submission reuses bhalo's ID (bn:000002). Its file label is free-form.
        const [, text] = entryFile(loadFixture("bhalo.json"));
        const submission = checkEntryFile("submissions/42.json", enc(text), deps);
        expect(submission.findings.map((f) => [f.code, f.severity, f.path])).toEqual([
            ["file-path-mismatch", "error", "/id"],
        ]);
        if (submission.index === null) throw new Error("submission not indexed");

        const findings = checkDataset([...existing, submission.index]);
        const duplicateIds = findings.filter((f) => f.code === "duplicate-id");
        expect(duplicateIds.length).toBeGreaterThan(0);
        for (const f of duplicateIds) {
            expect(f).toMatchObject({ severity: "error", file: "submissions/42.json" });
        }
        expect(duplicateIds).toContainEqual({
            code: "duplicate-id",
            severity: "error",
            file: "submissions/42.json",
            entry_id: "bn:000002",
            path: "/id",
            message: 'ID "bn:000002" is already used in entries/000/bn-000002.json.',
        });
    });

    test("an undecodable submission has findings and no index", () => {
        const deps = {
            validators: createSchemaValidators(buildSchemaFiles()),
            sources: defaultSources(),
            mediaExists: () => true,
        };
        const checked = checkEntryFile("entries/000/bn-000009.json", enc("{ nope"), deps);
        expect(checked.index).toBeNull();
        expect(checked.findings.map((f) => [f.code, f.severity, f.path])).toEqual([
            ["json-parse", "error", ""],
        ]);
    });
});
