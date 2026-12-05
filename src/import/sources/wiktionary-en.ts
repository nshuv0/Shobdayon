import type { Citation, Example, Relation } from "../../schema/entry";
import { USAGE_LABELS } from "../../schema/vocab";
import { hasBengaliChar } from "../../text/unicode";
import {
    BN_NOUN_ARGS,
    featureSlug,
    regionSlug,
    WIKTEXTRACT_LABEL_TAGS,
    WIKTEXTRACT_POS,
} from "../maps";
import type { Adapter, Contribution, ItemDraft, SenseDraft, Skipped } from "../types";
import { asArray, clean, cleanOrNull, fileLines, isRecord, uniqueBy } from "../util";

const SOURCE = "wiktionary-en";

/** English Wiktionary (wiktextract JSONL, Bengali records only). */
export const wiktionaryEn: Adapter = {
    source: SOURCE,
    async *read(path) {
        let line = 0;
        const seen = new Map<string, number>();
        for await (const text of fileLines(path)) {
            line++;
            if (text.trim() === "") continue;
            let record: unknown;
            try {
                record = JSON.parse(text);
            } catch {
                yield { skipped: true, key: `line ${line}`, reason: "malformed-record" };
                continue;
            }
            const c = toContribution(record, `line ${line}`);
            // A word can have several records with the same key (e.g. two pages' worth of the
            // same POS); number repeats in file order so each keeps its own items.
            if (!("skipped" in c)) {
                const n = (seen.get(c.key) ?? 0) + 1;
                seen.set(c.key, n);
                if (n > 1) c.key = `${c.key}#${n}`;
            }
            yield c;
        }
    },
};

/** Maps one wiktextract record to a contribution, or says why it was skipped. */
export function toContribution(record: unknown, fallbackKey = "?"): Contribution | Skipped {
    if (
        !isRecord(record) ||
        typeof record["word"] !== "string" ||
        typeof record["pos"] !== "string"
    ) {
        return { skipped: true, key: fallbackKey, reason: "malformed-record" };
    }
    const word = clean(record["word"]);
    const pos = record["pos"];
    const key = `${word}|${pos}|${typeof record["etymology_number"] === "number" ? record["etymology_number"] : 1}`;
    if (!hasBengaliChar(word)) return { skipped: true, key, reason: "not-bengali" };
    const partOfSpeech = WIKTEXTRACT_POS[pos];
    if (partOfSpeech === undefined)
        return { skipped: true, key, reason: "unknown-pos", detail: pos };

    const cite: Citation = {
        source: SOURCE,
        ref: word,
        url: `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}#Bengali`,
    };
    const items: ItemDraft[] = [];

    // #region Senses
    const wordRelations = relationsOf(record, cite);
    asArray(record["senses"]).forEach((sense, i) => {
        if (!isRecord(sense)) return;
        const glosses = asArray(sense["glosses"])
            .map(clean)
            .filter((g) => g !== "");
        if (glosses.length === 0) return;
        const value: SenseDraft = {
            part_of_speech: partOfSpeech,
            definition_bn: null,
            definition_en: null,
            glosses_en: uniqueBy(glosses, (g) => g),
            labels: labelsOf(sense),
            examples: examplesOf(sense, cite),
            relations: [...relationsOf(sense, cite), ...(i === 0 ? wordRelations : [])],
            images: [],
            sources: [cite],
        };
        items.push({ kind: "sense", key: `s${i}`, value });
    });
    // #endregion

    const sounds = asArray(record["sounds"]).filter(isRecord);
    const prons = uniqueBy(
        sounds
            .map((s) => ({ ipa: cleanOrNull(s["ipa"]), region: regionSlug(s["note"]) }))
            .filter((p): p is { ipa: string; region: string | null } => p.ipa !== null),
        (p) => `${p.ipa}|${p.region}`,
    );
    prons.forEach((p, i) => {
        items.push({
            kind: "pronunciation",
            key: `p${i}`,
            value: {
                ipa: p.ipa,
                phonetic_bn: null,
                region: p.region,
                audio: null,
                sources: [cite],
            },
        });
    });

    const etymology = cleanOrNull(record["etymology_text"]);
    if (etymology !== null) {
        items.push({
            kind: "etymology",
            key: "y",
            value: { text_bn: null, text_en: etymology, sources: [cite] },
        });
    }

    for (const form of formsOf(record, word)) {
        items.push({
            kind: "form",
            key: `f:${form.text}|${form.feature}`,
            value: {
                text: form.text,
                type: "inflection",
                features: [form.feature],
                sources: [cite],
            },
        });
    }

    if (items.length === 0) return { skipped: true, key, reason: "empty-text" };
    const extensions = extensionsOf(record, sounds);
    return extensions === undefined
        ? { key, lemma: word, items }
        : { key, lemma: word, items, extensions };
}

// #region Field helpers

function labelsOf(sense: Record<string, unknown>): string[] {
    const labels = [
        ...asArray(sense["topics"]).filter((t): t is string => typeof t === "string"),
        ...asArray(sense["tags"])
            .map((t) => (typeof t === "string" ? WIKTEXTRACT_LABEL_TAGS[t] : undefined))
            .filter((t): t is string => t !== undefined),
    ].filter((l) => USAGE_LABELS.has(l));
    return uniqueBy(labels, (l) => l);
}

function examplesOf(sense: Record<string, unknown>, cite: Citation): Omit<Example, "id">[] {
    const out: Omit<Example, "id">[] = [];
    for (const ex of asArray(sense["examples"])) {
        if (!isRecord(ex)) continue;
        const text = clean(ex["text"]);
        if (text === "" || !hasBengaliChar(text)) continue;
        const ref = cleanOrNull(ex["ref"]);
        const quoted = ref !== null || ex["type"] === "quotation";
        out.push({
            text_bn: text,
            translation_en: cleanOrNull(ex["translation"]) ?? cleanOrNull(ex["english"]),
            origin: quoted ? "quoted" : "adapted",
            sources: [ref === null ? cite : { ...cite, note: ref }],
        });
    }
    return out;
}

/** Synonyms and antonyms with Bengali targets, as unresolved `{ lemma }` relations. */
function relationsOf(node: Record<string, unknown>, cite: Citation): Relation[] {
    const out: Relation[] = [];
    for (const [field, type] of [
        ["synonyms", "synonym"],
        ["antonyms", "antonym"],
    ] as const) {
        for (const r of asArray(node[field])) {
            const lemma = isRecord(r) ? clean(r["word"]) : "";
            if (lemma !== "" && hasBengaliChar(lemma)) {
                out.push({ type, target: { lemma }, sources: [cite] });
            }
        }
    }
    return uniqueBy(out, (r) => `${r.type}|${"lemma" in r.target ? r.target.lemma : ""}`);
}

/**
 * Inflected forms. Prefers the `bn-noun` head-template arguments, because wiktextract's
 * display forms can contain spacing artefacts ("মাথা কে"). Falls back to tagged forms
 * without spaces.
 */
function formsOf(
    record: Record<string, unknown>,
    word: string,
): { text: string; feature: string }[] {
    const out: { text: string; feature: string }[] = [];
    for (const t of asArray(record["head_templates"])) {
        if (!isRecord(t) || t["name"] !== "bn-noun" || !isRecord(t["args"])) continue;
        for (const [arg, value] of Object.entries(t["args"])) {
            const feature = BN_NOUN_ARGS[arg.replace(/\d+$/, "")];
            const text = clean(value);
            if (feature !== undefined && text !== "") out.push({ text, feature });
        }
    }
    if (out.length === 0) {
        for (const f of asArray(record["forms"])) {
            if (!isRecord(f)) continue;
            const text = clean(f["form"]);
            if (text === "" || text.includes(" ") || text === word || !hasBengaliChar(text))
                continue;
            for (const tag of asArray(f["tags"])) {
                const feature = featureSlug(tag);
                if (feature !== null) out.push({ text, feature });
            }
        }
    }
    return uniqueBy(out, (f) => `${f.text}|${f.feature}`);
}

/** Source data kept for later: categories, audio files, romanization. */
function extensionsOf(
    record: Record<string, unknown>,
    sounds: Record<string, unknown>[],
): Record<string, unknown> | undefined {
    const ext: Record<string, unknown> = {};
    const categories = asArray(record["categories"]).filter(
        (c): c is string => typeof c === "string",
    );
    if (categories.length > 0) ext["categories"] = categories;
    const audio = sounds
        .filter((s) => typeof s["audio"] === "string")
        .map((s) => ({ file: s["audio"], ogg_url: s["ogg_url"] ?? null, note: s["note"] ?? null }));
    if (audio.length > 0) ext["audio"] = audio;
    const roman = asArray(record["forms"]).find(
        (f) => isRecord(f) && asArray(f["tags"]).includes("romanization"),
    );
    if (isRecord(roman) && typeof roman["form"] === "string") ext["romanization"] = roman["form"];
    return Object.keys(ext).length > 0 ? ext : undefined;
}

// #endregion
