import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wiktionaryEn } from "../../src/import/sources/wiktionary-en";
import { type Contribution, isSkipped, type Skipped } from "../../src/import/types";
import { first } from "../helpers/factory";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "import", "wiktionary-en.jsonl");

async function readAll(): Promise<{ contribs: Contribution[]; skipped: Skipped[] }> {
    const contribs: Contribution[] = [];
    const skipped: Skipped[] = [];
    for await (const x of wiktionaryEn.read(FIXTURE)) {
        if (isSkipped(x)) skipped.push(x);
        else contribs.push(x);
    }
    return { contribs, skipped };
}

function itemsOf(c: Contribution | undefined, kind: string) {
    return (c?.items ?? []).filter((i) => i.kind === kind).map((i) => i.value);
}

describe("wiktionary-en adapter", async () => {
    const { contribs, skipped } = await readAll();
    const matha = contribs.find((c) => c.lemma === "মাথা");

    test("maps মাথা senses, labels and the quoted example", () => {
        expect(matha?.key).toBe("মাথা|noun|1");
        const senses = itemsOf(matha, "sense") as {
            glosses_en: string[];
            labels: string[];
            examples: {
                origin: string;
                translation_en: string | null;
                sources: { note?: string }[];
            }[];
            part_of_speech: string;
        }[];
        expect(senses.map((s) => s.glosses_en)).toEqual([["head"], ["tip"], ["end"]]);
        expect(first(senses).part_of_speech).toBe("noun");
        // "sciences" is not on the label list, so it is left out.
        expect(first(senses).labels).toEqual(["anatomy", "medicine"]);
        const ex = first(first(senses).examples);
        expect(ex.origin).toBe("quoted");
        expect(first(ex.sources).note).toContain("Amar Sonar Bangla");
        expect(ex.translation_en).toContain("feet's dust");
    });

    test("dedupes pronunciations by IPA and region", () => {
        const prons = itemsOf(matha, "pronunciation") as { ipa: string; region: string | null }[];
        expect(prons).toEqual([
            expect.objectContaining({ ipa: "/mat̪ʰa/", region: "rarh" }),
            expect.objectContaining({ ipa: "[ˈmat̪ʰaˑ]", region: "rarh" }),
            expect.objectContaining({ ipa: "/mat̪ʰa/", region: "dhaka" }),
            expect.objectContaining({ ipa: "[ˈmat̪ʰaˑ]", region: "dhaka" }),
        ]);
    });

    test("keeps the English etymology", () => {
        const [ety] = itemsOf(matha, "etymology") as { text_en: string }[];
        expect(ety?.text_en.startsWith("Inherited from Prakrit")).toBe(true);
    });

    test("takes forms from the head template, without spacing artefacts", () => {
        const forms = itemsOf(matha, "form") as { text: string; features: string[] }[];
        const texts = forms.map((f) => `${f.text}:${first(f.features)}`);
        expect(texts).toContain("মাথার:genitive"); // মাথার
        expect(texts).toContain("মাথায়:locative"); // মাথায়
        expect(forms.every((f) => !f.text.includes(" "))).toBe(true);
    });

    test("keeps categories and romanization in extensions", () => {
        expect(matha?.extensions).toMatchObject({ romanization: "matha" });
    });

    test("cleans whitespace, maps tags to labels, keeps only Bengali synonyms", () => {
        const c = contribs.find((x) => x.lemma === "পরীক্ষা");
        const senses = itemsOf(c, "sense") as {
            glosses_en: string[];
            labels: string[];
            relations: { target: unknown }[];
        }[];
        expect(senses).toHaveLength(1); // the blank second sense is dropped
        expect(first(senses).glosses_en).toEqual(["test word"]);
        expect(first(senses).labels).toEqual(["archaic"]);
        expect(first(senses).relations.map((r) => r.target)).toEqual([{ lemma: "যাচাই" }]);
    });

    test("skips malformed, unknown-POS, non-Bengali and empty records with reasons", () => {
        expect(skipped.map((s) => s.reason).sort()).toEqual([
            "empty-text",
            "malformed-record",
            "not-bengali",
            "unknown-pos",
        ]);
        expect(skipped.find((s) => s.reason === "unknown-pos")?.detail).toBe("det");
    });

    test("numbers records that repeat a key, so neither overwrites the other", async () => {
        const record = JSON.stringify({
            word: "জল",
            pos: "noun",
            lang_code: "bn",
            senses: [{ glosses: ["water"] }],
        });
        const path = join(mkdtempSync(join(tmpdir(), "shobdayon-")), "dup.jsonl");
        writeFileSync(path, `${record}\n${record}\n`);
        const keys: string[] = [];
        for await (const x of wiktionaryEn.read(path)) if (!isSkipped(x)) keys.push(x.key);
        expect(keys).toEqual(["জল|noun|1", "জল|noun|1#2"]);
    });
});
