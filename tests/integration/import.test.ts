import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { count, eq, ne } from "drizzle-orm";
import { runImport } from "../../src/cli/commands/import";
import { entryCount, readEntry } from "../../src/db/entries";
import { loadIdMap } from "../../src/db/id-maps";
import { openDatabase } from "../../src/db/open";
import { entries as entriesTable, entry_versions, search_uses } from "../../src/db/schema";
import { ensureSearchIndex } from "../../src/db/search-index";
import { readSources } from "../../src/db/sources";
import { commitChange, currentVersion, getVersion } from "../../src/edit/history";
import type { ValidationReport } from "../../src/validation/types";
import { validateDatabase } from "../../src/validation/validate";
import { cleanupDatasets, dbPath, makeDataset } from "../helpers/dataset";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURES = join(import.meta.dir, "..", "fixtures", "import");
const REGISTRY = readFileSync(join(ROOT, "data", "sources", "sources.json"), "utf8");

afterEach(cleanupDatasets);

function withDb<T>(data: string, fn: (db: ReturnType<typeof openDatabase>) => T): T {
    const db = openDatabase(dbPath(data));
    try {
        return fn(db);
    } finally {
        db.$client.close();
    }
}

function validate(data: string): ValidationReport {
    return withDb(data, (db) => validateDatabase(db, { strict: false, dataDir: data }));
}

/** A data dir with the real registry and an empty database. */
function registered(): Promise<string> {
    return makeDataset({ "sources/sources.json": REGISTRY });
}

/** Runs an import quietly; returns the exit code. */
async function quietImport(...args: Parameters<typeof runImport>): Promise<number> {
    const write = process.stdout.write;
    process.stdout.write = () => true;
    try {
        return await runImport(...args);
    } finally {
        process.stdout.write = write;
    }
}

describe("shobdayon import (end to end)", () => {
    test("imports all three fixtures into valid data, and a re-run changes nothing", async () => {
        const data = await registered();
        const db = dbPath(data);
        const root = await makeDataset();
        const inputs = {
            "wiktionary-en": "wiktionary-en.jsonl",
            "wikidata-lexemes": "wikidata-lexemes.jsonl",
            "wiktionary-bn": "wiktionary-bn.xml",
        } as const;
        for (const [source, file] of Object.entries(inputs) as [keyof typeof inputs, string][]) {
            expect(
                await quietImport(source, {
                    data,
                    db,
                    root,
                    dryRun: false,
                    input: join(FIXTURES, file),
                }),
            ).toBe(0);
        }
        const report = validate(data);
        expect(report.findings.filter((f) => f.severity === "error")).toEqual([]);
        // মাথা, পরীক্ষা (English Wiktionary), অংশ (Wikidata), কাঁঠাল and অইচিল (Bengali Wiktionary).
        expect(report.entryCount).toBe(5);

        const before = withDb(data, (d) => loadIdMap(d, "wiktionary-en"));
        expect(Object.keys(before.records).length).toBeGreaterThan(0);
        expect(
            await quietImport("wiktionary-en", {
                data,
                db,
                root,
                dryRun: false,
                input: join(FIXTURES, inputs["wiktionary-en"]),
            }),
        ).toBe(0);
        const json = JSON.parse(
            readFileSync(join(root, "sources", "wiktionary-en", "import-report.json"), "utf8"),
        );
        expect(json.counts).toMatchObject({
            newEntries: 0,
            created: 0,
            updated: 0,
            changedEntries: 0,
        });
        expect(withDb(data, (d) => loadIdMap(d, "wiktionary-en"))).toEqual(before);
    });

    test("a bulk import refreshes a previously empty search index", async () => {
        const data = await registered();
        const root = await makeDataset();
        withDb(data, ensureSearchIndex);
        for (const [source, file] of [
            ["wiktionary-en", "wiktionary-en.jsonl"],
            ["wiktionary-bn", "wiktionary-bn.xml"],
        ] as const) {
            expect(
                await quietImport(source, {
                    data,
                    db: dbPath(data),
                    root,
                    dryRun: false,
                    input: join(FIXTURES, file),
                }),
            ).toBe(0);
        }
        expect(withDb(data, (d) => d.select().from(search_uses).all()).length).toBeGreaterThan(0);
    });

    test("dry run writes neither entries nor sources", async () => {
        const data = await registered();
        const root = await makeDataset();
        const input = join(FIXTURES, "wiktionary-en.jsonl");
        expect(
            await quietImport("wiktionary-en", {
                data,
                db: dbPath(data),
                root,
                dryRun: true,
                input,
            }),
        ).toBe(0);
        expect(withDb(data, entryCount)).toBe(0);
        expect(withDb(data, readSources).map((s) => s.id)).toEqual(["shobdayon"]);
    });

    test("an import that produces an invalid entry writes nothing", async () => {
        const data = await registered();
        const db = dbPath(data);
        const root = await makeDataset();
        const good = join(FIXTURES, "wiktionary-en.jsonl");
        expect(
            await quietImport("wiktionary-en", { data, db, root, dryRun: false, input: good }),
        ).toBe(0);
        const count = withDb(data, entryCount);
        const map = withDb(data, (d) => loadIdMap(d, "wiktionary-en"));

        // A control character in a gloss is a `unicode-invalid` error.
        const bad = join(root, "bad.jsonl");
        const record = {
            word: "নতুন",
            pos: "noun",
            lang_code: "bn",
            senses: [{ glosses: ["bad \u0001 gloss"] }],
        };
        await Bun.write(bad, `${JSON.stringify(record)}\n`);
        const quiet = process.stderr.write;
        process.stderr.write = () => true;
        try {
            expect(
                await quietImport("wiktionary-en", { data, db, root, dryRun: false, input: bad }),
            ).toBe(1);
        } finally {
            process.stderr.write = quiet;
        }
        expect(withDb(data, entryCount)).toBe(count);
        expect(withDb(data, (d) => loadIdMap(d, "wiktionary-en"))).toEqual(map);
    });

    test("refuses an unregistered source and a missing input", async () => {
        const data = await makeDataset();
        const root = await makeDataset();
        const quiet = process.stderr.write;
        process.stderr.write = () => true;
        try {
            expect(
                await runImport("wiktionary-en", {
                    data,
                    db: dbPath(data),
                    root,
                    dryRun: false,
                    input: "x",
                }),
            ).toBe(1);
            const reg = await registered();
            expect(
                await runImport("wiktionary-en", {
                    data: reg,
                    db: dbPath(reg),
                    root,
                    dryRun: false,
                    input: join(root, "missing.jsonl"),
                }),
            ).toBe(2);
        } finally {
            process.stderr.write = quiet;
        }
    });
});

describe("imports and word history", () => {
    test("the highest removed ID is reserved across imports and reimports", async () => {
        const data = await registered();
        const opts = { data, db: dbPath(data), root: await makeDataset(), dryRun: false };
        const english = { ...opts, input: join(FIXTURES, "wiktionary-en.jsonl") };
        expect(await quietImport("wiktionary-en", english)).toBe(0);
        const entryId = "bn:000002";
        withDb(data, (db) => {
            expect(readEntry(db, entryId)?.lemma).toBe("মাথা");
            commitChange(db, {
                entryId,
                entry: null,
                baseN: 0,
                kind: "remove",
                authorId: null,
                reason: "remove",
            });
        });
        expect(await quietImport("wiktionary-en", english)).toBe(0);
        expect(
            await quietImport("wiktionary-bn", {
                ...opts,
                input: join(FIXTURES, "wiktionary-bn.xml"),
            }),
        ).toBe(0);
        withDb(data, (db) => {
            expect(readEntry(db, entryId)).toBeNull();
            expect(currentVersion(db, entryId)).toBe(2);
            expect(getVersion(db, entryId, 2)?.entry.lemma).toBe("মাথা");
            expect(readEntry(db, "bn:000003")).not.toBeNull();
            expect(entryCount(db)).toBe(3);
        });
    });

    test("an edit committed while input is being read survives the merge", async () => {
        const data = await registered();
        const opts = { data, db: dbPath(data), root: await makeDataset(), dryRun: false };
        const input = join(FIXTURES, "wiktionary-en.jsonl");
        expect(await quietImport("wiktionary-en", { ...opts, input })).toBe(0);
        const entryId = "bn:000002";
        const changed = join(opts.root, "new.jsonl");
        await Bun.write(
            changed,
            readFileSync(input, "utf8").replace("Inherited from", "Derived from"),
        );
        const importing = quietImport("wiktionary-en", { ...opts, input: changed });
        withDb(data, (db) => {
            const entry = readEntry(db, entryId);
            if (!entry) throw new Error("fixture");
            entry.editorial_note = "concurrent edit";
            commitChange(db, {
                entryId,
                entry,
                baseN: 0,
                kind: "edit",
                authorId: null,
                reason: "note",
            });
        });
        expect(await importing).toBe(0);
        withDb(data, (db) => {
            expect(readEntry(db, entryId)?.editorial_note).toBe("concurrent edit");
            expect(getVersion(db, entryId, 3)?.entry.editorial_note).toBe("concurrent edit");
        });
    });

    test("an upstream change to an unversioned draft advances the revision", async () => {
        const data = await registered();
        const opts = { data, db: dbPath(data), root: await makeDataset(), dryRun: false };
        const input = join(FIXTURES, "wiktionary-en.jsonl");
        expect(await quietImport("wiktionary-en", { ...opts, input })).toBe(0);
        const changed = join(opts.root, "new.jsonl");
        await Bun.write(
            changed,
            readFileSync(input, "utf8").replace("Inherited from", "Derived from"),
        );
        expect(await quietImport("wiktionary-en", { ...opts, input: changed })).toBe(0);
        expect(withDb(data, (db) => getVersion(db, "bn:000002", 2)?.kind)).toBe("import");
    });

    test("an import after a human edit appends an import version and keeps the edit", async () => {
        const data = await registered();
        const db = dbPath(data);
        const root = await makeDataset();
        const opts = { data, db, root, dryRun: false };
        const input = join(FIXTURES, "wiktionary-en.jsonl");
        expect(await quietImport("wiktionary-en", { ...opts, input })).toBe(0);

        // A person edits the first sense of মাথা.
        const id = withDb(data, (d) => {
            const row = d
                .select({ id: entriesTable.id })
                .from(entriesTable)
                .where(eq(entriesTable.lemma, "মাথা"))
                .get();
            if (row === undefined) throw new Error("মাথা not imported");
            const entry = readEntry(d, row.id);
            if (entry === null) throw new Error("missing");
            const sense = entry.senses[0];
            if (sense === undefined) throw new Error("no sense");
            sense.definition_bn = "মানুষের মাথা।";
            commitChange(d, {
                entryId: row.id,
                baseN: 0,
                entry,
                kind: "edit",
                authorId: null,
                reason: "human",
            });
            return row.id;
        });

        // The source changes the etymology of the same word.
        const changed = readFileSync(input, "utf8")
            .split("\n")
            .filter((l) => l.trim() !== "")
            .map((l) => {
                // The fixture has a deliberately broken line; keep it as it is.
                if (!l.includes("মাথা")) return l;
                const record = JSON.parse(l) as { word?: string; etymology_text?: string };
                if (record.word === "মাথা") record.etymology_text = "Changed upstream.";
                return JSON.stringify(record);
            })
            .join("\n");
        const changedFile = join(root, "changed.jsonl");
        await Bun.write(changedFile, `${changed}\n`);
        expect(await quietImport("wiktionary-en", { ...opts, input: changedFile })).toBe(0);

        withDb(data, (d) => {
            const entry = readEntry(d, id);
            expect(entry?.senses[0]?.definition_bn).toBe("মানুষের মাথা।");
            expect(entry?.etymologies.map((y) => y.text_en)).toContain("Changed upstream.");
            expect(currentVersion(d, id)).toBe(3);
            const last = getVersion(d, id, 3);
            expect(last?.kind).toBe("import");
            expect(last?.reason).toBe("import: wiktionary-en");
            expect(last?.authorId).toBeNull();
            expect(last?.entry).toEqual(entry ?? undefined);
            // Words nobody edited get no history.
            const others = d
                .select({ n: count() })
                .from(entry_versions)
                .where(ne(entry_versions.entry_id, id))
                .get();
            expect(others?.n).toBe(0);
        });
    });
});
