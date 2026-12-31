import { describe, expect, test } from "bun:test";
import { attribute, editCitation, isWritingChanged } from "../../src/edit/attribution";
import { entryFromForm, formFromEntry } from "../../src/edit/form";
import type { Citation, LexicalEntry } from "../../src/schema/entry";
import { first, loadFixture } from "../helpers/factory";

const ADDED: Citation = { source: "shobdayon", note: "Added by alice" };
const EDITED: Citation = { source: "shobdayon", note: "Edited by alice" };

/** A word with items that carry their own citations, as an import leaves them. */
function base(): LexicalEntry {
    const { $schema: _, ...e } = structuredClone(loadFixture("matha.json"));
    const wiki: Citation = { source: "wiktionary-en", ref: "মাথা" };
    first(e.senses).sources = [wiki];
    first(e.senses).relations = [
        { type: "synonym", target: { lemma: "মস্তক" }, sources: [wiki] },
        { type: "antonym", target: { lemma: "পা" }, sources: [] },
    ];
    first(e.senses).examples = [
        {
            id: "bn:000001:s1:e1",
            text_bn: "মাথা ঘোরে।",
            translation_en: null,
            origin: "original",
            sources: [wiki],
        },
    ];
    e.forms = [
        {
            id: "bn:000001:f1",
            text: "মাথার",
            type: "inflection",
            features: ["genitive"],
            sources: [wiki],
        },
    ];
    e.pronunciations = [
        {
            id: "bn:000001:p1",
            ipa: "/ma.tʰa/",
            phonetic_bn: null,
            region: null,
            audio: null,
            sources: [wiki],
        },
    ];
    e.etymologies = [{ id: "bn:000001:y1", text_bn: "সংস্কৃত মস্তক", text_en: null, sources: [wiki] }];
    return e;
}

/** The simple layout's post for an entry: no citation rows, no relation rows, no features. */
function simplePost(entry: LexicalEntry): FormData {
    const form = new FormData();
    form.append("view", "simple");
    for (const [name, value] of formFromEntry(entry)) {
        if (/\[sources\]|^sources\[/u.test(name)) continue;
        if (/\[relations\]\[/u.test(name)) continue;
        if (/^forms\[\d+\]\[features\]$/u.test(name)) continue;
        form.append(name, value);
    }
    return form;
}

describe("entryFromForm: simple layout", () => {
    test("items keep their citations, features and relations when the form has no such fields", () => {
        const b = base();
        const out = entryFromForm(simplePost(b), b);
        expect(out.sources).toEqual(b.sources);
        expect(first(out.senses).sources).toEqual(first(b.senses).sources);
        expect(first(first(out.senses).examples).sources).toEqual(
            first(first(b.senses).examples).sources,
        );
        expect(first(out.forms).features).toEqual(["genitive"]);
        expect(first(out.forms).sources).toEqual(first(b.forms).sources);
        expect(first(out.pronunciations).sources).toEqual(first(b.pronunciations).sources);
        expect(first(out.etymologies).sources).toEqual(first(b.etymologies).sources);
        expect(first(out.senses).relations).toEqual(first(b.senses).relations);
    });

    test("relation word lists: add, remove, keep the citations of those that stay", () => {
        const b = base();
        const form = simplePost(b);
        form.set("senses[0][rel_synonym]", "মস্তক,শির");
        form.set("senses[0][rel_antonym]", "");
        form.set("senses[0][rel_related]", "বুদ্ধি, বুদ্ধি");
        const rels = first(entryFromForm(form, b).senses).relations;
        expect(rels).toEqual([
            {
                type: "synonym",
                target: { lemma: "মস্তক" },
                sources: [{ source: "wiktionary-en", ref: "মাথা" }],
            },
            { type: "synonym", target: { lemma: "শির" }, sources: [] },
            { type: "related", target: { lemma: "বুদ্ধি" }, sources: [] },
        ]);
    });

    test("a target that is an entry or meaning ID stays an ID", () => {
        const b = base();
        const form = simplePost(b);
        form.set("senses[0][rel_related]", "bn:000002, bn:000003:s1");
        const rels = first(entryFromForm(form, b).senses).relations.filter(
            (r) => r.type === "related",
        );
        expect(rels.map((r) => r.target)).toEqual([
            { entry: "bn:000002" },
            { entry: "bn:000003", sense: "bn:000003:s1" },
        ]);
    });

    test("the full layout still reads citation and relation rows, and removing every row removes them", () => {
        const b = base();
        const form = new FormData();
        form.append("view", "full");
        for (const [name, value] of formFromEntry(b)) {
            if (/^senses\[0\]\[sources\]/u.test(name)) continue;
            if (/\[rel_/u.test(name)) continue;
            form.append(name, value);
        }
        const out = entryFromForm(form, b);
        expect(first(out.senses).sources).toEqual([]);
        expect(first(out.senses).relations).toHaveLength(2);
    });
});

describe("attribute", () => {
    test("an edit that changes nothing credits nothing", () => {
        const b = base();
        const out = attribute(entryFromForm(simplePost(b), b), b, ADDED, EDITED);
        expect(out).toEqual(entryFromForm(simplePost(b), b));
    });

    test("a changed item gets the edit's citation added to its own; the others are untouched", () => {
        const b = base();
        const form = simplePost(b);
        form.set("senses[0][definition_bn]", "মাথার নতুন সংজ্ঞা।");
        form.set("forms[0][text]", "মাথায়");
        const out = attribute(entryFromForm(form, b), b, ADDED, EDITED);
        expect(first(out.senses).sources).toEqual([{ source: "wiktionary-en", ref: "মাথা" }, EDITED]);
        expect(first(out.forms).sources).toEqual([{ source: "wiktionary-en", ref: "মাথা" }, EDITED]);
        expect(first(out.pronunciations).sources).toEqual(first(b.pronunciations).sources);
        expect(first(first(out.senses).examples).sources).toEqual(
            first(first(b.senses).examples).sources,
        );
        expect(out.sources).toEqual(b.sources);
    });

    test("editing again does not repeat the citation", () => {
        const b = base();
        first(b.senses).sources = [EDITED];
        const form = simplePost(b);
        form.set("senses[0][definition_bn]", "আরও একটি বদল।");
        const out = attribute(entryFromForm(form, b), b, ADDED, EDITED);
        expect(first(out.senses).sources).toEqual([EDITED]);
    });

    test("new items are cited to the edit, except those that bring a citation of their own", () => {
        const b = base();
        const form = simplePost(b);
        form.append("senses[1][id]", "");
        form.append("senses[1][part_of_speech]", "noun");
        form.append("senses[1][definition_bn]", "নতুন অর্থ।");
        form.append("senses[1][examples][0][id]", "");
        form.append("senses[1][examples][0][text_bn]", "নতুন উদাহরণ।");
        form.append("senses[1][examples][0][origin]", "original");
        form.append("senses[1][rel_synonym]", "শির");
        form.append("etymologies[1][id]", "");
        form.append("etymologies[1][text_bn]", "নতুন উৎপত্তি");
        form.append("etymologies[1][sources][0][source]", "wiktionary-bn");
        form.append("forms[1][id]", "");
        form.append("forms[1][text]", "মাথাটা");
        form.append("forms[1][type]", "inflection");
        form.append("pronunciations[1][id]", "");
        form.append("pronunciations[1][ipa]", "/x/");
        const out = attribute(entryFromForm(form, b), b, ADDED, EDITED);
        const added = out.senses[1];
        expect(added?.sources).toEqual([ADDED]);
        expect(added?.examples[0]?.sources).toEqual([ADDED]);
        expect(added?.relations[0]?.sources).toEqual([ADDED]);
        expect(out.forms[1]?.sources).toEqual([ADDED]);
        expect(out.pronunciations[1]?.sources).toEqual([ADDED]);
        expect(out.etymologies[1]?.sources).toEqual([{ source: "wiktionary-bn" }]);
    });

    test("origins are never credited to the contributor's own writing", () => {
        const b = base();
        const form = simplePost(b);
        form.set("etymologies[0][text_bn]", "বদলানো উৎপত্তি");
        form.append("etymologies[1][id]", "");
        form.append("etymologies[1][text_bn]", "নতুন উৎপত্তি");
        const own = attribute(entryFromForm(form, b), b, ADDED, EDITED);
        expect(own.etymologies[0]?.sources).toEqual(first(b.etymologies).sources);
        expect(own.etymologies[1]?.sources).toEqual([]);

        const wiki: Citation = { source: "wiktionary-bn", note: "p. 3" };
        const published = attribute(entryFromForm(form, b), b, wiki, wiki);
        expect(published.etymologies[1]?.sources).toEqual([wiki]);
    });

    test("a new word is cited to the edit, and a changed headword adds to the word's citations", () => {
        const fresh = new FormData();
        fresh.append("view", "simple");
        fresh.append("lemma", "নতুন");
        fresh.append("senses[0][id]", "");
        fresh.append("senses[0][part_of_speech]", "noun");
        fresh.append("senses[0][definition_bn]", "একটি শব্দ।");
        const word = attribute(entryFromForm(fresh, null), null, ADDED, EDITED);
        expect(word.sources).toEqual([ADDED]);
        expect(first(word.senses).sources).toEqual([ADDED]);

        const b = base();
        const form = simplePost(b);
        form.set("lemma", "মাথা।");
        expect(attribute(entryFromForm(form, b), b, ADDED, EDITED).sources).toEqual([
            ...(b.sources ?? []),
            EDITED,
        ]);
    });
});

describe("isWritingChanged", () => {
    /** A word with a reviewers' note, and its form as someone who may not see the note posts it. */
    function withHiddenNote(): { b: LexicalEntry; form: FormData } {
        const b = { ...base(), editorial_note: "Check the origin." };
        const form = simplePost(b);
        form.delete("editorial_note");
        return { b, form };
    }

    test("saving a word as it was is not writing, also when it has a note the form hides", () => {
        const { b, form } = withHiddenNote();
        expect(isWritingChanged(entryFromForm(simplePost(b), b), b)).toBe(false);
        const out = entryFromForm(form, b);
        expect(out.editorial_note).toBe("Check the origin.");
        expect(isWritingChanged(out, b)).toBe(false);
    });

    test("changing only the homograph number is not writing", () => {
        const { b, form } = withHiddenNote();
        form.set("homograph", "7");
        const out = entryFromForm(form, b);
        expect(out.homograph).toBe(7);
        expect(isWritingChanged(out, b)).toBe(false);
    });

    test("a changed definition is writing, with or without a hidden note", () => {
        const { b, form } = withHiddenNote();
        form.set("senses[0][definition_bn]", "অন্য সংজ্ঞা।");
        expect(isWritingChanged(entryFromForm(form, b), b)).toBe(true);
        const plain = simplePost(base());
        plain.set("senses[0][definition_bn]", "অন্য সংজ্ঞা।");
        expect(isWritingChanged(entryFromForm(plain, base()), base())).toBe(true);
    });

    test("a reviewer who sees the note can change it or clear it", () => {
        const { b } = withHiddenNote();
        const form = simplePost(b);
        form.set("editorial_note", "Checked.");
        expect(entryFromForm(form, b).editorial_note).toBe("Checked.");
        expect(isWritingChanged(entryFromForm(form, b), b)).toBe(true);
        form.set("editorial_note", "");
        expect(entryFromForm(form, b).editorial_note).toBeUndefined();
    });

    test("a new word is always writing", () => {
        expect(isWritingChanged(base(), null)).toBe(true);
    });
});

describe("editCitation", () => {
    test("own writing is Shobdayon with a note of who", () => {
        expect(editCitation({ source: "shobdayon", text: "ignored" }, "alice", "added")).toEqual(
            ADDED,
        );
        expect(editCitation({ source: "", text: "" }, "alice", "edited")).toEqual(EDITED);
    });

    test("another source keeps the page or link the person typed", () => {
        expect(
            editCitation(
                { source: "wiktionary-bn", text: " https://bn.wiktionary.org/wiki/x " },
                "a",
                "added",
            ),
        ).toEqual({
            source: "wiktionary-bn",
            url: "https://bn.wiktionary.org/wiki/x",
        });
        expect(editCitation({ source: "wiktionary-bn", text: "পৃষ্ঠা ৪" }, "a", "added")).toEqual({
            source: "wiktionary-bn",
            note: "পৃষ্ঠা ৪",
        });
        expect(editCitation({ source: "wiktionary-bn", text: "" }, "a", "added")).toEqual({
            source: "wiktionary-bn",
        });
    });
});
