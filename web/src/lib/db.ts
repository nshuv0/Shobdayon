import { join } from "node:path";
import { and, asc, count, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { forgetOldRecords } from "../../../src/auth/audit";
import { dbPathOf, settings } from "../../../src/config/settings";
import { readEntry } from "../../../src/db/entries";
import { type Connection, openDatabase } from "../../../src/db/open";
import { entries, sense_glosses, senses } from "../../../src/db/schema";
import { readSources } from "../../../src/db/sources";
import { logger } from "../../../src/logging/logger";
import type { LexicalEntry } from "../../../src/schema/entry";
import type { Source } from "../../../src/schema/source";
import { searchKey } from "../../../src/text/unicode";
import { clip, slugOf } from "./data";

/** One search result. `draft` is 1 for an unreviewed word, `homograph` 0 when it has no number. */
export type SearchRow = [
    lemma: string,
    slug: string,
    meaning: string,
    draft: 0 | 1,
    homograph: number,
];

export type LetterCount = { letter: string; slug: string; count: number };

/** The data directory and database, from the settings files. */
export const DATA_DIR = settings().data.dir;
export const DB_PATH = dbPathOf(settings());
export const EXPORTS_DIR = join(DATA_DIR, "exports");

const SEARCH_LIMIT = 20;
const DAY_MS = 86_400_000;
const collator = new Intl.Collator("bn");
let connection: Connection | undefined;
let letterCache: { at: number; letters: LetterCount[] } | undefined;

/**
 * The connection, opened on first use and kept for the life of the server. It writes (accounts,
 * sessions) and applies pending migrations; the busy timeout lets the CLI write at the same time.
 * Old security records are cleaned up now and once a day, as the privacy page promises.
 */
export function db(): Connection {
    if (connection === undefined) {
        connection = openDatabase(DB_PATH);
        connection.$client.run("PRAGMA busy_timeout = 5000");
        cleanUp(connection);
        setInterval(cleanUp, DAY_MS, connection).unref();
    }
    return connection;
}

export function getEntry(id: string): LexicalEntry | null {
    return readEntry(db(), id);
}

/** Lemmas of the given entries (for relation links); missing IDs are left out. */
export function lemmasOf(ids: readonly string[]): Map<string, string> {
    const out = new Map<string, string>();
    const unique = [...new Set(ids)];
    if (unique.length === 0) return out;
    const rows = db()
        .select({ id: entries.id, lemma: entries.lemma })
        .from(entries)
        .where(inArray(entries.id, unique))
        .all();
    for (const r of rows) out.set(r.id, r.lemma);
    return out;
}

export function sourcesById(): Map<string, Source> {
    return new Map(readSources(db()).map((s) => [s.id, s]));
}

export function entryTotal(): number {
    return db().select({ n: count() }).from(entries).get()?.n ?? 0;
}

/** A different entry each day, so the home page shows something real. */
export function wordOfTheDay(): { lemma: string; slug: string; meaning: string } | null {
    const total = entryTotal();
    if (total === 0) return null;
    const row = db()
        .select({ id: entries.id })
        .from(entries)
        .orderBy(asc(entries.id))
        .limit(1)
        .offset(Math.floor(Date.now() / 86_400_000) % total)
        .get();
    if (row === undefined) return null;
    const lemma = lemmasOf([row.id]).get(row.id) ?? "";
    return { lemma, slug: slugOf(row.id), meaning: meanings([row.id]).get(row.id) ?? "" };
}

/** A few more words that change each day, for the home page (only words that have a meaning). */
export function moreWords(count: number): { lemma: string; slug: string; meaning: string }[] {
    const total = entryTotal();
    if (total === 0) return [];
    const day = Math.floor(Date.now() / 86_400_000);
    const ids: string[] = [];
    // Spread the picks over the dictionary with two primes, so each day's list differs.
    for (let i = 0; i < count * 4 && ids.length < count; i++) {
        const row = db()
            .select({ id: entries.id })
            .from(entries)
            .orderBy(asc(entries.id))
            .limit(1)
            .offset(((day + 1) * 7919 + i * 104729) % total)
            .get();
        if (row !== undefined && !ids.includes(row.id)) ids.push(row.id);
    }
    const lemmas = lemmasOf(ids);
    const meaning = meanings(ids);
    return ids
        .map((id) => ({
            lemma: lemmas.get(id) ?? "",
            slug: slugOf(id),
            meaning: meaning.get(id) ?? "",
        }))
        .filter((w) => w.meaning !== "")
        .slice(0, count);
}

/** Bengali first letters with their word counts, in Bangla alphabetical order. Cached a minute. */
export function letters(): LetterCount[] {
    if (letterCache !== undefined && Date.now() - letterCache.at < 60_000) {
        return letterCache.letters;
    }
    const first = sql<string>`substr(${entries.lemma}, 1, 1)`;
    const rows = db().select({ letter: first, n: count() }).from(entries).groupBy(first).all();
    const out = rows
        .filter((r) => /\p{Script=Bengali}/u.test(r.letter))
        .map((r) => ({ letter: r.letter, slug: letterSlug(r.letter), count: r.n }))
        .sort((a, b) => collator.compare(a.letter, b.letter));
    letterCache = { at: Date.now(), letters: out };
    return out;
}

/** The letter for a browse URL slug (its code point in hex), or null. */
export function letterOfSlug(slug: string): string | null {
    if (!/^[0-9a-f]{4,6}$/u.test(slug)) return null;
    return letters().find((l) => l.slug === slug)?.letter ?? null;
}

/** Every word starting with a letter, sorted. */
export function wordsStartingWith(
    letter: string,
): { lemma: string; slug: string; homograph: number | null }[] {
    return db()
        .select({ id: entries.id, lemma: entries.lemma, homograph: entries.homograph })
        .from(entries)
        .where(sql`substr(${entries.lemma}, 1, 1) = ${letter}`)
        .all()
        .sort((a, b) => collator.compare(a.lemma, b.lemma) || (a.id < b.id ? -1 : 1))
        .map((r) => ({ lemma: r.lemma, slug: slugOf(r.id), homograph: r.homograph }));
}

/** The other words spelt exactly like `lemma`, by homograph number, each with a short meaning. */
export function sameSpelling(
    lemma: string,
    id: string,
): { lemma: string; slug: string; homograph: number | null; meaning: string }[] {
    const rows = db()
        .select({ id: entries.id, lemma: entries.lemma, homograph: entries.homograph })
        .from(entries)
        .where(and(eq(entries.search_key, searchKey(lemma)), eq(entries.lemma, lemma)))
        .orderBy(asc(entries.homograph), asc(entries.id))
        .all()
        .filter((r) => r.id !== id);
    const meaning = meanings(rows.map((r) => r.id));
    return rows.map((r) => ({
        lemma: r.lemma,
        slug: slugOf(r.id),
        homograph: r.homograph,
        meaning: meaning.get(r.id) ?? "",
    }));
}

/** Bangla search: exact matches first, then lemmas starting with the query (shortest first). */
export function searchBangla(query: string): SearchRow[] {
    const key = searchKey(query);
    if (key === "") return [];
    const rows = db()
        .select({
            id: entries.id,
            lemma: entries.lemma,
            review_status: entries.review_status,
            homograph: entries.homograph,
        })
        .from(entries)
        .where(and(gte(entries.search_key, key), lt(entries.search_key, `${key}\u{10FFFF}`)))
        .orderBy(
            desc(sql`${entries.search_key} = ${key}`),
            sql`length(${entries.search_key})`,
            asc(entries.search_key),
            asc(entries.id),
        )
        .limit(SEARCH_LIMIT)
        .all();
    const meaning = meanings(rows.map((r) => r.id));
    return rows.map((r) => [
        r.lemma,
        slugOf(r.id),
        meaning.get(r.id) ?? "",
        draft(r.review_status),
        r.homograph ?? 0,
    ]);
}

/**
 * English search over glosses and definitions: every word of the query must appear, the last one
 * as a prefix. Glosses that start with the query ("to" and articles ignored) come first.
 */
export function searchEnglish(query: string): SearchRow[] {
    const words = searchKey(query).match(/[\p{L}\p{N}]+/gu) ?? [];
    if (words.length === 0) return [];
    const match = words.map((w, i) => (i === words.length - 1 ? `"${w}"*` : `"${w}"`)).join(" ");
    // Drizzle has no builder for the FTS5 index, so this one query is written out.
    const rows = db().all<{
        entry_id: string;
        term: string;
        lemma: string;
        review_status: string;
        homograph: number | null;
    }>(sql`SELECT t.entry_id, t.term, e.lemma, e.review_status, e.homograph
        FROM search_en JOIN search_terms t ON t.id = search_en.rowid
        JOIN entries e ON e.id = t.entry_id
        WHERE search_en MATCH ${match} ORDER BY rank LIMIT 200`);
    const phrase = words.join(" ");
    const score = (term: string): number => {
        const t = searchKey(term).replace(/^(to|a|an|the) /u, "");
        if (t === phrase) return 0;
        if (t.startsWith(phrase)) return 1;
        return 2;
    };
    const seen = new Set<string>();
    return rows
        .map((r, i) => ({ r, s: score(r.term), i }))
        .sort((a, b) => a.s - b.s || a.r.term.length - b.r.term.length || a.i - b.i)
        .filter(({ r }) => !seen.has(r.entry_id) && seen.add(r.entry_id) !== undefined)
        .slice(0, SEARCH_LIMIT)
        .map(({ r }) => [
            r.lemma,
            slugOf(r.entry_id),
            clip(r.term),
            draft(r.review_status),
            r.homograph ?? 0,
        ]);
}

/** Short meanings (first sense) of the given entries. */
function meanings(ids: readonly string[]): Map<string, string> {
    const out = new Map<string, string>();
    if (ids.length === 0) return out;
    const first = db()
        .select({
            id: senses.id,
            entry_id: senses.entry_id,
            definition_bn: senses.definition_bn,
            definition_en: senses.definition_en,
        })
        .from(senses)
        .where(and(inArray(senses.entry_id, [...ids]), eq(senses.position, 0)))
        .all();
    const glosses = new Map<string, string[]>();
    const needGlosses = first.filter((r) => r.definition_bn === null && r.definition_en === null);
    if (needGlosses.length > 0) {
        const rows = db()
            .select({ sense_id: sense_glosses.sense_id, text: sense_glosses.text })
            .from(sense_glosses)
            .where(
                inArray(
                    sense_glosses.sense_id,
                    needGlosses.map((r) => r.id),
                ),
            )
            .orderBy(asc(sense_glosses.sense_id), asc(sense_glosses.position))
            .all();
        for (const r of rows) {
            const list = glosses.get(r.sense_id);
            if (list === undefined) glosses.set(r.sense_id, [r.text]);
            else list.push(r.text);
        }
    }
    for (const r of first) {
        const text = r.definition_bn ?? r.definition_en ?? (glosses.get(r.id) ?? []).join(", ");
        out.set(r.entry_id, clip(text));
    }
    return out;
}

function letterSlug(letter: string): string {
    return (letter.codePointAt(0) ?? 0).toString(16).padStart(4, "0");
}

function draft(status: string): 0 | 1 {
    return status === "approved" ? 0 : 1;
}

/** A failure (such as a busy database) waits for the next day; it must not stop the site. */
function cleanUp(db: Connection): void {
    try {
        forgetOldRecords(db);
    } catch (error) {
        logger.write("error", { event: "audit.cleanup_failed" }, error);
    }
}
