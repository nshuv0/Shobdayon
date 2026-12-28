import { afterEach, beforeEach, expect, test } from "bun:test";
import { deleteEntry, readEntry, writeEntry } from "../../src/db/entries";
import { type Connection, openDatabase } from "../../src/db/open";
import { forms, search_index_version, search_keys } from "../../src/db/schema";
import { ensureSearchIndex } from "../../src/db/search-index";
import { syncSources } from "../../src/db/sources";
import { approveProposal, saveProposal } from "../../src/edit/proposals";
import { editScore, latinKeys, pluralBase, suggestible } from "../../src/search/rules";
import { type Group, searchResponse } from "../../web/src/lib/search";
import { editDeps, makeUser } from "../helpers/edit";
import { defaultSources, first, makeEntry } from "../helpers/factory";

let db: Connection;
let next: number;
beforeEach(() => {
    db = openDatabase(":memory:");
    syncSources(db, [...defaultSources().values()]);
    ensureSearchIndex(db);
    next = 1;
});
afterEach(() => db.$client.close());

function add(lemma: string, inflections: string[] = [], english = "head", homograph?: number) {
    const id = `bn:${String(next++).padStart(6, "0")}`;
    const entry = makeEntry((e) => {
        e.lemma = lemma;
        e.id = id;
        if (homograph) e.homograph = homograph;
        const sense = first(e.senses);
        sense.id = `${id}:s1`;
        sense.glosses_en = [english];
        e.senses = [sense];
        e.forms = inflections.map((text, i) => ({
            text,
            type: "inflection",
            features: [],
            sources: [],
            id: `${id}:f${i + 1}`,
        }));
    });
    writeEntry(db, entry);
    return entry;
}

function groups(q: string): Group[] {
    const result = searchResponse(db, new URLSearchParams({ q, v: "2" }));
    return result.filter((r): r is Group => !Array.isArray(r));
}
function results(q: string) {
    return groups(q).flatMap((g) => g.results);
}

test("editor retains tuples; exact, form, prefix and distinct homographs stay ordered", () => {
    add("দিগন্ত", ["দিগন্তকে", "দিগন্তকে", "দিগন্তের"]);
    add("দিগন্তকে", [], "head", 2);
    add("দিগন্তকে", [], "head", 1);
    add("দিগন্তকেও");
    expect(results("দিগন্তকে").map((r) => [r.reasons[0], r.homograph])).toEqual([
        ["exact", 2],
        ["exact", 1],
        ["form", 0],
        ["prefix", 0],
    ]);
    expect(results("দিগন্তের")).toMatchObject([
        { lemma: "দিগন্ত", matchedForm: "দিগন্তের", formType: "inflection", draft: true },
    ]);
    expect(searchResponse(db, new URLSearchParams({ q: "দিগন্তের" }))).toEqual([]);
    expect(searchResponse(db, new URLSearchParams({ q: "দিগন্ত" }))[0]).toEqual([
        "দিগন্ত",
        "bn-000001",
        first(makeEntry().senses).definition_bn ?? "",
        1,
        0,
    ]);
});

test("joiners survive display, exact written headwords win, normalized forms use the same key", () => {
    add("ক্\u200Dষ", ["ক্\u200Cষের"]);
    add("ক্ষ");
    expect(first(results("ক্ষ")).lemma).toBe("ক্ষ");
    expect(first(results("ক্\u200Dষ")).lemma).toBe("ক্\u200Dষ");
    expect(first(results("ক্ষের")).matchedForm).toBe("ক্\u200Cষের");
});

test("plural guesses require an existing base and never override a stored match", () => {
    add("বই");
    for (const q of ["বইগুলো", "বইগুলি"])
        expect(results(q)).toMatchObject([{ lemma: "বই", reasons: ["base"] }]);
    expect(pluralBase("কগুলো")).toBeNull();
    expect(pluralBase("বইগুলোও")).toBeNull();
    expect(pluralBase("বইগুলোওগুলো")).toBe("বইগুলোও");
    add("বইগুলো");
    add("আলো", ["বইগুলি"]);
    expect(first(results("বইগুলো")).reasons).toEqual(["exact"]);
    expect(first(results("বইগুলি")).reasons).toEqual(["form"]);
});

test("one edit, doubled conjuncts, no fuzzy expansion for direct hits or short/mixed input", () => {
    for (const [q, w] of [
        ["অভিধান্ন", "অভিধান"],
        ["পৃথিবি", "পৃথিবী"],
        ["পরিক্ষা", "পরীক্ষা"],
    ] as const) {
        add(w);
        expect(first(results(q))).toMatchObject({ lemma: w, reasons: ["spelling"] });
    }
    expect(editScore("ইত", "ঈত")).toBe(0);
    expect(editScore("কখগ", "কগখ")).toBe(1);
    expect(editScore("কখগ", "কখগঘ")).toBe(1);
    expect(editScore("কখগ", "কগঘ")).toBeNull();
    for (const q of ["কখ", "কখগ?", "কখগ৪", "কখগa", "ক".repeat(33)])
        expect(suggestible(q)).toBe(false);
    add("পরিক্ষার");
    expect(first(results("পরিক্ষা")).reasons).toEqual(["prefix"]);
    expect(results("")).toEqual([]);
    expect(results(`${" ".repeat(99)}😀`)).toEqual([]);
});

test("Banglish case, vowel variants, digraphs and exception readings", () => {
    for (const [word, ...queries] of [
        ["আকাশ", "akash", "AKaSh", "aakash"],
        ["শব্দ", "shobdo"],
        ["বৃষ্টি", "brishti"],
        ["ভালোবাসা", "valobasha", "bhalobasha"],
        ["নদী", "nodi", "nodee"],
    ] as const) {
        add(word);
        for (const q of queries)
            expect(
                results(q)
                    .slice(0, 3)
                    .map((r) => r.lemma),
            ).toContain(word);
    }
    expect(latinKeys("খাতা")).toContain("khata");
    expect(latinKeys("শক্তি")).toContain("shokti");
    expect(results("aka").some((r) => r.reasons.includes("latinPrefix"))).toBe(true);
    for (const q of ["ak", "a", "a-kash", "aka শ", "akash2", "akash akash"])
        expect(groups(q).some((g) => g.kind === "banglish")).toBe(false);
});

test("English priority, overlap and group budgets", () => {
    add("আকাশ", [], "akash");
    for (let i = 0; i < 22; i++) add("জল", [], "akash", i + 1);
    for (let i = 0; i < 8; i++) add("আকাশ", [], "sky", i + 1);
    const both = groups("akash");
    expect(both.map((g) => [g.kind, g.results.length])).toEqual([
        ["english", 15],
        ["banglish", 5],
    ]);
    const hits = both.flatMap((g) => g.results);
    expect(new Set(hits.map((r) => r.slug)).size).toBe(20);
    expect(first(hits).reasons).toEqual(["english", "latin"]);
    expect(first(groups("sky")).kind).toBe("english");
    add("নদী");
    add("বই", [], "nodical");
    expect(groups("nodi").map((g) => g.kind)).toEqual(["banglish", "english"]);
});

test("legacy backfill, rollback, replacement and removal keep derived matches in sync", () => {
    const entry = add("আকাশ", ["আকা\u200Dশের"]);
    db.delete(search_keys).run();
    db.delete(search_index_version).run();
    db.update(forms).set({ normalized: null }).run();
    expect(first(results("আকাশ")).lemma).toBe("আকাশ");
    expect(results("akash")).toEqual([]);
    ensureSearchIndex(db);
    ensureSearchIndex(db);
    expect(first(results("akash")).lemma).toBe("আকাশ");
    expect(first(results("আকাশের")).matchedForm).toBe("আকা\u200Dশের");
    expect(readEntry(db, entry.id)?.forms).toEqual(entry.forms);
    const change = { ...entry, lemma: "নদী", forms: [] };
    expect(() =>
        db.transaction((tx) => {
            writeEntry(tx, change);
            throw new Error("stop");
        }),
    ).toThrow("stop");
    expect(results("akash")).toHaveLength(1);
    writeEntry(db, change);
    expect(results("akash")).toEqual([]);
    expect(results("আকাশের")).toEqual([]);
    expect(results("nodi")).toHaveLength(1);
    deleteEntry(db, entry.id);
    expect(results("nodi")).toEqual([]);
    expect(db.select().from(search_keys).all()).toHaveLength(0);
});

test("unpublished proposals cannot leak into either search path", async () => {
    const alice = await makeUser(db, "alice");
    const maint = await makeUser(db, "maint", "maintainer");
    const deps = editDeps();
    const entry = add("মাথা");
    entry.lemma = "আকাশ";
    entry.forms.push({ id: "", text: "আকাশের", type: "inflection", features: [], sources: [] });
    const proposal = saveProposal(db, deps, alice, {
        entryId: entry.id,
        baseN: 0,
        entry,
        summary: "Update headword",
    });
    if (!proposal.ok) throw new Error(JSON.stringify(proposal));
    expect(results("akash")).toEqual([]);
    expect(results("আকাশের")).toEqual([]);
    const decision = approveProposal(
        db,
        maint,
        proposal.proposal.id,
        { note: null, checked: false, confirmChanged: false },
        deps,
    );
    expect(decision.ok).toBe(true);
    expect(first(results("akash")).lemma).toBe("আকাশ");
    expect(first(results("আকাশের")).lemma).toBe("আকাশ");
    expect(results("matha")).toEqual([]);
});
