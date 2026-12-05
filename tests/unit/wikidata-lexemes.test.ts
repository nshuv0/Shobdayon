import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { wikidataLexemes } from "../../src/import/sources/wikidata-lexemes";
import { type Contribution, isSkipped, type Skipped } from "../../src/import/types";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "import", "wikidata-lexemes.jsonl");

describe("wikidata-lexemes adapter", async () => {
    const contribs: Contribution[] = [];
    const skipped: Skipped[] = [];
    for await (const x of wikidataLexemes.read(FIXTURE)) {
        if (isSkipped(x)) skipped.push(x);
        else contribs.push(x);
    }
    const ongsho = contribs.find((c) => c.key === "L302274");

    test("maps অংশ senses to Bengali definitions in order, skipping gloss-less senses", () => {
        expect(ongsho?.lemma).toBe("অংশ");
        const senses = (ongsho?.items ?? []).filter((i) => i.kind === "sense");
        expect(senses.map((s) => s.key)).toEqual(["L302274-S1", "L302274-S3", "L302274-S12"]);
        expect(senses.map((s) => (s.value as { definition_bn: string }).definition_bn)).toEqual([
            "ভাগ", // ভাগ
            "বণ্টন", // বণ্টন
            "কাঁধ", // কাঁধ
        ]);
        expect(
            senses.every((s) => (s.value as { part_of_speech: string }).part_of_speech === "noun"),
        ).toBe(true);
    });

    test("maps forms with grammatical case", () => {
        const forms = (ongsho?.items ?? []).filter((i) => i.kind === "form").map((i) => i.value);
        expect(forms).toContainEqual(
            expect.objectContaining({ text: "অংশের", features: ["genitive"] }),
        );
    });

    test("keeps audio, variety, transliteration and the quoted dictionary in extensions", () => {
        expect(ongsho?.extensions).toMatchObject({
            lexical_category: "Q1084",
            senses: {
                "L302274-S1": {
                    items: ["Q13196193"],
                    gloss_quotes: [{ stated_in: ["Q106313840"], pages: ["2"] }],
                },
            },
            forms: { "L302274-F1": { iso15919: ["aṁśa"], audio: [{ region: "rarh" }] } },
        });
        expect(ongsho?.notes?.[0]).toContain("printed dictionary");
    });

    test("skips non-Bengali, malformed and unknown-category lexemes", () => {
        expect(skipped.map((s) => s.reason).sort()).toEqual([
            "malformed-record",
            "not-bengali",
            "unknown-pos",
        ]);
        expect(skipped.find((s) => s.reason === "unknown-pos")?.detail).toBe("Q999999");
    });
});
