import { describe, expect, test } from "bun:test";
import { applyImport } from "../../src/import/apply";
import { emptyIdMap, type IdMap } from "../../src/import/id-map";
import type { Contribution, SenseDraft } from "../../src/import/types";
import type { LexicalEntry } from "../../src/schema/entry";
import { first, makeEntry } from "../helpers/factory";

const MATHA = "মাথা"; // মাথা
const CITE = [{ source: "wiktionary-en", ref: MATHA }];

function sense(gloss: string, relations: SenseDraft["relations"] = []): SenseDraft {
    return {
        part_of_speech: "noun",
        definition_bn: null,
        definition_en: null,
        glosses_en: [gloss],
        labels: [],
        examples: [],
        relations,
        images: [],
        sources: CITE,
    };
}

function contrib(key: string, lemma: string, glosses: string[]): Contribution {
    return {
        key,
        lemma,
        items: glosses.map((g, i) => ({ kind: "sense", key: `s${i}`, value: sense(g) })),
    };
}

function run(
    entries: Map<string, LexicalEntry>,
    contributions: Contribution[],
    idMap: IdMap = emptyIdMap("wiktionary-en"),
) {
    return applyImport(entries, "wiktionary-en", contributions, idMap);
}

/** Applies the result's changes so the next run sees them, like files written to disk. */
function commit(entries: Map<string, LexicalEntry>, changed: Map<string, LexicalEntry>) {
    const next = new Map(entries);
    for (const [id, e] of changed) next.set(id, e);
    return next;
}

describe("applyImport", () => {
    test("creates one entry per lemma with senses in key order", () => {
        const r = run(new Map(), [
            contrib(`${MATHA}|verb|1`, MATHA, ["to head"]),
            contrib(`${MATHA}|noun|1`, MATHA, ["head", "tip"]),
        ]);
        expect(r.counts.newEntries).toBe(1);
        const entry = first([...r.changed.values()]);
        expect(entry.id).toBe("bn:000001");
        // "noun" sorts before "verb", so its senses come first.
        expect(entry.senses.map((s) => [s.id, s.glosses_en[0]])).toEqual([
            ["bn:000001:s1", "head"],
            ["bn:000001:s2", "tip"],
            ["bn:000001:s3", "to head"],
        ]);
        expect(entry.review.status).toBe("draft");
        expect(entry.sources).toEqual([{ source: "wiktionary-en" }]);
    });

    test("re-running with the same input changes nothing", () => {
        const input = [contrib("a|noun|1", MATHA, ["head"])];
        const first1 = run(new Map(), input);
        const second = run(commit(new Map(), first1.changed), input, first1.idMap);
        expect(second.changed.size).toBe(0);
        expect(second.counts).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
    });

    test("updates an untouched draft item when the source changes", () => {
        const r1 = run(new Map(), [contrib("a|noun|1", MATHA, ["head"])]);
        const r2 = run(
            commit(new Map(), r1.changed),
            [contrib("a|noun|1", MATHA, ["skull"])],
            r1.idMap,
        );
        expect(r2.counts.updated).toBe(1);
        const s = first(first([...r2.changed.values()]).senses);
        expect(s.id).toBe("bn:000001:s1");
        expect(s.glosses_en).toEqual(["skull"]);
    });

    test("keeps a sense a human edited", () => {
        const r1 = run(new Map(), [contrib("a|noun|1", MATHA, ["head"])]);
        const entries = commit(new Map(), r1.changed);
        const edited = structuredClone(first([...entries.values()]));
        first(edited.senses).glosses_en = ["head (edited)"];
        entries.set(edited.id, edited);
        const r2 = run(entries, [contrib("a|noun|1", MATHA, ["skull"])], r1.idMap);
        expect(r2.counts.editedByHuman).toBe(1);
        expect(r2.changed.size).toBe(0);
    });

    test("does not re-add a sense a human deleted, nor reuse its number", () => {
        const r1 = run(new Map(), [contrib("a|noun|1", MATHA, ["head", "tip"])]);
        const entries = commit(new Map(), r1.changed);
        const edited = structuredClone(first([...entries.values()]));
        edited.senses = edited.senses.filter((s) => s.id !== "bn:000001:s2");
        entries.set(edited.id, edited);
        const r2 = run(entries, [contrib("a|noun|1", MATHA, ["head", "tip", "end"])], r1.idMap);
        expect(r2.counts.editedByHuman).toBe(1);
        const ids = first([...r2.changed.values()]).senses.map((s) => s.id);
        expect(ids).toEqual(["bn:000001:s1", "bn:000001:s3"]);
    });

    test("never touches an entry that is no longer a draft", () => {
        const approved = makeEntry((e) => {
            e.lemma = MATHA;
            e.review = {
                status: "approved",
                reviewed_by: "x",
                reviewed_at: "2026-12-05T00:00:00Z",
            };
        });
        const r = run(new Map([[approved.id, approved]]), [contrib("a|noun|1", MATHA, ["head"])]);
        expect(r.counts.blockedByReview).toBe(1);
        expect(r.changed.size).toBe(0);
    });

    test("merges into an existing entry from another source", () => {
        const existing = makeEntry((e) => {
            e.lemma = MATHA;
        });
        const r = run(new Map([[existing.id, existing]]), [contrib("a|noun|1", MATHA, ["head"])]);
        const entry = first([...r.changed.values()]);
        expect(entry.senses.map((s) => s.id)).toEqual([
            "bn:000001:s1",
            "bn:000001:s2",
            "bn:000001:s3",
        ]);
        expect(entry.sources.map((s) => s.source)).toEqual(["shobdayon", "wiktionary-en"]);
    });

    test("resolves a lemma relation when unique and leaves it otherwise", () => {
        const syn = (lemma: string) => [
            { type: "synonym" as const, target: { lemma }, sources: CITE },
        ];
        const r = run(new Map(), [
            {
                key: "a",
                lemma: MATHA,
                items: [{ kind: "sense", key: "s0", value: sense("head", syn("x")) }],
            },
            { key: "b", lemma: "x", items: [{ kind: "sense", key: "s0", value: sense("x") }] },
            {
                key: "c",
                lemma: "y",
                items: [{ kind: "sense", key: "s0", value: sense("y", syn("zzz")) }],
            },
        ]);
        const byLemma = new Map([...r.changed.values()].map((e) => [e.lemma, e]));
        expect(first(first(byLemma.get(MATHA)?.senses ?? []).relations).target).toEqual({
            entry: "bn:000002",
        });
        expect(first(first(byLemma.get("y")?.senses ?? []).relations).target).toEqual({
            lemma: "zzz",
        });
    });

    test("stores extensions under source and record key, and NFC-normalises item text", () => {
        const decomposed = "\u09AE\u09C7\u09BE"; // মো written decomposed
        const r = run(new Map(), [
            {
                key: "a",
                lemma: MATHA,
                items: [{ kind: "sense", key: "s0", value: sense(decomposed) }],
                extensions: { raw: 1 },
            },
        ]);
        const entry = first([...r.changed.values()]);
        expect(entry.extensions).toEqual({ "wiktionary-en": { a: { raw: 1 } } });
        expect(first(first(entry.senses).glosses_en)).toBe("মো");
    });
});
