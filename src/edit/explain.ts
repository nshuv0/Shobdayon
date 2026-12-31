import type { LexicalEntry } from "../schema/entry";
import type { FieldChange } from "./compare";

/** One changed field of an item, as text (null: absent). */
export type ChangeRow = { field: string; before: string | null; after: string | null };

/**
 * The changes to one part of a word. `kind` is `word`, an item kind (`sense`, `form`,
 * `pronunciation`, `etymology`, `example`, `image`), or the name of a list whose order changed.
 * `n` is the item's position (from 1) in its list, and `summary` its first words.
 */
export type ChangeGroup = {
    kind: string;
    n: number | null;
    summary: string | null;
    status: "changed" | "added" | "removed";
    rows: ChangeRow[];
};

export type ChangeSummary = {
    groups: ChangeGroup[];
    /** People the edit's automatic credit names ("Added by x", "Edited by x"), not worth a row. */
    credits: string[];
};

const KIND_OF_LIST: Readonly<Record<string, string>> = {
    senses: "sense",
    forms: "form",
    pronunciations: "pronunciation",
    etymologies: "etymology",
    examples: "example",
    images: "image",
};
const AUTO_CREDIT = /^shobdayon (?:Added|Edited) by (.+)$/u;
const SUMMARY_MAX = 80;

/**
 * Turns the field-level changes between two versions of a word (`compareEntries`) into groups by
 * item, in the order they happen, with readable names and the automatic credit left out. Each
 * source row keeps only the host of a web address unless a reviewer needs the full URL.
 */
export function explainChanges(
    changes: readonly FieldChange[],
    before: LexicalEntry | null,
    after: LexicalEntry | null,
    fullUrls = false,
): ChangeSummary {
    const groups = new Map<string, ChangeGroup>();
    const credits: string[] = [];
    for (const c of changes) {
        const segments = c.path.split("/").slice(1);
        const isItem = c.field in ITEM_KINDS && (segments.at(-1) ?? "").includes(":");
        // A field change, or a changed order, belongs to the part that holds it (an item, or the
        // word); an added or removed item is a group of its own.
        const key = isItem ? segments : segments.slice(0, -1);
        const id = `/${key.join("/")}`;
        let group = groups.get(id);
        if (group === undefined) {
            group = {
                ...describe(key, before, after),
                status: isItem ? (c.before === null ? "added" : "removed") : "changed",
                rows: [],
            };
            groups.set(id, group);
        }
        if (isItem) {
            group.summary = clip(c.after ?? c.before);
            continue;
        }
        if (c.field === "sources") {
            const credit = autoCredit(c.before, c.after);
            if (credit !== null) {
                for (const who of credit) if (!credits.includes(who)) credits.push(who);
                continue;
            }
            group.rows.push({
                field: "sources",
                before: fullUrls ? c.before : plainUrls(c.before),
                after: fullUrls ? c.after : plainUrls(c.after),
            });
            continue;
        }
        group.rows.push({ field: c.field, before: c.before, after: c.after });
    }
    return {
        groups: [...groups.values()].filter((g) => g.status !== "changed" || g.rows.length > 0),
        credits,
    };
}

const ITEM_KINDS: Readonly<Record<string, true>> = {
    sense: true,
    form: true,
    pronunciation: true,
    etymology: true,
    example: true,
    image: true,
};

/** Which part of the word a path (`["senses", id, "examples", id]`) names. */
function describe(
    key: readonly string[],
    before: LexicalEntry | null,
    after: LexicalEntry | null,
): Pick<ChangeGroup, "kind" | "n" | "summary"> {
    if (key.length === 0) return { kind: "word", n: null, summary: null };
    const list = key.at(-2) ?? "";
    const kind = KIND_OF_LIST[list] ?? "word";
    // Look in the newer version first; a removed item is only in the older one.
    for (const entry of [after, before]) {
        const found = entry === null ? null : find(entry, key);
        if (found !== null) return { kind, n: found.n, summary: clip(found.summary) };
    }
    return { kind, n: null, summary: null };
}

function find(
    entry: LexicalEntry,
    key: readonly string[],
): { n: number; summary: string | null } | null {
    const [list, id, inner, innerId] = key;
    if (list === "senses") {
        const i = entry.senses.findIndex((s) => s.id === id);
        const sense = entry.senses[i];
        if (sense === undefined) return null;
        if (inner === "examples") {
            const j = sense.examples.findIndex((e) => e.id === innerId);
            const ex = sense.examples[j];
            return ex === undefined ? null : { n: j + 1, summary: ex.text_bn };
        }
        if (inner === "images") {
            const j = sense.images.findIndex((im) => im.id === innerId);
            const im = sense.images[j];
            return im === undefined ? null : { n: j + 1, summary: im.caption_bn ?? im.file };
        }
        return {
            n: i + 1,
            summary: sense.definition_bn ?? sense.definition_en ?? sense.glosses_en.join(", "),
        };
    }
    if (list === "forms") {
        const i = entry.forms.findIndex((f) => f.id === id);
        return entry.forms[i] === undefined
            ? null
            : { n: i + 1, summary: entry.forms[i]?.text ?? null };
    }
    if (list === "pronunciations") {
        const i = entry.pronunciations.findIndex((p) => p.id === id);
        const p = entry.pronunciations[i];
        return p === undefined ? null : { n: i + 1, summary: p.ipa ?? p.phonetic_bn };
    }
    if (list === "etymologies") {
        const i = entry.etymologies.findIndex((y) => y.id === id);
        const y = entry.etymologies[i];
        return y === undefined ? null : { n: i + 1, summary: y.text_bn ?? y.text_en };
    }
    return null;
}

/**
 * The names behind a source change that only adds automatic credit lines, else null. A change
 * such as "wiktionary-en x" → "wiktionary-en x, shobdayon Edited by alice" is only that.
 */
function autoCredit(before: string | null, after: string | null): string[] | null {
    const old = splitList(before);
    const now = splitList(after);
    if (now.length <= old.length || old.some((c, i) => now[i] !== c)) return null;
    const names: string[] = [];
    for (const added of now.slice(old.length)) {
        const who = AUTO_CREDIT.exec(added)?.[1];
        if (who === undefined) return null;
        names.push(who);
    }
    return names;
}

// Citations are joined with ", " by `compare.ts`; a note may hold a comma, which only makes this
// stricter (the credit is then shown as a row).
function splitList(text: string | null): string[] {
    return text === null || text === "" ? [] : text.split(", ");
}

/** `https://en.wiktionary.org/wiki/x%20y#z` → `en.wiktionary.org`, for reading. */
function plainUrls(text: string | null): string | null {
    return text === null
        ? null
        : text.replace(/https?:\/\/([^\s/]+)\S*/gu, (_, host: string) => host);
}

function clip(text: string | null): string | null {
    if (text === null) return null;
    const line = text.replace(/\s+/gu, " ").trim();
    if (line === "") return null;
    return line.length <= SUMMARY_MAX ? line : `${line.slice(0, SUMMARY_MAX - 1).trimEnd()}…`;
}
