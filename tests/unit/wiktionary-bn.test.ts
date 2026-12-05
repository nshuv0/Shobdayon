import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parsePage, wiktionaryBn } from "../../src/import/sources/wiktionary-bn";
import { type Contribution, isSkipped, type Skipped } from "../../src/import/types";
import { stripMarkup } from "../../src/import/wikitext";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "import", "wiktionary-bn.xml");
const KATHAL = "কাঁঠাল"; // কাঁঠাল
const OICHIL = "অইচিল"; // অইচিল

describe("wiktionary-bn adapter", async () => {
    const contribs: Contribution[] = [];
    const skipped: Skipped[] = [];
    for await (const x of wiktionaryBn.read(FIXTURE)) {
        if (isSkipped(x)) skipped.push(x);
        else contribs.push(x);
    }
    const kathal = contribs.find((c) => c.lemma === KATHAL);
    const values = (c: Contribution | undefined, kind: string) =>
        (c?.items ?? [])
            .filter((i) => i.kind === kind)
            .map((i) => i.value as Record<string, unknown>);

    test("maps কাঁঠাল meanings to Bengali noun senses", () => {
        const senses = values(kathal, "sense");
        expect(senses.map((s) => s["definition_bn"])).toEqual([
            "একটি বৃহদাকার ফল", // একটি বৃহদাকার ফল
            "বাংলাদেশের জাতীয় ফল", // বাংলাদেশের জাতীয় ফল
            `${KATHAL} এর বৈজ্ঞানিক নাম-Artocarpus heterophyllus`,
        ]);
        expect(senses.every((s) => s["part_of_speech"] === "noun")).toBe(true);
    });

    test("keeps etymology, usage example, pronunciation, image and audio", () => {
        expect(values(kathal, "etymology")[0]?.["text_bn"]).toBe(
            "সংস্কৃত - [ কণ্টকী ]", // সংস্কৃত - [ কণ্টকী ]
        );
        const first = values(kathal, "sense")[0] as { examples: { origin: string }[] };
        expect(first.examples).toHaveLength(1);
        expect(first.examples[0]?.origin).toBe("adapted");
        // হসন্ত + ZWNJ is preserved.
        expect(values(kathal, "pronunciation")[0]?.["phonetic_bn"]).toBe(`${KATHAL}্\u200C`);
        expect(kathal?.extensions).toMatchObject({
            images: ["Artocarpus heterophyllus - Flickr - Alex Popovkin, Bahia, Brazil (6).jpg"],
            audio: [`Bn-${KATHAL}.ogg`],
        });
        expect(kathal?.notes?.[0]).toContain("printed dictionary");
    });

    test("maps a template verb page with a dialect label", () => {
        const oichil = contribs.find((c) => c.lemma === OICHIL);
        const [sense] = values(oichil, "sense");
        expect(sense?.["part_of_speech"]).toBe("verb");
        expect(sense?.["labels"]).toEqual(["dhakaiya-kutti"]);
        expect(String(sense?.["definition_bn"]).startsWith("হয়েছিল")).toBe(true);
    });

    test("skips lexeme pointers, non-Bengali pages and redirects; ignores other namespaces", () => {
        expect(skipped.map((s) => `${s.reason}:${s.detail ?? ""}`).sort()).toEqual([
            "lexeme-pointer:",
            "not-bengali:",
            "unsupported:redirect",
        ]);
    });

    test("stripMarkup keeps link labels and drops templates, refs and tags", () => {
        expect(stripMarkup("'''x''' [[a|b]] [[c]] {{t|{{u}}}} <ref>r</ref><br />y")).toBe(
            "x b c y",
        );
    });

    test("splits a blockquote into a quoted example and trims trailing punctuation", () => {
        const page = [
            "== {{ভাষা|bn}} ==",
            "=== ক্রিয়া ===",
            "# দিও;<blockquote>দিহ পিঠা ঠাম—{{w|বিদ্যাপতি}}</blockquote>",
        ].join("\n");
        const c = parsePage("দিহ", page);
        if ("skipped" in c) throw new Error("expected a contribution");
        const sense = c.items[0]?.value as {
            definition_bn: string;
            examples: { text_bn: string; origin: string; sources: { note?: string }[] }[];
        };
        expect(sense.definition_bn).toBe("দিও");
        expect(sense.examples).toEqual([
            expect.objectContaining({
                text_bn: "দিহ পিঠা ঠাম",
                origin: "quoted",
                sources: [expect.objectContaining({ note: "বিদ্যাপতি" })],
            }),
        ]);
    });

    test("strips list markers from every etymology line", () => {
        const page = [
            "== {{ভাষা|bn}} ==",
            "=== ব্যুৎপত্তি ===",
            "* ফারসি থেকে।",
            "* [ গেরানী ]",
            "=== বিশেষ্য ===",
            "# মহার্ঘতা",
        ].join("\n");
        const c = parsePage("গেরানি", page);
        if ("skipped" in c) throw new Error("expected a contribution");
        const ety = c.items.find((i) => i.kind === "etymology")?.value as { text_bn: string };
        expect(ety.text_bn).toBe("ফারসি থেকে। [ গেরানী ]");
    });
});
