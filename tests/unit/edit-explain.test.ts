import { describe, expect, test } from "bun:test";
import { compareEntries } from "../../src/edit/compare";
import { explainChanges } from "../../src/edit/explain";
import type { LexicalEntry } from "../../src/schema/entry";
import { first, loadFixture } from "../helpers/factory";

function base(): LexicalEntry {
    const { $schema: _, ...e } = structuredClone(loadFixture("matha.json"));
    first(e.senses).sources = [
        {
            source: "wiktionary-en",
            ref: "মাথা",
            url: "https://en.wiktionary.org/wiki/%E0%A6%AE#Bengali",
        },
    ];
    e.forms = [{ id: "bn:000001:f1", text: "মাথার", type: "inflection", features: [], sources: [] }];
    return e;
}

function explain(a: LexicalEntry | null, b: LexicalEntry | null) {
    return explainChanges(compareEntries(a, b), a, b);
}

describe("explainChanges", () => {
    test("a changed definition is one row of its meaning, named by position and words", () => {
        const a = base();
        const b = structuredClone(a);
        first(b.senses).definition_bn = "নতুন সংজ্ঞা।";
        const { groups, credits } = explain(a, b);
        expect(credits).toEqual([]);
        expect(groups).toEqual([
            {
                kind: "sense",
                n: 1,
                summary: "নতুন সংজ্ঞা।",
                status: "changed",
                rows: [
                    {
                        field: "definition_bn",
                        before: "দেহের যে অংশে মস্তিষ্ক, চোখ, কান, নাক ও মুখ থাকে।",
                        after: "নতুন সংজ্ঞা।",
                    },
                ],
            },
        ]);
    });

    test("automatic credit is folded into the credits, not shown as a row", () => {
        const a = base();
        const b = structuredClone(a);
        first(b.senses).definition_bn = "নতুন সংজ্ঞা।";
        first(b.senses).sources.push({ source: "shobdayon", note: "Edited by alice" });
        first(b.forms).type = "alternative";
        first(b.forms).sources.push({ source: "shobdayon", note: "Edited by alice" });
        const { groups, credits } = explain(a, b);
        expect(credits).toEqual(["alice"]);
        expect(groups.flatMap((g) => g.rows.map((r) => r.field))).toEqual([
            "definition_bn",
            "type",
        ]);
    });

    test("a real source change stays a row, with only the host of a web address", () => {
        const a = base();
        const b = structuredClone(a);
        first(b.senses).sources = [
            { source: "wiktionary-bn", url: "https://bn.wiktionary.org/wiki/%E0%A6%AE" },
        ];
        const rows = explain(a, b).groups[0]?.rows ?? [];
        expect(rows).toEqual([
            {
                field: "sources",
                before: "wiktionary-en মাথা en.wiktionary.org",
                after: "wiktionary-bn bn.wiktionary.org",
            },
        ]);
    });

    test("review comparisons keep the complete citation URL", () => {
        const after = base();
        const { groups } = explainChanges(compareEntries(null, after), null, after, true);
        expect(
            groups
                .flatMap((g) => g.rows)
                .some((row) =>
                    row.after?.includes("https://en.wiktionary.org/wiki/%E0%A6%AE#Bengali"),
                ),
        ).toBe(true);
    });

    test("added and removed items are groups with their words; a new word has one group per part", () => {
        const a = base();
        const b = structuredClone(a);
        b.forms = [
            { id: "bn:000001:f2", text: "মাথায়", type: "inflection", features: [], sources: [] },
        ];
        const { groups } = explain(a, b);
        expect(groups.map((g) => [g.kind, g.status, g.n, g.summary])).toEqual([
            ["form", "added", 1, "মাথায়"],
            ["form", "removed", 1, "মাথার"],
        ]);
        const fresh = explain(null, a);
        expect(
            fresh.groups.some((g) => g.kind === "word" && g.rows.some((r) => r.field === "lemma")),
        ).toBe(true);
    });

    test("headword changes belong to the word group, order changes to the word", () => {
        const a = base();
        const b = structuredClone(a);
        b.lemma = "মাথা।";
        b.senses.reverse();
        const { groups } = explain(a, b);
        expect(groups).toHaveLength(1);
        expect(groups[0]?.kind).toBe("word");
        expect(groups[0]?.rows.map((r) => r.field)).toEqual(["lemma", "order"]);
    });

    test("a long summary is cut to one line", () => {
        const a = base();
        const b = structuredClone(a);
        first(b.senses).definition_bn = "ক".repeat(200);
        expect(explain(a, b).groups[0]?.summary?.length).toBeLessThanOrEqual(80);
    });
});
