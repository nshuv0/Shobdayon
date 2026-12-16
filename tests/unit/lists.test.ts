import { afterEach, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { listAudit } from "../../src/auth/audit";
import { main } from "../../src/cli/main";
import { writeEntry } from "../../src/db/entries";
import { openDatabase } from "../../src/db/open";
import { readSources } from "../../src/db/sources";
import { deleteSource, repositoryIds, type SourceInput, saveSource } from "../../src/lists/sources";
import { knownLabels, listTerms, saveTerm, type Term } from "../../src/lists/terms";
import type { LexicalEntry } from "../../src/schema/entry";
import { createSchemaValidators } from "../../src/validation/schema-validator";
import { checkEntryValue } from "../../src/validation/validate";
import { cleanupDatasets, dbPath, makeDataset } from "../helpers/dataset";
import { editDb, editDeps, makeUser, plain } from "../helpers/edit";
import { first, loadFixture, makeEntry } from "../helpers/factory";

afterEach(cleanupDatasets);

const validators = createSchemaValidators();

/** The matha fixture with its first meaning citing `source`. */
function citing(source: string, labels?: string[]): LexicalEntry {
    return plain(
        makeEntry((e) => {
            const sense = first(e.senses);
            sense.sources = [{ source }];
            if (labels !== undefined) sense.labels = labels;
        }),
    );
}
const BOOK: SourceInput = {
    id: "abhidhan-1958",
    name: "বাংলা অভিধান",
    publisher: "Bangla Academy",
    url: "",
    licence: "reserved",
    notes: "",
};
const REPOSITORY = new Set(["shobdayon", "test-book"]);

async function setup() {
    const db = editDb();
    const maint = await makeUser(db, "maint", "maintainer");
    const user = await makeUser(db, "alice");
    const add = (input: Partial<SourceInput> = {}, create = true) =>
        saveSource(
            db,
            maint,
            { ...BOOK, ...input },
            { create, repository: REPOSITORY, validators },
        );
    return { db, maint, user, add };
}

describe("portal sources", () => {
    test("a maintainer adds a book: facts only, logged, and its licence fields follow the choice", async () => {
        const { db, add } = await setup();
        expect(add()).toBeNull();
        const s = readSources(db).find((x) => x.id === BOOK.id);
        expect(s).toMatchObject({
            category: "external",
            redistribution: "prohibited",
            commercial_use: "prohibited",
            license: { name: "All rights reserved", spdx: null, url: null },
            attribution_text: "বাংলা অভিধান, Bangla Academy",
        });
        expect(validators.registry([s])).toEqual([]);
        expect(listAudit(db, { action: "source.add", limit: 5, offset: 0 }).total).toBe(1);
    });

    test("refusals: a contributor, a taken or repository ID, bad fields", async () => {
        const { db, user, add } = await setup();
        expect(
            saveSource(db, user, BOOK, { create: true, repository: REPOSITORY, validators }),
        ).toBe("forbidden");
        expect(add({ id: "Has Space" })).toBe("id");
        expect(add({ name: "  " })).toBe("name");
        expect(add({ url: "javascript:alert(1)" })).toBe("url");
        expect(add({ licence: "mine" })).toBe("licence");
        expect(add({ id: "test-book" })).toBe("taken");
        expect(add({ id: "test-book" }, false)).toBe("repository");
        expect(add({ id: "nothing" }, false)).toBe("unknown");
        expect(add()).toBeNull();
        expect(add()).toBe("taken");
    });

    test("a change replaces the details; an uncited source can be deleted, a cited one cannot", async () => {
        const { db, maint, add } = await setup();
        add();
        expect(add({ licence: "cc-by", url: "https://example.org/b" }, false)).toBeNull();
        const s = readSources(db).find((x) => x.id === BOOK.id);
        expect([s?.redistribution, s?.url]).toEqual(["allowed", "https://example.org/b"]);
        expect(deleteSource(db, maint, "test-book", REPOSITORY)).toBe("repository");
        writeEntry(db, citing(BOOK.id));
        expect(deleteSource(db, maint, BOOK.id, REPOSITORY)).toBe("in-use");
        add({ id: "unused" });
        expect(deleteSource(db, maint, "unused", REPOSITORY)).toBeNull();
        expect(readSources(db).some((x) => x.id === "unused")).toBe(false);
    });

    test("the repository's IDs come from the registry file", async () => {
        const dir = await makeDataset();
        expect([...repositoryIds(dir)]).toEqual(["shobdayon"]);
    });
});

describe("quoting a source", () => {
    function quoted(source: string): LexicalEntry {
        return plain(
            makeEntry((e) => {
                first(e.senses).examples = [
                    {
                        id: "bn:000001:s1:e1",
                        text_bn: "মাথা ঠান্ডা রাখো।",
                        translation_en: null,
                        origin: "quoted",
                        sources: [{ source }],
                    },
                ];
            }),
        );
    }

    test("needs a licence that allows reuse", async () => {
        const { db, add } = await setup();
        add();
        add({ id: "open-book", licence: "cc0" });
        const deps = { ...editDeps(), sources: new Map(readSources(db).map((s) => [s.id, s])) };
        const codes = (source: string) =>
            checkEntryValue("bn:000001", quoted(source), deps)
                .findings.map((f) => [f.code, f.path, f.severity])
                .filter(([code]) => code === "example-citation");
        expect(codes(BOOK.id)).toEqual([["example-citation", "/senses/0/examples/0", "error"]]);
        expect(codes("open-book")).toEqual([]);
    });
});

describe("word lists", () => {
    const term = (code: string, over: Partial<Term> = {}): Term => ({
        kind: "label",
        code,
        nameBn: "আঞ্চলিক",
        nameEn: "regional",
        retired: false,
        ...over,
    });
    const builtIn = new Set(["formal"]);

    test("add, rename a built-in one, retire; retired terms stay known", async () => {
        const { db, maint } = await setup();
        expect(saveTerm(db, maint, term("regional"), { create: true, builtIn })).toBeNull();
        expect(
            saveTerm(db, maint, term("formal", { nameEn: "polite" }), { create: false, builtIn }),
        ).toBeNull();
        saveTerm(db, maint, term("regional", { retired: true }), { create: false, builtIn });
        expect(listTerms(db, "label").map((t) => [t.code, t.nameEn, t.retired])).toEqual([
            ["formal", "polite", false],
            ["regional", "regional", true],
        ]);
        expect(listTerms(db, "region")).toEqual([]);
        expect(knownLabels(db).has("regional")).toBe(true);
    });

    test("refusals", async () => {
        const { db, maint, user } = await setup();
        const save = (t: Term, create = true) => saveTerm(db, maint, t, { create, builtIn });
        expect(saveTerm(db, user, term("x"), { create: true, builtIn })).toBe("forbidden");
        expect(save(term("Bad Code"))).toBe("code");
        expect(save(term("x", { nameBn: " " }))).toBe("name");
        expect(save(term("formal"))).toBe("taken");
        expect(save(term("missing"), false)).toBe("unknown");
    });

    test("validate accepts an added label and a portal source that are only in the database", async () => {
        const dir = await makeDataset();
        const db = openDatabase(dbPath(dir));
        const maint = await makeUser(db, "maint", "maintainer");
        saveTerm(db, maint, term("regional"), { create: true, builtIn });
        saveSource(db, maint, BOOK, { create: true, repository: new Set(), validators });
        writeEntry(db, citing(BOOK.id, ["regional"]));
        db.$client.close();

        const out: string[] = [];
        const write = process.stdout.write.bind(process.stdout);
        process.stdout.write = ((c: string | Uint8Array) =>
            out.push(String(c)) > 0) as typeof write;
        try {
            await main(["validate", "--data", dir, "--format", "json"]);
        } finally {
            process.stdout.write = write;
        }
        expect(out.join("")).not.toContain("unknown-label");
        expect(out.join("")).not.toContain("unknown-source");
    });

    test("a download with a portal source loads into an empty database", async () => {
        const dir = await makeDataset({}, [plain(loadFixture("matha.json"))]);
        const db = openDatabase(dbPath(dir));
        const maint = await makeUser(db, "maint", "maintainer");
        saveSource(db, maint, BOOK, { create: true, repository: new Set(), validators });
        writeEntry(db, citing(BOOK.id));
        db.$client.close();
        const write = process.stdout.write.bind(process.stdout);
        process.stdout.write = (() => true) as typeof write;
        let codes: number[];
        try {
            const exported = await main(["export", "--data", dir]);
            const target = await makeDataset();
            const loaded = await main([
                "load",
                join(dir, "exports", "shobdayon-entries.jsonl"),
                "--data",
                target,
            ]);
            codes = [exported, loaded];
        } finally {
            process.stdout.write = write;
        }
        expect(codes).toEqual([0, 0]);
        const list = JSON.parse(await readFile(join(dir, "exports", "sources.json"), "utf8"));
        expect(list.map((s: { id: string }) => s.id)).toContain(BOOK.id);
        await writeFile(join(dir, "exports", "sources.json"), "not json");
        const again = await makeDataset();
        const err = process.stderr.write.bind(process.stderr);
        process.stderr.write = (() => true) as typeof err;
        try {
            expect(
                await main([
                    "load",
                    join(dir, "exports", "shobdayon-entries.jsonl"),
                    "--data",
                    again,
                ]),
            ).toBe(2);
        } finally {
            process.stderr.write = err;
        }
    });
});
