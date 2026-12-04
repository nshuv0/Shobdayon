import { describe, expect, test } from "bun:test";
import type { LexicalEntry, Relation } from "../../src/schema/entry";
import { checkDataset, toIndexEntry } from "../../src/validation/dataset-rules";
import { first, makeEntry } from "../helpers/factory";

const idx = (entry: LexicalEntry, file = `entries/000/${entry.id.replace(":", "-")}.json`) =>
    toIndexEntry(file, entry);

/** matha clone re-keyed to bn:00000N with matching child IDs. */
function entryN(n: number, patch?: (e: LexicalEntry) => void): LexicalEntry {
    const e = makeEntry();
    const old = e.id;
    const id = `bn:${String(n).padStart(6, "0")}`;
    const text = JSON.stringify(e).replaceAll(old, id);
    const out = JSON.parse(text) as LexicalEntry;
    patch?.(out);
    return out;
}

function relation(target: Relation["target"]): Relation {
    return { type: "related", target, sources: [{ source: "shobdayon" }] };
}

describe("checkDataset", () => {
    test("clean entries give no findings", () => {
        expect(checkDataset([idx(entryN(1, (e) => (e.lemma = "x"))), idx(entryN(2))])).toEqual([]);
    });

    test("duplicate entry id across files", () => {
        const a = idx(makeEntry(), "entries/000/bn-000001.json");
        const b = idx(makeEntry(), "entries/000/copy.json");
        const dups = checkDataset([a, b]).filter(
            (f) => f.code === "duplicate-id" && f.path === "/id",
        );
        expect(dups).toHaveLength(1);
        expect(first(dups)).toMatchObject({ file: "entries/000/copy.json", severity: "error" });
    });

    test("duplicate child id", () => {
        const a = makeEntry();
        const b = entryN(2, (e) => {
            const s = first(e.senses);
            s.id = first(a.senses).id; // out of scope for bn:000002
        });
        const found = checkDataset([idx(a), idx(b)]).filter((f) => f.code === "duplicate-id");
        expect(found).toHaveLength(1);
        expect(first(found)).toMatchObject({
            path: "/senses/0/id",
            entry_id: "bn:000002",
            severity: "error",
        });
    });

    test("duplicate lemma warns", () => {
        const found = checkDataset([idx(entryN(1)), idx(entryN(2))]).filter(
            (f) => f.code === "duplicate-lemma",
        );
        expect(found).toHaveLength(2);
        expect(found.every((f) => f.path === "/lemma" && f.severity === "warning")).toBe(true);
    });

    test("homographs suppress", () => {
        const a = entryN(1, (e) => (e.homograph = 1));
        const b = entryN(2, (e) => (e.homograph = 2));
        expect(checkDataset([idx(a), idx(b)]).map((f) => f.code)).not.toContain("duplicate-lemma");
    });

    test("equal homographs do not suppress", () => {
        const a = entryN(1, (e) => (e.homograph = 1));
        const b = entryN(2, (e) => (e.homograph = 1));
        expect(checkDataset([idx(a), idx(b)]).map((f) => f.code)).toContain("duplicate-lemma");
    });

    test("ZWNJ-only difference is possible duplicate", () => {
        const a = entryN(1, (e) => (e.lemma = "র\u200C্য"));
        const b = entryN(2, (e) => (e.lemma = "র্য"));
        const found = checkDataset([idx(a), idx(b)]);
        const possible = found.filter((f) => f.code === "possible-duplicate");
        expect(possible).toHaveLength(2);
        expect(possible.every((f) => f.path === "/lemma" && f.severity === "warning")).toBe(true);
        expect(found.map((f) => f.code)).not.toContain("duplicate-lemma");
    });

    test("relation to missing entry", () => {
        const a = entryN(1, (e) =>
            first(e.senses).relations.push(relation({ entry: "bn:000099" })),
        );
        const found = checkDataset([idx(a)]).filter((f) => f.code === "relation-target");
        expect(found).toHaveLength(1);
        expect(first(found)).toMatchObject({
            path: "/senses/0/relations/0/target/entry",
            severity: "error",
        });
    });

    test("relation to sense of another entry", () => {
        const a = entryN(1, (e) =>
            first(e.senses).relations.push(relation({ entry: "bn:000002", sense: "bn:000001:s1" })),
        );
        const found = checkDataset([idx(a), idx(entryN(2))]).filter(
            (f) => f.code === "relation-target",
        );
        expect(found).toHaveLength(1);
        expect(first(found).path).toBe("/senses/0/relations/0/target/sense");
    });

    test("self relation", () => {
        const a = entryN(1, (e) =>
            first(e.senses).relations.push(relation({ entry: "bn:000001", sense: "bn:000001:s1" })),
        );
        const found = checkDataset([idx(a)]);
        const self = found.filter((f) => f.code === "relation-self");
        expect(self).toHaveLength(1);
        expect(first(self)).toMatchObject({
            path: "/senses/0/relations/0/target/sense",
            severity: "error",
        });
        expect(found.map((f) => f.code)).not.toContain("relation-target");
    });

    test("relation to other sense of same entry is fine", () => {
        const a = entryN(1, (e) =>
            first(e.senses).relations.push(relation({ entry: "bn:000001", sense: "bn:000001:s2" })),
        );
        const codes = checkDataset([idx(a)]).map((f) => f.code);
        expect(codes).not.toContain("relation-self");
        expect(codes).not.toContain("relation-target");
    });

    test("unresolved lemma relation warns", () => {
        const a = entryN(1, (e) => first(e.senses).relations.push(relation({ lemma: "x" })));
        const found = checkDataset([idx(a)]).filter((f) => f.code === "unresolved-relation");
        expect(found).toHaveLength(1);
        expect(first(found)).toMatchObject({
            path: "/senses/0/relations/0/target",
            severity: "warning",
        });
    });

    test("partial homographs do not suppress", () => {
        const a = entryN(1, (e) => (e.homograph = 1));
        const b = entryN(2);
        const found = checkDataset([idx(a), idx(b)]).filter((f) => f.code === "duplicate-lemma");
        expect(found).toHaveLength(2);
        expect(found.every((f) => f.path === "/lemma" && f.severity === "warning")).toBe(true);
    });

    test("identical lemmas are duplicate-lemma and not possible-duplicate", () => {
        const codes = checkDataset([idx(entryN(1)), idx(entryN(2))]).map((f) => f.code);
        expect(codes.filter((c) => c === "duplicate-lemma")).toHaveLength(2);
        expect(codes).not.toContain("possible-duplicate");
    });

    test("lemmas equal only after NFC are duplicate-lemma", () => {
        const a = entryN(1, (e) => (e.lemma = "\u09AF\u09BC"));
        const b = entryN(2, (e) => (e.lemma = "\u09DF"));
        const found = checkDataset([idx(a), idx(b)]);
        expect(found.filter((f) => f.code === "duplicate-lemma")).toHaveLength(2);
        expect(found.map((f) => f.code)).not.toContain("possible-duplicate");
    });

    test("duplicate form id", () => {
        const form = {
            id: "bn:000001:f1",
            text: "x",
            type: "inflection" as const,
            features: [],
            sources: [],
        };
        const a = entryN(1, (e) => e.forms.push({ ...form }));
        const b = entryN(2, (e) => e.forms.push({ ...form }));
        const found = checkDataset([idx(a), idx(b)]).filter((f) => f.code === "duplicate-id");
        expect(found).toHaveLength(1);
        expect(first(found)).toMatchObject({
            entry_id: "bn:000002",
            path: "/forms/0/id",
            severity: "error",
        });
    });

    test("duplicate example id", () => {
        const ex = {
            id: "bn:000001:s1:e1",
            text_bn: "x",
            translation_en: null,
            origin: "original" as const,
            sources: [],
        };
        const a = entryN(1, (e) => first(e.senses).examples.push({ ...ex }));
        const b = entryN(2, (e) => first(e.senses).examples.push({ ...ex }));
        const found = checkDataset([idx(a), idx(b)]).filter((f) => f.code === "duplicate-id");
        expect(found).toHaveLength(1);
        expect(first(found)).toMatchObject({
            entry_id: "bn:000002",
            path: "/senses/0/examples/0/id",
            severity: "error",
        });
    });

    test("self relation yields exactly one finding", () => {
        const a = entryN(1, (e) => {
            e.lemma = "x";
            first(e.senses).relations.push(relation({ entry: "bn:000001", sense: "bn:000001:s1" }));
        });
        expect(checkDataset([idx(a)])).toHaveLength(1);
    });
});
