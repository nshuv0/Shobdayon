import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    deleteEntry,
    entryCount,
    readAllEntries,
    readEntry,
    writeEntry,
} from "../../src/db/entries";
import { loadIdMap, saveIdMap } from "../../src/db/id-maps";
import { MIGRATIONS } from "../../src/db/migrations";
import { DatabaseVersionError, openDatabase } from "../../src/db/open";
import { readSources, syncSources } from "../../src/db/sources";
import type { LexicalEntry } from "../../src/schema/entry";
import { canonicalizeEntry } from "../../src/store/canonical";
import { defaultSources, externalSource, loadFixture, makeEntry } from "../helpers/factory";

const dirs: string[] = [];
afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function freshDb(): Promise<{ db: Database; path: string }> {
    const dir = await mkdtemp(join(tmpdir(), "shobdayon-db-"));
    dirs.push(dir);
    const path = join(dir, "test.db");
    const db = openDatabase(path);
    syncSources(db, [...defaultSources().values(), externalSource]);
    return { db, path };
}

/** The stored form: `$schema` is a file hint and is not kept. */
function stored(entry: LexicalEntry): unknown {
    const { $schema: _, ...rest } = entry;
    return JSON.parse(canonicalizeEntry(rest));
}

/** An entry using every optional field and every kind of item. */
function richEntry(): LexicalEntry {
    return makeEntry((e) => {
        e.homograph = 2;
        e.editorial_note = "Note.";
        e.review = {
            status: "approved",
            reviewed_by: "tester",
            reviewed_at: "2026-12-05T10:00:00Z",
            note: "ok",
        };
        e.extensions = {
            "test-book": { nested: [1, "x", { y: null }], text: "e\u0301 not NFC", n: 1.5 },
        };
        const sense = e.senses[0];
        if (sense === undefined) throw new Error("fixture has no sense");
        sense.relations = [
            {
                type: "synonym",
                target: { entry: "bn:000002", sense: "bn:000002:s1" },
                sources: [{ source: "test-book", ref: "p. 1", url: "https://example.org/a" }],
            },
            { type: "antonym", target: { entry: "bn:000002" }, sources: [] },
            { type: "see_also", target: { lemma: "মাথা" }, sources: [{ source: "shobdayon" }] },
        ];
        // Borrow with-media's image and audio, re-scoped to this entry's IDs.
        const media = JSON.parse(
            JSON.stringify(loadFixture("with-media.json")).replaceAll("bn:000003", e.id),
        ) as LexicalEntry;
        sense.images = media.senses[0]?.images ?? [];
        e.pronunciations = media.pronunciations;
    });
}

describe("migrations", () => {
    test("a new database is at the latest schema version", async () => {
        const { db } = await freshDb();
        const row = db.query<{ user_version: number }, []>("PRAGMA user_version").get();
        expect(row?.user_version).toBe(MIGRATIONS.length);
    });

    test("read-only open refuses a database at an older version", async () => {
        const dir = await mkdtemp(join(tmpdir(), "shobdayon-db-"));
        dirs.push(dir);
        const path = join(dir, "empty.db");
        const { Database } = await import("bun:sqlite");
        new Database(path, { create: true }).close();
        expect(() => openDatabase(path, { readonly: true })).toThrow(DatabaseVersionError);
    });
});

describe("entries round-trip", () => {
    for (const name of readdirSync(join(import.meta.dir, "..", "fixtures", "entries"))) {
        test(`fixture ${name}`, async () => {
            const { db } = await freshDb();
            const entry = loadFixture(name);
            writeEntry(db, entry);
            expect(stored(readEntry(db, entry.id) as LexicalEntry)).toEqual(stored(entry));
        });
    }

    test("every optional field present", async () => {
        const { db } = await freshDb();
        const entry = richEntry();
        writeEntry(db, entry);
        const back = readEntry(db, entry.id);
        expect(back).toEqual(stored(entry) as LexicalEntry);
        expect(back?.extensions).toEqual(entry.extensions);
    });

    test("optional fields stay absent, not null", async () => {
        const { db } = await freshDb();
        const entry = loadFixture("bhalo.json");
        writeEntry(db, entry);
        const back = readEntry(db, entry.id);
        expect(back).not.toHaveProperty("homograph");
        expect(back).not.toHaveProperty("extensions");
        expect(back?.review).toEqual({ status: entry.review.status });
    });

    test("readAllEntries returns every entry sorted by ID", async () => {
        const { db } = await freshDb();
        const entries = [loadFixture("with-media.json"), richEntry(), loadFixture("bhalo.json")];
        for (const e of entries) writeEntry(db, e);
        const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : 1));
        expect(readAllEntries(db)).toEqual(sorted.map(stored) as LexicalEntry[]);
    });
});

describe("rewrites and deletes", () => {
    const childTables = [
        "senses",
        "sense_glosses",
        "sense_labels",
        "examples",
        "relations",
        "images",
        "forms",
        "form_features",
        "pronunciations",
        "etymologies",
        "citations",
        "search_terms",
    ];
    const counts = (db: Database): Record<string, number> =>
        Object.fromEntries(
            childTables.map((t) => [
                t,
                db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${t}`).get()?.n ?? 0,
            ]),
        );

    test("rewriting an entry with fewer items leaves no old rows", async () => {
        const { db } = await freshDb();
        writeEntry(db, richEntry());
        const small = makeEntry((e) => {
            e.senses = e.senses.slice(0, 1);
            e.forms = [];
            e.pronunciations = [];
            e.etymologies = [];
        });
        writeEntry(db, small);
        const fresh = await freshDb();
        writeEntry(fresh.db, small);
        expect(counts(db)).toEqual(counts(fresh.db));
    });

    test("deleting an entry removes all its rows and its search terms", async () => {
        const { db } = await freshDb();
        const entry = richEntry();
        writeEntry(db, entry);
        deleteEntry(db, entry.id);
        expect(entryCount(db)).toBe(0);
        for (const n of Object.values(counts(db))) expect(n).toBe(0);
        const hits = db.query("SELECT rowid FROM search_en WHERE search_en MATCH 'head'").all();
        expect(hits).toEqual([]);
    });

    test("English search finds a gloss by word prefix", async () => {
        const { db } = await freshDb();
        const entry = makeEntry();
        writeEntry(db, entry);
        const gloss = entry.senses[0]?.glosses_en[0] ?? "";
        const word = gloss.split(/\W+/u).find((w) => w.length > 2) ?? "";
        const rows = db
            .query<{ entry_id: string }, [string]>(
                "SELECT t.entry_id FROM search_en JOIN search_terms t ON t.id = search_en.rowid WHERE search_en MATCH ?",
            )
            .all(`"${word.slice(0, 3)}"*`);
        expect(rows.map((r) => r.entry_id)).toContain(entry.id);
    });

    test("a citation of a source missing from the registry is rejected", async () => {
        const { db } = await freshDb();
        const entry = makeEntry((e) => {
            e.sources = [{ source: "not-registered" }];
        });
        expect(() => writeEntry(db, entry)).toThrow(/FOREIGN KEY/u);
    });
});

describe("sources and ID maps", () => {
    test("sources round-trip and sync is an upsert", async () => {
        const { db } = await freshDb();
        const changed = { ...externalSource, notes: "updated" };
        syncSources(db, [changed]);
        expect(readSources(db)).toEqual(
            [...defaultSources().values(), changed].sort((a, b) => (a.id < b.id ? -1 : 1)),
        );
    });

    test("ID maps round-trip and saving replaces the old map", async () => {
        const { db } = await freshDb();
        saveIdMap(db, {
            source: "wiktionary-en",
            records: { old: "bn:000001" },
            items: { "old|s": { id: "bn:000001:s1", hash: "a" } },
        });
        const map = {
            source: "wiktionary-en" as const,
            records: { "w|noun|0": "bn:000002" },
            items: { "w|noun|0|s1": { id: "bn:000002:s1", hash: "b" } },
        };
        saveIdMap(db, map);
        expect(loadIdMap(db, "wiktionary-en")).toEqual(map);
        expect(loadIdMap(db, "wikidata-lexemes").records).toEqual({});
    });
});
