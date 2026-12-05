import { describe, expect, test } from "bun:test";
import { readEntry, writeEntry } from "../../src/db/entries";
import { openDatabase } from "../../src/db/open";
import {
    assignItemIds,
    commitChange,
    currentVersion,
    getVersion,
    listVersions,
    nextEntryId,
    StaleError,
    versionsByAuthor,
} from "../../src/edit/history";
import { editDb, makeUser, plain } from "../helpers/edit";
import { makeEntry } from "../helpers/factory";

describe("migration 4", () => {
    test("creates the editing tables", () => {
        const db = openDatabase(":memory:");
        const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get();
        expect(version?.user_version).toBe(4);
        const tables = db
            .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
            .all()
            .map((r) => r.name);
        expect(tables).toEqual(
            expect.arrayContaining(["entry_versions", "proposals", "proposal_comments"]),
        );
        const columns = db
            .query<{ name: string }, []>("PRAGMA table_info(users)")
            .all()
            .map((r) => r.name);
        expect(columns).toContain("deleted_at");
    });
});

describe("commitChange", () => {
    test("first edit stores a baseline then the change", () => {
        const db = editDb();
        const original = plain(makeEntry());
        writeEntry(db, original);
        const changed = makeEntry((e) => {
            e.lemma = "মাথা২";
        });
        const n = commitChange(db, {
            entryId: original.id,
            baseN: 0,
            entry: changed,
            kind: "edit",
            authorId: null,
            reason: "test",
        });
        expect(n).toBe(2);
        const baseline = getVersion(db, original.id, 1);
        expect(baseline?.kind).toBe("baseline");
        expect(baseline?.reason).toBe("before first edit");
        expect(baseline?.entry).toEqual(original);
        expect(getVersion(db, original.id, 2)?.kind).toBe("edit");
        expect(readEntry(db, original.id)).toEqual(plain(changed));
        expect(currentVersion(db, original.id)).toBe(2);
    });

    test("stale base is refused and nothing is written", () => {
        const db = editDb();
        const original = plain(makeEntry());
        writeEntry(db, original);
        const change = {
            entryId: original.id,
            baseN: 0,
            kind: "edit" as const,
            authorId: null,
            reason: null,
        };
        commitChange(db, { ...change, entry: makeEntry((e) => (e.lemma = "এক")) });
        expect(() =>
            commitChange(db, { ...change, entry: makeEntry((e) => (e.lemma = "দুই")) }),
        ).toThrow(StaleError);
        expect(readEntry(db, original.id)?.lemma).toBe("এক");
        expect(currentVersion(db, original.id)).toBe(2);
    });

    test("remove keeps the word in history", () => {
        const db = editDb();
        const original = plain(makeEntry());
        writeEntry(db, original);
        const n = commitChange(db, {
            entryId: original.id,
            baseN: 0,
            entry: null,
            kind: "remove",
            authorId: null,
            reason: "duplicate",
        });
        expect(readEntry(db, original.id)).toBeNull();
        expect(getVersion(db, original.id, n)?.entry).toEqual(original);
        expect(getVersion(db, original.id, n)?.kind).toBe("remove");
    });

    test("a new word has no baseline", () => {
        const db = editDb();
        const entry = plain(makeEntry((e) => (e.id = "bn:000002")));
        entry.senses = [];
        const n = commitChange(db, {
            entryId: "bn:000002",
            baseN: 0,
            entry,
            kind: "proposal",
            authorId: null,
            reason: null,
        });
        expect(n).toBe(1);
        expect(listVersions(db, "bn:000002", { limit: 10, offset: 0 }).total).toBe(1);
    });
});

describe("listVersions and versionsByAuthor", () => {
    test("list newest first with author names", async () => {
        const db = editDb();
        const user = await makeUser(db, "nayef", "trusted");
        writeEntry(db, plain(makeEntry()));
        commitChange(db, {
            entryId: "bn:000001",
            baseN: 0,
            entry: makeEntry((e) => (e.lemma = "এক")),
            kind: "edit",
            authorId: user.id,
            reason: "one",
        });
        const { versions, total } = listVersions(db, "bn:000001", { limit: 10, offset: 0 });
        expect(total).toBe(2);
        expect(versions.map((v) => v.n)).toEqual([2, 1]);
        expect(versions[0]?.authorName).toBe("nayef");
        const mine = versionsByAuthor(db, user.id, { limit: 10, offset: 0 });
        expect(mine.total).toBe(1);
        expect(mine.versions[0]?.entry.lemma).toBe("এক");
    });
});

describe("nextEntryId", () => {
    test("skips removed and imported numbers", () => {
        const db = editDb();
        writeEntry(db, plain(makeEntry((e) => (e.id = "bn:000005"))));
        expect(nextEntryId(db)).toBe("bn:000006");
        db.run(
            "INSERT INTO entry_versions (entry_id, n, json, at, kind) VALUES ('bn:000009', 1, '{}', 'x', 'remove')",
        );
        expect(nextEntryId(db)).toBe("bn:000010");
        db.run(
            "INSERT INTO import_records (source, record_key, entry_id) VALUES ('x', 'k', 'bn:000012')",
        );
        expect(nextEntryId(db)).toBe("bn:000013");
    });

    test("starts at 1 and grows past six digits", () => {
        const db = editDb();
        expect(nextEntryId(db)).toBe("bn:000001");
        writeEntry(db, plain(makeEntry((e) => (e.id = "bn:999999"))));
        expect(nextEntryId(db)).toBe("bn:1000000");
    });
});

describe("assignItemIds", () => {
    test("never reuses an ID", () => {
        const db = editDb();
        // History once had a third sense.
        const withThree = plain(makeEntry());
        const s2 = withThree.senses[1];
        if (s2 === undefined) throw new Error("fixture");
        withThree.senses.push({ ...structuredClone(s2), id: "bn:000001:s3" });
        writeEntry(db, withThree);
        commitChange(db, {
            entryId: "bn:000001",
            baseN: 0,
            entry: plain(makeEntry()),
            kind: "edit",
            authorId: null,
            reason: null,
        });
        const draft = plain(makeEntry());
        draft.senses.push({
            ...structuredClone(s2),
            id: "",
            examples: [
                {
                    id: "",
                    text_bn: "উদাহরণ",
                    translation_en: null,
                    origin: "original",
                    sources: [],
                },
            ],
        });
        draft.forms.push({ id: "", text: "মাথার", type: "inflection", features: [], sources: [] });
        const out = assignItemIds(db, draft);
        expect(out.senses[2]?.id).toBe("bn:000001:s4");
        expect(out.senses[2]?.examples[0]?.id).toBe("bn:000001:s4:e1");
        expect(out.forms[0]?.id).toBe("bn:000001:f1");
        expect(out.senses[0]?.id).toBe("bn:000001:s1");
        // The input is not changed.
        expect(draft.senses[2]?.id).toBe("");
    });
});
