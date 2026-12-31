import { describe, expect, test } from "bun:test";
import { entryFromForm, fieldOfPath, formFromEntry, validEditorForm } from "../../src/edit/form";
import type { LexicalEntry } from "../../src/schema/entry";
import { first, loadFixture, makeEntry } from "../helpers/factory";

function toFormData(fields: Map<string, string>): FormData {
    const form = new FormData();
    for (const [k, v] of fields) form.append(k, v);
    return form;
}

/** A word using most editable fields. */
function richEntry(): LexicalEntry {
    const { $schema: _, ...entry } = makeEntry((e) => {
        e.homograph = 2;
        const s = first(e.senses);
        s.definition_en = "head";
        s.sources = [{ source: "test-book", ref: "p. 4", url: "https://example.org/b", note: "n" }];
        s.examples = [
            {
                id: "bn:000001:s1:e1",
                text_bn: "মাথা ব্যথা।",
                translation_en: "A headache.",
                origin: "quoted",
                sources: [{ source: "test-book", ref: "p. 5" }],
            },
        ];
        s.relations = [
            { type: "synonym", target: { entry: "bn:000002", sense: "bn:000002:s1" }, sources: [] },
            { type: "antonym", target: { entry: "bn:000003" }, sources: [] },
            { type: "related", target: { lemma: "শির" }, sources: [{ source: "shobdayon" }] },
        ];
        e.forms = [
            {
                id: "bn:000001:f1",
                text: "মাথার",
                type: "inflection",
                features: ["genitive", "singular"],
                sources: [],
            },
        ];
        e.pronunciations = [
            {
                id: "bn:000001:p1",
                ipa: "ma.tʰa",
                phonetic_bn: "মাথা",
                region: null,
                audio: null,
                sources: [],
            },
        ];
        e.etymologies = [
            {
                id: "bn:000001:y1",
                text_bn: null,
                text_en: "From Sanskrit.",
                sources: [{ source: "test-book" }],
            },
        ];
    });
    return entry;
}

describe("entryFromForm", () => {
    test("only bounded, well-formed paths reach the editor", () => {
        const form = toFormData(formFromEntry(richEntry()));
        expect(validEditorForm(form)).toBe(true);
        for (const name of [
            "forms[10000][text]",
            "senses[2][other]",
            "forms[0][text][more]",
            "senses[0][forms][1][id]",
            "forms[01][type]",
            "lemma[]",
            "senses[0][id]extra",
        ]) {
            const bad = new FormData();
            bad.set(name, "x");
            expect(validEditorForm(bad)).toBe(false);
        }
        form.append("lemma", "x");
        expect(validEditorForm(form)).toBe(false);
    });

    test("round trip keeps the entry", () => {
        const entry = richEntry();
        expect(entryFromForm(toFormData(formFromEntry(entry)), entry)).toEqual(entry);
    });

    test("round trip keeps every fixture", () => {
        for (const name of ["bhalo.json", "matha.json", "with-media.json"]) {
            const { $schema: _, ...entry } = loadFixture(name);
            expect(entryFromForm(toFormData(formFromEntry(entry)), entry)).toEqual(entry);
        }
    });

    test("removing the middle sense keeps the other IDs", () => {
        const base = richEntry();
        base.senses.push({ ...structuredClone(first(base.senses)), id: "bn:000001:s3" });
        const fields = formFromEntry(base);
        // Drop sense 1 and renumber sense 2 to 1, as the editor script does.
        const form = new FormData();
        for (const [k, v] of fields) {
            if (k.startsWith("senses[1]")) continue;
            form.append(k.replace(/^senses\[2\]/u, "senses[1]"), v);
        }
        const out = entryFromForm(form, base);
        expect(out.senses.map((s) => s.id)).toEqual(["bn:000001:s1", "bn:000001:s3"]);
    });

    test("a new example has an empty id; a blank new one is dropped", () => {
        const base = richEntry();
        const fields = formFromEntry(base);
        fields.set("senses[1][examples][0][id]", "");
        fields.set("senses[1][examples][0][text_bn]", " নতুন উদাহরণ। ");
        fields.set("senses[1][examples][0][origin]", "original");
        fields.set("senses[1][examples][1][id]", "");
        fields.set("senses[1][examples][1][text_bn]", "");
        fields.set("senses[1][examples][1][origin]", "original");
        const out = entryFromForm(toFormData(fields), base);
        expect(out.senses[1]?.examples).toEqual([
            {
                id: "",
                text_bn: "নতুন উদাহরণ।",
                translation_en: null,
                origin: "original",
                sources: [],
            },
        ]);
    });

    test("ZWNJ is kept and text is NFC", () => {
        const base = richEntry();
        const fields = formFromEntry(base);
        const lemma = "র\u200Cযা";
        fields.set("lemma", `${lemma}\n`);
        fields.set("senses[0][definition_bn]", "\u09AF\u09BC");
        const out = entryFromForm(toFormData(fields), base);
        expect(out.lemma).toBe(lemma);
        expect(first(out.senses).definition_bn).toBe("\u09AF\u09BC".normalize("NFC"));
    });

    test("audio, images, review and extensions come from the base", () => {
        const { $schema: _, ...base } = loadFixture("with-media.json");
        base.extensions = { "wiktionary-en": { raw: "x" } };
        const fields = formFromEntry(base);
        // A form that carries no media fields (an old or hand-made post) keeps the base's media.
        for (const key of [...fields.keys()]) {
            if (key.includes("[images]") || key.includes("[audio_file]")) fields.delete(key);
        }
        const out = entryFromForm(toFormData(fields), base);
        expect(out.pronunciations[0]?.audio).toEqual(base.pronunciations[0]?.audio ?? null);
        expect(out.senses[0]?.images).toEqual(base.senses[0]?.images ?? []);
        expect(out.extensions).toEqual(base.extensions);
        expect(out.review).toEqual(base.review);
    });

    test("a homograph number may be typed in Bangla digits; anything else is not dropped", () => {
        const form = new FormData();
        form.append("lemma", "কর");
        form.append("homograph", "\u09E7\u09E8");
        expect(entryFromForm(form, null).homograph).toBe(12);
        form.set("homograph", "two");
        expect(entryFromForm(form, null).homograph).toBeNaN();
        form.set("homograph", "");
        expect(entryFromForm(form, null).homograph).toBeUndefined();
    });

    test("a new word has the placeholder ID and draft review", () => {
        const form = new FormData();
        form.append("lemma", "নতুন");
        form.append("senses[0][id]", "");
        form.append("senses[0][part_of_speech]", "noun");
        form.append("senses[0][glosses_en]", "new\n\n");
        form.append("sources[0][source]", "shobdayon");
        form.append("sources[1][source]", "");
        const out = entryFromForm(form, null);
        expect(out).toEqual({
            id: "bn:000000",
            lemma: "নতুন",
            language: "bn",
            senses: [
                {
                    id: "",
                    part_of_speech: "noun",
                    definition_bn: null,
                    definition_en: null,
                    glosses_en: ["new"],
                    labels: [],
                    examples: [],
                    relations: [],
                    images: [],
                    sources: [],
                },
            ],
            forms: [],
            pronunciations: [],
            etymologies: [],
            sources: [{ source: "shobdayon" }],
            review: { status: "draft" },
        });
    });
});

describe("fieldOfPath", () => {
    test("maps a finding's path to the form field", () => {
        expect(fieldOfPath("/senses/0/examples/1/text_bn")).toBe("senses[0][examples][1][text_bn]");
        expect(fieldOfPath("/lemma")).toBe("lemma");
        expect(fieldOfPath("")).toBe("");
    });
});
