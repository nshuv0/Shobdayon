import { describe, expect, test } from "bun:test";
import { compareEntries } from "../../src/edit/compare";
import { first, loadFixture, makeEntry } from "../helpers/factory";

describe("compareEntries", () => {
    test("an editorial note shows only to those who may read notes", () => {
        const a = makeEntry((e) => {
            e.editorial_note = "Old note.";
        });
        const b = makeEntry((e) => {
            e.editorial_note = "New note.";
        });
        expect(compareEntries(a, b)).toEqual([]);
        expect(compareEntries(a, b, { notes: true })).toEqual([
            {
                path: "/editorial_note",
                field: "editorial_note",
                before: "Old note.",
                after: "New note.",
            },
        ]);
    });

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
        expect(compareEntries(makeEntry(), b).filter((c) => c.field === "example")).toEqual([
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
        expect(compareEntries(withForm, makeEntry()).filter((c) => c.field === "form")).toEqual([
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

    test("a new word exposes nested media, audio and their sources for review", () => {
        const e = loadFixture("with-media.json");
        const changes = compareEntries(null, e);
        expect(
            changes.some(
                (c) => c.field === "file" && c.after === first(first(e.senses).images).file,
            ),
        ).toBe(true);
        expect(
            changes.some(
                (c) =>
                    c.field === "audio" &&
                    c.after?.includes(first(e.pronunciations).audio?.file ?? "missing"),
            ),
        ).toBe(true);
        expect(changes.some((c) => c.field === "sources" && c.path.includes("/images/"))).toBe(
            true,
        );
    });

    test("adding or removing a sense shows its full text, image and relation citation", () => {
        const withImage = loadFixture("with-media.json");
        const sense = first(withImage.senses);
        sense.definition_bn = "ক".repeat(160);
        sense.relations.push({
            type: "related",
            target: { lemma: "ফল" },
            sources: [{ source: "shobdayon", note: "relation credit" }],
        });
        const without = { ...withImage, senses: [] };
        const added = compareEntries(without, withImage);
        const removed = compareEntries(withImage, without);
        for (const [field, value] of [
            ["definition_bn", sense.definition_bn],
            ["file", first(sense.images).file],
            ["relations", "relation credit"],
        ] as const) {
            expect(added.some((c) => c.field === field && c.after?.includes(value))).toBe(true);
            expect(removed.some((c) => c.field === field && c.before?.includes(value))).toBe(true);
        }
    });

    test("extensions are ignored", () => {
        const b = makeEntry((e) => {
            e.extensions = { "wiktionary-en": { raw: "x" } };
        });
        expect(compareEntries(makeEntry(), b)).toEqual([]);
    });
});
