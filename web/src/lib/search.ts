import { and, asc, eq, gt, gte, inArray, lt, or, sql } from "drizzle-orm";
import type { Db } from "../../../src/db/open";
import {
    entries,
    forms,
    search_keys,
    search_uses,
    sense_glosses,
    senses,
} from "../../../src/db/schema";
import { indexReady } from "../../../src/db/search-index";
import {
    banglaSound,
    latinSound,
    nearSkeletons,
    skeleton,
    soundDistance,
} from "../../../src/search/sound";
import { hasBengaliChar, searchKey } from "../../../src/text/unicode";
import { slugOf } from "./data";

/** Why a word was found. `guess` is only close to what was typed. */
export type Via = "exact" | "form" | "sound" | "english" | "prefix" | "guess";
export type Result = {
    lemma: string;
    slug: string;
    homograph: number;
    draft: boolean;
    via: Via;
    /** The form that was typed, when it is not the headword. */
    form: string | null;
    /** The first Bangla definition. */
    meaning: string | null;
    english: string | null;
};

type Match = { id: string; via: Via; score: number; form?: string; english?: string };
/** Matches by entry; a better score replaces a worse one. */
type Matches = Map<string, Match>;

const LIMIT = 12;

/** Where each kind of match starts; lower is better, and a common word gains up to COMMON. */
const START = { exact: 0, form: 0.9, sound: 1.1, english: 1.1, prefix: 2.2, guess: 3 };
const COMMON = 1;
/** Less for an English meaning, which may be a rare sense of a common word. */
const COMMON_ENGLISH = 0.6;
/**
 * Sound distances: up to SAME is the same word spelled differently, beyond it a guess. Latin typing
 * leaves more open than a Bangla spelling does.
 */
const SAME = { latin: 0.45, bangla: 0.25 };
const GUESS = 1.3;
const OTHER_SPELLING = 0.1;
const ENGLISH_ROWS = 400;
const PREFIX_ROWS = 3000;

/** Endings that are written onto a noun, longest first; stored forms do not cover them all. */
const ENDINGS = [
    ...["গুলোকে", "গুলোতে", "গুলোর", "গুলিকে", "গুলির", "গুলো", "গুলি", "দেরকে", "খানা", "টাকে"],
    ...["টিকে", "টাতে", "টিতে", "টার", "টির", "দের", "টা", "টি", "রা", "এর", "ের", "েরা", "কে"],
    ...["তে", "য়", "র", "ে", "ই", "ও"],
];
const ENDING_SOUNDS = [...new Set(ENDINGS.map((ending) => banglaSound(ending).replace("'", "")))]
    .filter((sound) => sound.length >= 1)
    .sort((a, b) => b.length - a.length);

/**
 * Finds words by their spelling, their inflected forms, their sound (misspelled Bangla, or Bangla
 * typed in Latin letters) and their English meaning, best first.
 */
export function search(db: Db, typed: string): Result[] {
    const written = typed.slice(0, 100).trim().normalize("NFC");
    const key = searchKey(written);
    if (key === "") return [];
    const latin = /[a-z]/u.test(key);
    const found: Matches = new Map();
    if (latin) byEnglish(db, key, found);
    else bySpelling(db, key, found);
    if (indexReady(db)) {
        const sound = latin ? latinSound(key) : banglaSound(key);
        if (sound !== "") bySound(db, sound, latin, found);
    }
    return details(db, rank(db, found, written));
}

// #region Finding

function bySpelling(db: Db, key: string, found: Matches): void {
    const exact = db.select({ id: entries.id }).from(entries).where(eq(entries.search_key, key));
    for (const { id } of exact.all()) add(found, { id, via: "exact", score: START.exact });
    const inflected = db
        .select({ id: forms.entry_id, form: forms.text })
        .from(forms)
        .where(or(eq(forms.text, key), eq(forms.normalized, key)))
        .all();
    for (const { id, form } of inflected) add(found, { id, via: "form", score: START.form, form });
    const longer = db
        .select({ id: entries.id, length: sql<number>`length(${entries.search_key})` })
        .from(entries)
        .where(and(gt(entries.search_key, key), lt(entries.search_key, `${key}\u{10FFFF}`)))
        .orderBy(sql`length(${entries.search_key})`)
        .limit(PREFIX_ROWS)
        .all();
    for (const { id, length } of longer) {
        add(found, { id, via: "prefix", score: START.prefix + tail(length - key.length) });
    }
}

function bySound(db: Db, sound: string, latin: boolean, found: Matches): void {
    const key = skeleton(sound);
    const length = sound.replace(/'$/u, "").length;
    // A slip matters less in a long word, and a short one is probably still being typed.
    const limit = Math.min(GUESS, 0.16 * length + 0.1);
    const short = Math.max(0, 4 - length) * 0.35;
    const near = (keys: string[]) =>
        db
            .select()
            .from(search_keys)
            .where(and(inArray(search_keys.kind, ["word", "form"]), inArray(search_keys.key, keys)))
            .all();
    // Next to the word itself, only another spelling of the same sound is worth showing.
    const exact = [...found.values()].some((m) => m.via === "exact");
    const same = latin ? SAME.latin : SAME.bangla;
    const compare = (rows: (typeof search_keys.$inferSelect)[]) => {
        for (const row of rows) {
            const distance = soundDistance(sound, row.sound);
            if (distance > (exact ? OTHER_SPELLING : limit)) continue;
            const via = distance > same ? "guess" : row.kind === "form" ? "form" : "sound";
            const start = via === "form" ? START.sound + 0.35 : START[via];
            const score = start + short + distance * 1.5;
            const match: Match = { id: row.entry_id, via, score };
            if (row.kind === "form") match.form = row.sound;
            add(found, match);
        }
    };
    compare(near([key]));
    if (key !== "" && latin) {
        const rows = db
            .select()
            .from(search_keys)
            .where(
                and(
                    eq(search_keys.kind, "word"),
                    gte(search_keys.key, key),
                    lt(search_keys.key, `${key}\u{10FFFF}`),
                ),
            )
            .limit(PREFIX_ROWS)
            .all();
        for (const row of rows) {
            const distance = soundDistance(sound, row.sound, true);
            if (distance > same) continue;
            const extra = tail(row.sound.length - sound.length);
            const score = START.prefix + distance + extra;
            add(found, { id: row.entry_id, via: "prefix", score });
        }
    }
    if (hasAnswer(found)) return;

    const spoken = sound.replace(/'$/u, "");
    for (const ending of ENDING_SOUNDS) {
        const base = spoken.slice(0, -ending.length);
        if (!spoken.endsWith(ending) || base.length < 2) continue;
        const rows = near([skeleton(base)]).filter((r) => r.kind === "word");
        for (const row of rows) {
            const distance = soundDistance(base, row.sound);
            if (distance > 0.35) continue;
            const score = START.sound + 0.3 + distance + 0.3 / ending.length;
            add(found, { id: row.entry_id, via: "form", score, form: "" });
        }
    }
    if (key.length >= 2 && !hasAnswer(found)) compare(near(nearSkeletons(key)));
}

function byEnglish(db: Db, key: string, found: Matches): void {
    const words = key.match(/[\p{L}\p{N}]+/gu) ?? [];
    const phrase = bare(words.join(" "));
    const match = words.map((w, i) => `"${w}"${i === words.length - 1 ? "*" : ""}`).join(" ");
    // Drizzle has no builder for the FTS5 index, so this one query is written out.
    if (phrase.length < 2) return;
    const rows = db.all<{ id: string; term: string }>(sql`SELECT t.entry_id AS id, t.term AS term
        FROM search_en JOIN search_terms t ON t.id = search_en.rowid
        WHERE search_en MATCH ${match} ORDER BY rank LIMIT ${ENGLISH_ROWS}`);
    const terms = rows.map((r) => ({ ...r, parts: meaningsIn(r.term) }));
    const senseOf = senseOrder(db, phrase, terms);
    for (const { id, term, parts } of terms) {
        const place = parts.indexOf(phrase);
        const score =
            place >= 0
                ? START.english +
                  Math.min(place, 3) * 0.1 +
                  Math.min(senseOf.get(id) ?? 0, 5) * 0.12
                : parts.some((part) => part.startsWith(`${phrase} `))
                  ? START.prefix
                  : START.prefix + 0.4 + tail(term.length / 4);
        add(found, { id, via: place >= 0 ? "english" : "prefix", score, english: term });
    }
}

/**
 * For entries with a meaning that is exactly the phrase: how many senses with an English meaning
 * come before it. Senses with only a Bangla definition say nothing about the English.
 */
function senseOrder(
    db: Db,
    phrase: string,
    terms: { id: string; parts: string[] }[],
): Map<string, number> {
    const ids = terms.filter((t) => t.parts.includes(phrase)).map((t) => t.id);
    const out = new Map<string, number>();
    if (ids.length === 0) return out;
    const rows = db
        .select({ id: senses.entry_id, position: senses.position, text: sense_glosses.text })
        .from(senses)
        .innerJoin(sense_glosses, eq(sense_glosses.sense_id, senses.id))
        .where(inArray(senses.entry_id, ids))
        .orderBy(asc(senses.position))
        .all();
    const before = new Map<string, Set<number>>();
    for (const { id, position, text } of rows) {
        const seen = before.get(id) ?? new Set();
        before.set(id, seen.add(position));
        if (!out.has(id) && meaningsIn(text).includes(phrase)) out.set(id, seen.size - 1);
    }
    return out;
}

function add(found: Matches, match: Match): void {
    const known = found.get(match.id);
    if (known === undefined) found.set(match.id, match);
    else if (match.score < known.score) found.set(match.id, { ...known, ...match });
}

/** True once something is what was typed rather than a longer word or a guess. */
function hasAnswer(found: Matches): boolean {
    for (const { via } of found.values()) if (via !== "prefix" && via !== "guess") return true;
    return false;
}

/** Longer completions rank a little lower. */
function tail(extra: number): number {
    return Math.min(0.9, Math.max(0, extra) * 0.05);
}

/** The separate meanings in one English gloss: "garden, orchard (of fruit)". */
function meaningsIn(term: string): string[] {
    return searchKey(term)
        .split(/\s*[,;(]\s*/u)
        .map(bare);
}

/** English without what a dictionary puts in front of a word. */
function bare(text: string): string {
    return text.replace(/^(to|a|an|the) /u, "").trim();
}
// #endregion

// #region Ranking and details

function rank(db: Db, found: Matches, written: string): Match[] {
    // Only the matches that could still reach the list need their use counts.
    const close = [...found.values()].sort((a, b) => a.score - b.score);
    const cut = (close[LIMIT - 1]?.score ?? Number.POSITIVE_INFINITY) + COMMON;
    const candidates = close.filter((m) => m.score <= cut);
    const answered = hasAnswer(found);
    const info = new Map(
        db
            .select({ id: entries.id, lemma: entries.lemma, uses: search_uses.uses })
            .from(entries)
            .leftJoin(search_uses, eq(search_uses.word, entries.search_key))
            .where(
                inArray(
                    entries.id,
                    candidates.map((m) => m.id),
                ),
            )
            .all()
            .map((r) => [r.id, r]),
    );
    return candidates
        .filter((m) => !answered || m.via !== "guess")
        .map((m) => {
            const word = info.get(m.id);
            const common = Math.min(1, Math.log2(1 + (word?.uses ?? 0)) / 10);
            // A headword written exactly like the query stays first however rare it is.
            const bonus =
                m.via === "exact"
                    ? word?.lemma === written
                        ? 2
                        : 1
                    : common * (m.english === undefined ? COMMON : COMMON_ENGLISH);
            const affix = /^-|-$/u.test(word?.lemma ?? "") ? 0.5 : 0;
            return { ...m, score: m.score - bonus + affix };
        })
        .sort((a, b) => a.score - b.score || (a.id < b.id ? -1 : 1))
        .slice(0, LIMIT);
}

/** Reads what a result shows, keeping the order. */
function details(db: Db, matches: Match[]): Result[] {
    const ids = matches.map((m) => m.id);
    if (ids.length === 0) return [];
    const words = new Map(
        db
            .select()
            .from(entries)
            .where(inArray(entries.id, ids))
            .all()
            .map((r) => [r.id, r]),
    );
    const sensesOf = Map.groupBy(
        db
            .select()
            .from(senses)
            .where(inArray(senses.entry_id, ids))
            .orderBy(asc(senses.position))
            .all(),
        (r) => r.entry_id,
    );
    const glossesOf = Map.groupBy(
        db
            .select({ entry_id: senses.entry_id, sense_id: senses.id, text: sense_glosses.text })
            .from(sense_glosses)
            .innerJoin(senses, eq(senses.id, sense_glosses.sense_id))
            .where(inArray(senses.entry_id, ids))
            .orderBy(asc(senses.position), asc(sense_glosses.position))
            .all(),
        (r) => r.entry_id,
    );
    return matches.flatMap((m) => {
        const word = words.get(m.id);
        if (word === undefined) return [];
        const all = sensesOf.get(m.id) ?? [];
        const glosses = glossesOf.get(m.id) ?? [];
        const first = glosses.filter((g) => g.sense_id === glosses[0]?.sense_id);
        const english =
            m.english ??
            (first.map((g) => g.text).join(", ") ||
                (all.find((s) => s.definition_en !== null)?.definition_en ?? null));
        return {
            lemma: word.lemma,
            slug: slugOf(m.id),
            homograph: word.homograph ?? 0,
            draft: word.review_status !== "approved",
            via: m.via,
            form: m.via === "form" ? writtenForm(db, m) : null,
            // Some sources have English in the Bangla field; it would only repeat the gloss.
            meaning:
                all
                    .flatMap((s) => s.definition_bn ?? [])
                    .find((text) => english === null || hasBengaliChar(text)) ?? null,
            english,
        };
    });
}

/** A form found by its sound, as it is written. */
function writtenForm(db: Db, match: Match): string | null {
    if (match.form === undefined || /[^!-~]/u.test(match.form)) return match.form ?? null;
    const all = db
        .select({ text: forms.text })
        .from(forms)
        .where(eq(forms.entry_id, match.id))
        .all();
    return all.find((f) => banglaSound(searchKey(f.text)) === match.form)?.text ?? null;
}
// #endregion
