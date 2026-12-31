import { describe, expect, test } from "bun:test";
import type { Form, Pronunciation } from "../../src/schema/entry";
import { labelNames } from "../../web/src/lib/labels";
import { type FormTable, formTables, readings, relatedWord } from "../../web/src/lib/word";

const form = (over: Partial<Form>): Form => ({
    id: "bn:000001:f1",
    text: "দেখি",
    type: "inflection",
    features: [],
    sources: [],
    ...over,
});
const pron = (over: Partial<Pronunciation>): Pronunciation => ({
    id: "bn:000001:p1",
    ipa: "/dʑɔl/",
    phonetic_bn: null,
    region: null,
    audio: null,
    sources: [],
    ...over,
});

/** A table as text: row name, then the forms in each column. */
const rows = (tables: FormTable[]) =>
    tables.flatMap((x) =>
        x.groups
            .flat()
            .map((r) => [
                r.label.map((key) => key.split(".").pop()).join(" "),
                ...r.cells.map((forms) => forms.map((f) => f.text).join(", ")),
            ]),
    );
const list = (...items: [text: string, features: string][]) =>
    items.map(([text, features], i) =>
        form({ id: `f${i}`, text, features: features === "" ? [] : features.split(" ") }),
    );

describe("formTables", () => {
    test("a verb: tenses down, persons across, one set of tables for each style", () => {
        const { any, styles } = formTables(
            list(
                ["দেখাব", "chalit first-person simple-future"],
                ["দেখাইব", "sadhu first-person simple-future"],
                ["দেখান", "polite simple-present"],
                ["দেখায়", "simple-present third-person"],
                ["দেখানো", "verbal-noun"],
                ["দেখাবার", "chalit genitive verbal-noun"],
                ["দেখাইয়া", "non-finite perfective sadhu"],
            ),
        );
        expect(any).toEqual([]);
        expect(styles.map((s) => s.style)).toEqual(["chalit", "sadhu"]);
        expect(styles[0]?.tables[0]?.columns.map((c) => c.title)).toEqual([
            "আমি",
            "তুমি",
            "তুই",
            "আপনি",
            "সে",
        ]);
        // A form without a style is in both; present and future are separate groups.
        expect(rows(styles[0]?.tables ?? [])).toEqual([
            ["simple-present", "", "", "", "দেখান", "দেখায়"],
            ["simple-future", "দেখাব", "", "", "", ""],
            ["otherForms", "দেখানো", "দেখাবার", "", "", ""],
        ]);
        expect(styles[0]?.tables[0]?.groups.length).toBe(2);
        expect(rows(styles[1]?.tables ?? [])).toEqual([
            ["simple-present", "", "", "", "দেখান", "দেখায়"],
            ["simple-future", "দেখাইব", "", "", "", ""],
            ["otherForms", "দেখানো", "", "দেখাইয়া", "", ""],
        ]);
    });

    test("a noun: number down, case across, however few forms there are", () => {
        expect(rows(formTables(list(["জল", "nominative"], ["জলকে", "accusative"])).any)).toEqual([
            ["baseForm", "জল", "জলকে", "", ""],
        ]);
        const both = list(
            ["বইগুলা", "nominative plural"],
            ["বইটা", "definite nominative singular"],
            ["বই", "nominative"],
        );
        expect(rows(formTables(both).any)).toEqual([
            ["baseForm", "বই", "", "", ""],
            ["singular definite", "বইটা", "", "", ""],
            ["plural", "বইগুলা", "", "", ""],
        ]);
    });

    test("joins labels that one source gives one at a time, but not across sources", () => {
        const split = list(["বইগুলার", "definite"], ["বইগুলার", "genitive"], ["বইগুলার", "plural"]);
        expect(rows(formTables(split).any)).toEqual([["plural definite", "", "", "বইগুলার", ""]]);
        const [a, b, c] = split.map((f, i) => ({ ...f, sources: [{ source: i < 2 ? "x" : "y" }] }));
        const apart = formTables([a, b, c].filter((f) => f !== undefined)).any;
        expect(rows(apart)).toEqual([
            ["baseForm definite", "", "", "বইগুলার", ""],
            ["otherForms", "বইগুলার"],
        ]);
    });

    test("a dative keeps its label unless it is spelled like the objective", () => {
        const same = list(["পাখিকে", "accusative"], ["পাখিকে", "dative"]);
        expect(rows(formTables(same).any)).toEqual([["baseForm", "", "পাখিকে", "", ""]]);
        const other = list(["সদস্যকে", "accusative"], ["সদস্যদেরকে", "dative"]);
        expect(rows(formTables(other).any)).toEqual([
            ["baseForm", "", "সদস্যকে", "", ""],
            ["baseForm dative", "", "সদস্যদেরকে", "", ""],
        ]);
    });

    test("shows every form that fits no table, under its own labels or its type", () => {
        const { any } = formTables([
            ...list(["ক্ষুদ্রতর", "comparative"], ["মহতী", "feminine"], ["না", "negative"]),
            form({ id: "x", text: "দেখিনা", type: "construction" }),
            ...["ক", "খ", "গ", "ঘ", "ঙ", "চ"].map((text) => form({ id: text, text })),
        ]);
        expect(rows(any)).toEqual([
            ["degree", "", "ক্ষুদ্রতর", ""],
            ["gender", "", "মহতী", ""],
            ["otherForms", "না", "ক", "খ", "গ", "ঘ"],
            ["otherForms", "ঙ", "চ"],
            ["construction", "দেখিনা"],
        ]);
        expect(any.every((x) => x.columns.length <= 5)).toBe(true);
    });

    test("shows a repeated form once, but keeps one said elsewhere or with its own recording", () => {
        const same = list(["দেখি", "nominative"], ["দেখি", "nominative"]);
        const count = (forms: Form[], linked?: Set<string>) =>
            formTables(forms, linked).any.flatMap((x) =>
                x.groups.flat().flatMap((r) => r.cells.flat()),
            ).length;
        expect(count(same)).toBe(1);
        expect(count(same, new Set(["f1"]))).toBe(2);
        expect(count(same.map((f, i) => (i ? { ...f, usage: { area: "সিলেট" } } : f)))).toBe(2);
    });
});

test("readings: one line per pronunciation, with every speaker", () => {
    const audio = (file: string, contributor: string) => ({ file, contributor, sources: [] });
    const out = readings([
        pron({ audio: audio("a.opus", "alice") }),
        pron({ audio: audio("b.opus", "bob") }),
        pron({ region: "dhaka" }),
    ]);
    expect(out.map((r) => r.recordings.map((a) => a.contributor))).toEqual([["alice", "bob"], []]);
});

test("relatedWord: links to the meaning, and leaves an unresolved word as text", () => {
    const lemmas = new Map([["bn:000002", "পানি"]]);
    expect(relatedWord({ entry: "bn:000002", sense: "bn:000002:s1" }, lemmas)).toEqual({
        text: "পানি",
        href: "/word/bn-000002/#s1",
    });
    expect(relatedWord({ lemma: "নীর" }, lemmas)).toEqual({ text: "নীর", href: null });
});

test("labels: the details go in one pair of brackets", () => {
    expect(labelNames(["singular"])).toBe("Singular");
    expect(labelNames(["second person (polite)"])).toBe("Second person (polite)");
    expect(labelNames(["singular", "definite"])).toBe("Singular (definite)");
    expect(labelNames(["common gender", "literary", "second person (intimate)"])).toBe(
        "Common gender (literary, second person intimate)",
    );
    expect(labelNames([])).toBe("");
});
