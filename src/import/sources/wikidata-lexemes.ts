import type { Citation } from "../../schema/entry";
import { hasBengaliChar } from "../../text/unicode";
import { GRAMMATICAL_FEATURE_QID, LEXICAL_CATEGORY_QID, VARIETY_QID } from "../maps";
import type { Adapter, Contribution, ItemDraft, Skipped } from "../types";
import { asArray, cleanOrNull, fileLines, isRecord } from "../util";

const SOURCE = "wikidata-lexemes";
const BENGALI = "Q9610";

/** Wikidata Lexemes (JSONL, one Bengali lexeme per line, as written by `fetch`). */
export const wikidataLexemes: Adapter = {
    source: SOURCE,
    async *read(path) {
        let line = 0;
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
            yield toContribution(record, `line ${line}`);
        }
    },
};

/** Maps one lexeme to a contribution, or says why it was skipped. */
export function toContribution(lexeme: unknown, fallbackKey = "?"): Contribution | Skipped {
    if (!isRecord(lexeme) || typeof lexeme["id"] !== "string") {
        return { skipped: true, key: fallbackKey, reason: "malformed-record" };
    }
    const key = lexeme["id"];
    if (lexeme["language"] !== BENGALI) return { skipped: true, key, reason: "not-bengali" };
    const lemma = bnText(lexeme["lemmas"]);
    if (lemma === null || !hasBengaliChar(lemma)) {
        return { skipped: true, key, reason: "not-bengali" };
    }
    const category = typeof lexeme["lexicalCategory"] === "string" ? lexeme["lexicalCategory"] : "";
    const partOfSpeech = LEXICAL_CATEGORY_QID[category];
    if (partOfSpeech === undefined) {
        return { skipped: true, key, reason: "unknown-pos", detail: category };
    }

    const url = `https://www.wikidata.org/wiki/Lexeme:${key}`;
    const citeFor = (id: string): Citation => ({ source: SOURCE, ref: id, url: `${url}#${id}` });
    const items: ItemDraft[] = [];
    const senseExt: Record<string, unknown> = {};
    const formExt: Record<string, unknown> = {};
    const notes: string[] = [];

    for (const sense of asArray(lexeme["senses"]).filter(isRecord)) {
        const id = typeof sense["id"] === "string" ? sense["id"] : "";
        const glosses = isRecord(sense["glosses"]) ? sense["glosses"] : {};
        const bn = langText(glosses, "bn");
        const en = langText(glosses, "en");
        if (id === "" || (bn === null && en === null)) continue;
        items.push({
            kind: "sense",
            key: id,
            value: {
                part_of_speech: partOfSpeech,
                definition_bn: bn,
                definition_en: null,
                glosses_en: en === null ? [] : [en],
                labels: [],
                examples: [],
                relations: [],
                images: [],
                sources: [citeFor(id)],
            },
        });
        const claims = isRecord(sense["claims"]) ? sense["claims"] : {};
        const ext = senseExtensions(claims);
        if (ext !== undefined) senseExt[id] = ext;
        if (ext?.["gloss_quotes"] !== undefined) {
            notes.push(
                `${id}: gloss quoted from a printed dictionary; check its copyright status.`,
            );
        }
    }

    for (const form of asArray(lexeme["forms"]).filter(isRecord)) {
        const id = typeof form["id"] === "string" ? form["id"] : "";
        const text = bnText(form["representations"]);
        if (id === "" || text === null) continue;
        const qids = asArray(form["grammaticalFeatures"]).filter(
            (q): q is string => typeof q === "string",
        );
        const features = qids
            .map((q) => GRAMMATICAL_FEATURE_QID[q])
            .filter((f): f is string => f !== undefined);
        items.push({
            kind: "form",
            key: id,
            value: { text, type: "inflection", features, sources: [citeFor(id)] },
        });
        const claims = isRecord(form["claims"]) ? form["claims"] : {};
        const ext = formExtensions(
            claims,
            qids.filter((q) => GRAMMATICAL_FEATURE_QID[q] === undefined),
        );
        if (ext !== undefined) formExt[id] = ext;
    }

    if (items.length === 0) return { skipped: true, key, reason: "empty-text" };
    const extensions: Record<string, unknown> = { lexical_category: category };
    if (Object.keys(senseExt).length > 0) extensions["senses"] = senseExt;
    if (Object.keys(formExt).length > 0) extensions["forms"] = formExt;
    return { key, lemma, items, extensions, notes };
}

// #region Claims

/** Linked concept items, translation senses and quoted glosses (with their dictionary). */
function senseExtensions(claims: Record<string, unknown>): Record<string, unknown> | undefined {
    const ext: Record<string, unknown> = {};
    const items = entityIds(claims["P5137"]);
    if (items.length > 0) ext["items"] = items;
    const translations = entityIds(claims["P5972"]);
    if (translations.length > 0) ext["translation_senses"] = translations;
    const quotes = asArray(claims["P8394"])
        .filter(isRecord)
        .map((c) => {
            const value = snakValue(c["mainsnak"]);
            const text = isRecord(value) ? cleanOrNull(value["text"]) : null;
            const refs = asArray(c["references"]).filter(isRecord);
            const statedIn = refs.flatMap((r) =>
                isRecord(r["snaks"]) ? entityIds(r["snaks"]["P248"], false) : [],
            );
            const pages = refs.flatMap((r) =>
                isRecord(r["snaks"]) ? asArray(r["snaks"]["P304"]).map((s) => snakValue(s)) : [],
            );
            return { text, stated_in: statedIn, pages };
        })
        .filter((q) => q.text !== null);
    if (quotes.length > 0) ext["gloss_quotes"] = quotes;
    return Object.keys(ext).length > 0 ? ext : undefined;
}

/** Audio (with variety), transliterations and unmapped grammatical features. */
function formExtensions(
    claims: Record<string, unknown>,
    unmappedFeatures: string[],
): Record<string, unknown> | undefined {
    const ext: Record<string, unknown> = {};
    const audio = asArray(claims["P443"])
        .filter(isRecord)
        .map((c) => {
            const qualifiers = isRecord(c["qualifiers"]) ? c["qualifiers"] : {};
            const variety = entityIds(qualifiers["P5237"], false)[0] ?? null;
            return {
                file: snakValue(c["mainsnak"]),
                variety,
                region: variety === null ? null : (VARIETY_QID[variety] ?? null),
            };
        });
    if (audio.length > 0) ext["audio"] = audio;
    const iso = asArray(claims["P5825"]).map((c) =>
        isRecord(c) ? snakValue(c["mainsnak"]) : null,
    );
    if (iso.length > 0) ext["iso15919"] = iso;
    const itrans = asArray(claims["P8881"]).map((c) =>
        isRecord(c) ? snakValue(c["mainsnak"]) : null,
    );
    if (itrans.length > 0) ext["itrans"] = itrans;
    if (unmappedFeatures.length > 0) ext["other_features"] = unmappedFeatures;
    return Object.keys(ext).length > 0 ? ext : undefined;
}

/** Entity IDs from a list of statements (`mainsnak`) or, with `statements` false, of snaks. */
function entityIds(list: unknown, statements = true): string[] {
    return asArray(list)
        .map((x) => (isRecord(x) ? snakValue(statements ? x["mainsnak"] : x) : null))
        .map((v) => (isRecord(v) && typeof v["id"] === "string" ? v["id"] : null))
        .filter((id): id is string => id !== null);
}

function snakValue(snak: unknown): unknown {
    return isRecord(snak) && isRecord(snak["datavalue"]) ? snak["datavalue"]["value"] : null;
}

// #endregion

/** The `bn` text of a Wikibase term map (`{ bn: { value } }`). */
function bnText(terms: unknown): string | null {
    return isRecord(terms) ? langText(terms, "bn") : null;
}

function langText(terms: Record<string, unknown>, lang: string): string | null {
    const term = terms[lang];
    return isRecord(term) ? cleanOrNull(term["value"]) : null;
}
