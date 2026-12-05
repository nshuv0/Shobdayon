import { describe, expect, test } from "bun:test";
import { compareEntries } from "../../src/edit/compare";
import { first, makeEntry } from "../helpers/factory";

describe("compareEntries", () => {
    test("identical entries have no changes", () => {
        expect(compareEntries(makeEntry(), makeEntry())).toEqual([]);
    });

    test("a changed definition is one change addressed by sense ID", () => {
        const b = makeEntry((e) => {
            first(e.senses).definition_bn = "নতুন সংজ্ঞা।";
        });
        expect(compareEntries(makeEntry(), b)).toEqual([
            {
                path: "/senses/bn:000001:s1/definition_bn",
                field: "definition_bn",
                before: "দেহের যে অংশে মস্তিষ্ক, চোখ, কান, নাক ও মুখ থাকে।",
                after: "নতুন সংজ্ঞা।",
            },
        ]);
    });

    test("an added example has no before value", () => {
        const b = makeEntry((e) => {
            first(e.senses).examples.push({
                id: "bn:000001:s1:e1",
                text_bn: "মাথা ব্যথা করছে।",
                translation_en: null,
                origin: "original",
                sources: [{ source: "shobdayon" }],
            });
        });
        expect(compareEntries(makeEntry(), b)).toEqual([
            {
                path: "/senses/bn:000001:s1/examples/bn:000001:s1:e1",
                field: "example",
                before: null,
                after: "মাথা ব্যথা করছে।",
            },
        ]);
    });

    test("a removed form has no after value", () => {
        const withForm = makeEntry((e) => {
            e.forms.push({
                id: "bn:000001:f1",
                text: "মাথার",
                type: "inflection",
                features: ["genitive"],
                sources: [],
            });
        });
        expect(compareEntries(withForm, makeEntry())).toEqual([
            { path: "/forms/bn:000001:f1", field: "form", before: "মাথার", after: null },
        ]);
    });

    test("reordering senses alone is one order change", () => {
        const b = makeEntry((e) => {
            e.senses.reverse();
        });
        expect(compareEntries(makeEntry(), b)).toEqual([
            { path: "/senses", field: "order", before: "s1, s2", after: "s2, s1" },
        ]);
    });

    test("a new word lists its top-level fields and items as added", () => {
        const changes = compareEntries(null, makeEntry());
        expect(changes.find((c) => c.field === "lemma")).toEqual({
            path: "/lemma",
            field: "lemma",
            before: null,
            after: "মাথা",
        });
        expect(changes.filter((c) => c.field === "sense")).toHaveLength(2);
    });

    test("extensions are ignored", () => {
        const b = makeEntry((e) => {
            e.extensions = { "wiktionary-en": { raw: "x" } };
        });
        expect(compareEntries(makeEntry(), b)).toEqual([]);
    });
});
