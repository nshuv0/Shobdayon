import { afterEach, beforeEach, expect, test } from "bun:test";
import { deleteEntry, readEntry, writeEntry } from "../../src/db/entries";
import { type Connection, openDatabase } from "../../src/db/open";
import { forms, search_index_version, search_keys, search_uses } from "../../src/db/schema";
import { ensureSearchIndex } from "../../src/db/search-index";
import { syncSources } from "../../src/db/sources";
import { approveProposal, saveProposal } from "../../src/edit/proposals";
import { reviewRevision } from "../../src/edit/revision";
import {
    banglaSound,
    latinSound,
    nearSkeletons,
    skeleton,
    soundDistance,
} from "../../src/search/sound";
import { search } from "../../web/src/lib/search";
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

function results(q: string) {
    return search(db, q);
}
function lemmas(q: string): string[] {
    return results(q).map((r) => r.lemma);
}

test("a Bangla word and what people type for it have the same sound", () => {
    for (const [word, ...typed] of [
        ["শিক্ষা", "shikkha", "sikkha"],
        ["বিজ্ঞান", "biggan", "bigyan"],
        ["স্বপ্ন", "shopno", "sopno"],
        ["বিদ্যালয়", "bidyaloy", "biddaloy"],
        ["মৃত্যু", "mrittu", "mrityu"],
        ["বৃষ্টি", "brishti", "bristi", "brishty"],
        ["ভালোবাসা", "valobasa", "bhalobasha"],
        ["যুদ্ধ", "juddho", "yuddho"],
        ["চাঁদ", "chad", "chand"],
        ["সূর্য", "shurjo"],
        ["বই", "boi"],
        ["বড়", "boro"],
        ["রাত", "raat"],
    ] as const) {
        for (const latin of typed) {
            const distance = soundDistance(latinSound(latin), banglaSound(word.normalize("NFC")));
            expect(distance, `${latin} ${word}`).toBeLessThan(0.4);
        }
    }
    // Common misspellings sound exactly the same.
    for (const [wrong, right] of [
        ["আকাস", "আকাশ"],
        ["সন্ধা", "সন্ধ্যা"],
        ["পরিক্ষা", "পরীক্ষা"],
        ["উজ্জল", "উজ্জ্বল"],
    ] as const)
        expect(banglaSound(wrong), wrong).toBe(banglaSound(right));
    expect(soundDistance(latinSound("din"), banglaSound("দান"))).toBeGreaterThan(0.45);
    expect(latinSound("zzzz")).toBe("");
    expect([banglaSound("abc"), banglaSound("৪২"), latinSound("42")]).toEqual(["", "", ""]);
});

test("skeletons keep the consonants, and one slip apart is near", () => {
    expect(skeleton(banglaSound("শিক্ষা"))).toBe("sk");
    const near = nearSkeletons("sk");
    for (const key of ["s", "k", "stk", "st"]) expect(near).toContain(key);
    expect(near).not.toContain("sk");
    expect(near).not.toContain("tt");
});

test("the word itself, then its homographs, inflected forms and longer words", () => {
    add("দিগন্ত", ["দিগন্তকে", "দিগন্তকে", "দিগন্তের"]);
    add("দিগন্তকে", [], "head", 2);
    add("দিগন্তকে", [], "head", 1);
    add("দিগন্তকেও");
    expect(results("দিগন্তকে").map((r) => [r.via, r.homograph])).toEqual([
        ["exact", 2],
        ["exact", 1],
        ["form", 0],
        ["prefix", 0],
    ]);
    expect(results("দিগন্তের")).toMatchObject([
        { lemma: "দিগন্ত", via: "form", form: "দিগন্তের", draft: true },
    ]);
});

test("joiners survive display and the spelling that was typed comes first", () => {
    add("ক্\u200Dষ", ["ক্\u200Cষের"]);
    add("ক্ষ");
    expect(first(results("ক্ষ")).lemma).toBe("ক্ষ");
    expect(first(results("ক্\u200Dষ")).lemma).toBe("ক্\u200Dষ");
    expect(first(results("ক্ষের")).form).toBe("ক্\u200Cষের");
});

test("Banglish finds words and stored forms, and names the form", () => {
    add("নদী", ["নদীর"]);
    add("আকাশ");
    for (const q of ["nodi", "NODI", "nodee"]) expect(first(results(q)).lemma).toBe("নদী");
    expect(first(results("nodir"))).toMatchObject({ lemma: "নদী", via: "form", form: "নদীর" });
    expect(first(results("aka"))).toMatchObject({ lemma: "আকাশ", via: "prefix" });
});

test("endings that no stored form covers still lead to the noun", () => {
    add("পাখি");
    add("শিক্ষক");
    for (const q of ["পাখিগুলো", "পাখিটি", "pakhigulo"])
        expect(results(q)).toMatchObject([{ lemma: "পাখি", via: "form", form: null }]);
    expect(lemmas("শিক্ষকদের")).toEqual(["শিক্ষক"]);
});

test("misspellings are found, and guesses appear only without a better answer", () => {
    add("পৃথিবী");
    add("ব্যাকরণ");
    expect(results("পৃথিবি")).toMatchObject([{ lemma: "পৃথিবী", via: "sound" }]);
    expect(results("ব্যাকরন")).toMatchObject([{ lemma: "ব্যাকরণ", via: "sound" }]);
    expect(results("পৃথিকী")).toMatchObject([{ lemma: "পৃথিবী", via: "guess" }]);
    // A form that is only roughly alike is a guess too, and does not hide a closer one.
    add("পৃথ্বী", ["পৃথ্বীকে"]);
    expect(lemmas("পৃথিকী")).toContain("পৃথিবী");
    add("পৃথিকী");
    expect(lemmas("পৃথিকী")).toEqual(["পৃথিকী"]);
});

test("nonsense, punctuation and empty input find nothing", () => {
    add("আকাশ");
    for (const q of ["", "  ", "????", "৪২", "zzzz", "কখগঘ", `${" ".repeat(99)}😀`, '"', "a-", "%"])
        expect(lemmas(q), q).toEqual([]);
});

test("the more used of two equal matches comes first", () => {
    add("নীর", [], "water");
    add("জল", ["জলের"], "water");
    expect(lemmas("water")).toEqual(["নীর", "জল"]);
    db.insert(search_uses).values({ word: "জল", uses: 500 }).run();
    expect(lemmas("water")).toEqual(["জল", "নীর"]);
});

test("an exact English meaning comes before one that only contains the word", () => {
    add("ঘড়ি", [], "water clock");
    add("যাওয়া", [], "to go");
    add("ফলবাগান", [], "garden, orchard (of fruit)");
    add("জল", [], "water");
    expect(lemmas("water")).toEqual(["জল", "ঘড়ি"]);
    expect(first(results("Go"))).toMatchObject({ lemma: "যাওয়া", via: "english" });
    expect(first(results("orchard"))).toMatchObject({ lemma: "ফলবাগান", via: "english" });
});

test("a Latin query can be English and Banglish at once, and lists each word once", () => {
    add("হাত", [], "hand");
    add("টুপি", [], "hat");
    expect(lemmas("hat").sort()).toEqual(["টুপি", "হাত"]);
    add("আকাশ", [], "akash");
    expect(lemmas("akash")).toEqual(["আকাশ"]);
});

test("a result carries its first Bangla meaning and never repeats the English", () => {
    const entry = makeEntry((e) => {
        const sense = first(e.senses);
        e.senses = ["water", "এক", "দুই"].map((text, i) => ({
            ...sense,
            id: `${e.id}:s${i + 1}`,
            definition_bn: text,
            glosses_en: i === 0 ? ["water"] : [],
            examples: [],
            relations: [],
            images: [],
        }));
    });
    writeEntry(db, entry);
    expect(first(results("water"))).toMatchObject({
        english: "water",
        meaning: "এক",
    });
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
    expect(first(results("আকাশের")).form).toBe("আকা\u200Dশের");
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

test("use counts come from definitions, and an inflected form counts for its headword", () => {
    const water = add("জল", ["জলের"]);
    const sense = first(water.senses);
    sense.definition_bn = "জলের আরেক নাম জল";
    writeEntry(db, water);
    db.delete(search_index_version).run();
    ensureSearchIndex(db);
    const uses = db.select().from(search_uses).all();
    expect(uses.find((r) => r.word === "জল")?.uses).toBe(2);
    expect(uses.some((r) => r.word === "জলের")).toBe(false);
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
        {
            note: null,
            checked: false,
            revision: reviewRevision(proposal.proposal, 0),
            confirmChanged: false,
        },
        deps,
    );
    expect(decision.ok).toBe(true);
    expect(first(results("akash")).lemma).toBe("আকাশ");
    expect(first(results("আকাশের")).lemma).toBe("আকাশ");
    expect(results("matha")).toEqual([]);
});
