import type { Citation, Example, Relation } from "../../schema/entry";
import type { PartOfSpeech } from "../../schema/vocab";
import { hasBengaliChar } from "../../text/unicode";
import { BN_DIALECT_CATEGORIES, BN_WIKTIONARY_POS } from "../maps";
import type { Adapter, Contribution, ItemDraft, Skipped } from "../types";
import { fileLines, uniqueBy } from "../util";
import {
    decodeEntities,
    namespacedLinks,
    type Section,
    splitSections,
    stripMarkup,
    templateNames,
} from "../wikitext";

const SOURCE = "wiktionary-bn";
const CATEGORY_PREFIXES = ["বিষয়শ্রেণী", "Category"];
const FILE_PREFIXES = ["File", "Image", "চিত্র", "ফাইল"];

// Section titles (NFC). Written as escapes would be unreadable here; they are plain Bengali.
const MEANING = "অর্থ";
const ETYMOLOGY = "ব্যুৎপত্তি";
const PRONUNCIATION = "উচ্চারণ";
const USAGE = "প্রয়োগ";
const SYNONYMS = "সমার্থক শব্দ";
const ANTONYMS = "বিপরীতার্থক শব্দ";
const REFERENCES = "তথ্যসূত্র";

type SenseLine = {
    section: string;
    index: number;
    pos: PartOfSpeech;
    text: string;
    quotes: { text: string; author: string | null }[];
};

/** Bengali Wiktionary pages-articles XML dump; hand-written and template pages only. */
export const wiktionaryBn: Adapter = {
    source: SOURCE,
    async *read(path) {
        for await (const page of readPages(fileLines(path))) {
            if (page.ns !== 0) continue;
            yield parsePage(page.title, page.text);
        }
    },
};

/** Pages of a MediaWiki XML dump, streamed line by line. */
export async function* readPages(
    lines: AsyncIterable<string>,
): AsyncGenerator<{ title: string; ns: number; text: string }> {
    let title = "";
    let ns = -1;
    let text: string[] | null = null;
    let inText = false;
    for await (const line of lines) {
        if (line.includes("<page>")) {
            title = "";
            ns = -1;
            text = null;
            continue;
        }
        const t = /<title>(.*)<\/title>/.exec(line);
        if (t?.[1] !== undefined) title = decodeEntities(t[1]);
        const n = /<ns>(\d+)<\/ns>/.exec(line);
        if (n?.[1] !== undefined) ns = Number(n[1]);
        if (!inText) {
            const start = line.indexOf("<text");
            if (start !== -1) {
                const open = line.indexOf(">", start);
                if (line.slice(start, open + 1).endsWith("/>")) {
                    text = [];
                    continue;
                }
                const rest = line.slice(open + 1);
                const end = rest.indexOf("</text>");
                if (end !== -1) {
                    text = [rest.slice(0, end)];
                } else {
                    text = [rest];
                    inText = true;
                }
            }
        } else {
            const end = line.indexOf("</text>");
            if (end !== -1) {
                text?.push(line.slice(0, end));
                inText = false;
            } else {
                text?.push(line);
            }
        }
        if (line.includes("</page>")) {
            yield { title, ns, text: decodeEntities((text ?? []).join("\n")) };
        }
    }
}

/** Maps one page to a contribution, or says why it was skipped. */
export function parsePage(rawTitle: string, wikitext: string): Contribution | Skipped {
    const title = rawTitle.normalize("NFC").trim();
    const key = title;
    if (!hasBengaliChar(title)) return { skipped: true, key, reason: "not-bengali" };
    const text = wikitext.normalize("NFC");
    if (/^\s*\{\{\s*লে\s*\|\s*L\d+\s*\}\}\s*$/u.test(text)) {
        return { skipped: true, key, reason: "lexeme-pointer" };
    }
    if (/^\s*#(?:redirect|পুনর্নির্দেশ)/iu.test(text)) {
        return { skipped: true, key, reason: "unsupported", detail: "redirect" };
    }
    const bengali = bengaliSection(text);
    if (bengali === null)
        return { skipped: true, key, reason: "unsupported", detail: "no bn section" };

    const cite: Citation = {
        source: SOURCE,
        ref: title,
        url: `https://bn.wiktionary.org/wiki/${encodeURIComponent(title)}`,
    };
    const sections = splitSections(bengali);
    const categories = namespacedLinks(text, CATEGORY_PREFIXES);
    const labels = uniqueBy(
        categories.map((c) => BN_DIALECT_CATEGORIES[c]).filter((l): l is string => l !== undefined),
        (l) => l,
    );
    const items: ItemDraft[] = [];
    const notes: string[] = [];

    // #region Senses
    const senses = senseLines(sections);
    const usage = listLines(findSection(sections, USAGE));
    const relations: Relation[] = [
        ...wordList(findSection(sections, SYNONYMS)).map(
            (lemma): Relation => ({ type: "synonym", target: { lemma }, sources: [cite] }),
        ),
        ...wordList(findSection(sections, ANTONYMS)).map(
            (lemma): Relation => ({ type: "antonym", target: { lemma }, sources: [cite] }),
        ),
    ];
    senses.forEach((s, i) => {
        const examples: Omit<Example, "id">[] = [
            ...s.quotes.map((q) => ({
                text_bn: q.text,
                translation_en: null,
                origin: "quoted" as const,
                sources: [q.author === null ? cite : { ...cite, note: q.author }],
            })),
            ...(i === 0
                ? usage.map((u) => ({
                      text_bn: u,
                      translation_en: null,
                      origin: "adapted" as const,
                      sources: [cite],
                  }))
                : []),
        ];
        items.push({
            kind: "sense",
            key: `${s.section}|${s.index}`,
            value: {
                part_of_speech: s.pos,
                definition_bn: s.text,
                definition_en: null,
                glosses_en: [],
                labels,
                examples,
                relations: i === 0 ? relations : [],
                images: [],
                sources: [cite],
            },
        });
    });
    // #endregion

    const etymology = findSection(sections, ETYMOLOGY);
    const etymologyText =
        etymology === undefined
            ? ""
            : stripMarkup(etymology.lines.map((l) => l.replace(/^\s*[*#:]+/u, "")).join(" "));
    if (etymologyText !== "") {
        items.push({
            kind: "etymology",
            key: "y",
            value: { text_bn: etymologyText, text_en: null, sources: [cite] },
        });
    }

    const phonetic = listLines(findSection(sections, PRONUNCIATION)).find((l) => hasBengaliChar(l));
    if (phonetic !== undefined) {
        items.push({
            kind: "pronunciation",
            key: "p0",
            value: { ipa: null, phonetic_bn: phonetic, region: null, audio: null, sources: [cite] },
        });
    }

    const references = findSection(sections, REFERENCES)?.lines.join(" ") ?? "";
    if (references.includes("অভিধান")) {
        notes.push(
            "Page cites a printed dictionary in তথ্যসূত্র; check the definitions were not copied.",
        );
    }
    if (senses.length === 0) {
        return { skipped: true, key, reason: items.length === 0 ? "empty-text" : "unknown-pos" };
    }

    const extensions: Record<string, unknown> = {};
    if (categories.length > 0) extensions["categories"] = categories;
    const images = namespacedLinks(text, FILE_PREFIXES);
    if (images.length > 0) extensions["images"] = images;
    const audio = templateArgs(bengali, "অডিও");
    if (audio.length > 0) extensions["audio"] = audio;
    return Object.keys(extensions).length > 0
        ? { key, lemma: title, items, extensions, notes }
        : { key, lemma: title, items, notes };
}

// #region Page structure

/** The `=={{ভাষা|bn}}==` section, up to the next level-2 heading; null if absent. */
function bengaliSection(text: string): string | null {
    const lines = text.split("\n");
    const start = lines.findIndex((l) => /^==\s*\{\{\s*ভাষা\s*\|\s*bn\s*\}\}\s*==\s*$/u.test(l));
    if (start === -1) return null;
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => /^==[^=].*[^=]==\s*$/u.test(l));
    return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/**
 * Definition lines (`# …`, not `#:`/`#*`) with their part of speech. The POS comes from a POS
 * heading (`=== ক্রিয়া ===`), or inside `অর্থ` from a bold label or POS template.
 */
function senseLines(sections: Section[]): SenseLine[] {
    const out: SenseLine[] = [];
    for (const [sectionIndex, section] of sections.entries()) {
        let pos: PartOfSpeech | undefined = BN_WIKTIONARY_POS[section.title];
        if (pos === undefined && section.title !== MEANING) continue;
        let index = 0;
        for (const line of section.lines) {
            pos = posFromLine(line) ?? pos;
            if (!/^#(?![:*#])/u.test(line)) continue;
            const quotes = [...line.matchAll(/<blockquote>([\s\S]*?)<\/blockquote>/gu)].map((m) =>
                quotation(m[1] ?? ""),
            );
            const body = line
                .replace(/<blockquote>[\s\S]*?<\/blockquote>/gu, "")
                .replace(/^#/u, "");
            const text = stripMarkup(body).replace(/[;,:\s]+$/u, "");
            if (text === "" || pos === undefined) continue;
            // The section's position keeps keys unique when a title repeats (two ক্রিয়া sections).
            out.push({
                section: `${sectionIndex}:${section.title}`,
                index: index++,
                pos,
                text,
                quotes: quotes.filter((q) => q.text !== ""),
            });
        }
    }
    return out;
}

/** A `<blockquote>` quotation; `{{w|Author}}` inside it names the author. */
function quotation(raw: string): { text: string; author: string | null } {
    const author = /\{\{\s*w\s*\|\s*([^|}]+)/u.exec(raw)?.[1]?.trim() ?? null;
    const text = stripMarkup(raw)
        .replace(/[\u2013\u2014-]+$/u, "")
        .trim();
    return { text, author: author === "" ? null : author };
}

/** POS named on a line by a template (`{{bn-verb}}`, `{{বিশেষ্য|bn}}`) or bold label. */
function posFromLine(line: string): PartOfSpeech | undefined {
    for (const name of templateNames(line)) {
        const pos = BN_WIKTIONARY_POS[name.normalize("NFC")];
        if (pos !== undefined) return pos;
    }
    if (/^'''/u.test(line) && !line.startsWith("#")) {
        return BN_WIKTIONARY_POS[stripMarkup(line)];
    }
    return undefined;
}

function findSection(sections: Section[], title: string): Section | undefined {
    return sections.find((s) => s.title === title);
}

/** Non-empty list items (`#` or `*`) as plain text. */
function listLines(section: Section | undefined): string[] {
    return (section?.lines ?? [])
        .filter((l) => /^[#*]/u.test(l))
        .map((l) => stripMarkup(l.replace(/^[#*:]+/u, "")))
        .filter((l) => l !== "");
}

/** Words listed in a synonym or antonym section (comma or semicolon separated). */
function wordList(section: Section | undefined): string[] {
    const words = listLines(section)
        .flatMap((l) => l.split(/[,;،।]/u))
        .map((w) => w.trim())
        .filter((w) => w !== "" && hasBengaliChar(w) && !w.includes(" "));
    return uniqueBy(words, (w) => w);
}

/** Positional arguments of every use of a template, e.g. audio file names. */
function templateArgs(text: string, name: string): string[] {
    const out: string[] = [];
    for (const m of text.matchAll(/\{\{\s*([^|}]+?)\s*\|([^}]*)\}\}/gu)) {
        if ((m[1] ?? "").normalize("NFC") !== name) continue;
        const file = (m[2] ?? "")
            .split("|")
            .find((a) => /\.(ogg|oga|wav|mp3|opus)$/iu.test(a.trim()));
        if (file !== undefined) out.push(file.trim());
    }
    return out;
}

// #endregion
