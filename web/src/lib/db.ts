import type { Database } from "bun:sqlite";
import { join, resolve } from "node:path";
import { readEntry } from "../../../src/db/entries";
import { openDatabase } from "../../../src/db/open";
import { readSources } from "../../../src/db/sources";
import type { LexicalEntry } from "../../../src/schema/entry";
import type { Source } from "../../../src/schema/source";
import { searchKey } from "../../../src/text/unicode";
import { clip, slugOf } from "./data";

/** One search result: lemma, URL slug, short meaning, and 1 if unreviewed. */
export type SearchRow = [lemma: string, slug: string, meaning: string, draft: 0 | 1];

export type LetterCount = { letter: string; slug: string; count: number };

/** The data directory: `$SHOBDAYON_DATA`, else the repository's `data/` (the site runs from web/). */
export const DATA_DIR = resolve(process.env["SHOBDAYON_DATA"] ?? join(process.cwd(), "..", "data"));
export const DB_PATH = process.env["SHOBDAYON_DB"] ?? join(DATA_DIR, "shobdayon.db");
export const EXPORTS_DIR = join(DATA_DIR, "exports");

const SEARCH_LIMIT = 20;
const collator = new Intl.Collator("bn");
let connection: Database | undefined;
let letterCache: { at: number; letters: LetterCount[] } | undefined;

/**
 * The connection, opened on first use and kept for the life of the server. It writes (accounts,
 * sessions) and applies pending migrations; the busy timeout lets the CLI write at the same time.
 */
export function db(): Database {
    if (connection === undefined) {
        connection = openDatabase(DB_PATH);
        connection.run("PRAGMA busy_timeout = 5000");
    }
    return connection;
}

export function getEntry(id: string): LexicalEntry | null {
    return readEntry(db(), id);
}

/** Lemmas of the given entries (for relation links); missing IDs are left out. */
export function lemmasOf(ids: readonly string[]): Map<string, string> {
    const out = new Map<string, string>();
    const query = db().query<{ lemma: string }, [string]>("SELECT lemma FROM entries WHERE id = ?");
    for (const id of new Set(ids)) {
        const row = query.get(id);
        if (row !== null) out.set(id, row.lemma);
    }
    return out;
}

export function sourcesById(): Map<string, Source> {
    return new Map(readSources(db()).map((s) => [s.id, s]));
}

export function entryTotal(): number {
    return db().query<{ n: number }, []>("SELECT count(*) AS n FROM entries").get()?.n ?? 0;
}

/** A different entry each day, so the home page shows something real. */
export function wordOfTheDay(): { lemma: string; slug: string; meaning: string } | null {
    const total = entryTotal();
    if (total === 0) return null;
    const row = db()
        .query<{ id: string }, [number]>("SELECT id FROM entries ORDER BY id LIMIT 1 OFFSET ?")
        .get(Math.floor(Date.now() / 86_400_000) % total);
    if (row === null) return null;
    const lemma = lemmasOf([row.id]).get(row.id) ?? "";
    return { lemma, slug: slugOf(row.id), meaning: meanings([row.id]).get(row.id) ?? "" };
}

/** Bengali first letters with their word counts, in Bangla alphabetical order. Cached a minute. */
export function letters(): LetterCount[] {
    if (letterCache !== undefined && Date.now() - letterCache.at < 60_000) {
        return letterCache.letters;
    }
    const rows = db()
        .query<{ letter: string; n: number }, []>(
            "SELECT substr(lemma, 1, 1) AS letter, count(*) AS n FROM entries GROUP BY letter",
        )
        .all();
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
export function wordsStartingWith(letter: string): { lemma: string; slug: string }[] {
    return db()
        .query<{ id: string; lemma: string }, [string]>(
            "SELECT id, lemma FROM entries WHERE substr(lemma, 1, 1) = ?",
        )
        .all(letter)
        .sort((a, b) => collator.compare(a.lemma, b.lemma) || (a.id < b.id ? -1 : 1))
        .map((r) => ({ lemma: r.lemma, slug: slugOf(r.id) }));
}

/** Bangla search: exact matches first, then lemmas starting with the query (shortest first). */
export function searchBangla(query: string): SearchRow[] {
    const key = searchKey(query);
    if (key === "") return [];
    const rows = db()
        .query<{ id: string; lemma: string; review_status: string }, [string, string]>(
            `SELECT id, lemma, review_status FROM entries
             WHERE search_key >= ?1 AND search_key < ?2
             ORDER BY search_key = ?1 DESC, length(search_key), search_key, id
             LIMIT ${SEARCH_LIMIT}`,
        )
        .all(key, `${key}\u{10FFFF}`);
    const meaning = meanings(rows.map((r) => r.id));
    return rows.map((r) => [
        r.lemma,
        slugOf(r.id),
        meaning.get(r.id) ?? "",
        draft(r.review_status),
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
    const rows = db()
        .query<{ entry_id: string; term: string; lemma: string; review_status: string }, [string]>(
            `SELECT t.entry_id, t.term, e.lemma, e.review_status
             FROM search_en JOIN search_terms t ON t.id = search_en.rowid
             JOIN entries e ON e.id = t.entry_id
             WHERE search_en MATCH ? ORDER BY rank LIMIT 200`,
        )
        .all(match);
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
        .map(({ r }) => [r.lemma, slugOf(r.entry_id), clip(r.term), draft(r.review_status)]);
}

// Private helpers

/** Short meanings (first sense) of the given entries. */
function meanings(ids: readonly string[]): Map<string, string> {
    const query = db().query<
        { definition_bn: string | null; definition_en: string | null; glosses: string | null },
        [string]
    >(
        `SELECT s.definition_bn, s.definition_en,
            (SELECT group_concat(text, ', ') FROM
                (SELECT text FROM sense_glosses g WHERE g.sense_id = s.id ORDER BY position)) AS glosses
         FROM senses s WHERE s.entry_id = ? AND s.position = 0`,
    );
    const out = new Map<string, string>();
    for (const id of ids) {
        const r = query.get(id);
        if (r !== null) out.set(id, clip(r.definition_bn ?? r.definition_en ?? r.glosses ?? ""));
    }
    return out;
}

function letterSlug(letter: string): string {
    return (letter.codePointAt(0) ?? 0).toString(16).padStart(4, "0");
}

function draft(status: string): 0 | 1 {
    return status === "approved" ? 0 : 1;
}
