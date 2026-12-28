import { and, asc, desc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import type { Db } from "../../../src/db/open";
import { entries, forms, search_keys } from "../../../src/db/schema";
import { indexReady } from "../../../src/db/search-index";
import { deletions, editScore, pluralBase, suggestible, undouble } from "../../../src/search/rules";
import { searchKey } from "../../../src/text/unicode";
import { slugOf } from "./data";
import { meanings, type SearchRow, searchBangla, searchEnglish } from "./db";

export type Reason =
    | "exact"
    | "prefix"
    | "form"
    | "base"
    | "spelling"
    | "english"
    | "latin"
    | "alias"
    | "latinPrefix";
export type Result = {
    lemma: string;
    slug: string;
    meaning: string;
    draft: boolean;
    homograph: number;
    reasons: Reason[];
    matchedForm?: string;
    formType?: string;
};
export type Group = {
    kind: "bangla" | "base" | "spelling" | "english" | "banglish";
    results: Result[];
};
type Candidate = { id: string; reason: Reason; matchedForm?: string; formType?: string };

const LIMIT = 20;
const MAX_CANDIDATES = 200;

/** The public box opts into groups. Keep the tag editor and existing callers on tuples. */
export function searchResponse(db: Db, params: URLSearchParams): Group[] | SearchRow[] {
    const query = (params.get("q") ?? "").slice(0, 100).replace(/[\uD800-\uDBFF]$/u, "");
    const latin = /[a-z]/iu.test(query);
    if (params.get("v") !== "2") return latin ? searchEnglish(query, db) : searchBangla(query, db);
    const key = searchKey(query);
    if (!key) return [];
    const ready = indexReady(db);
    if (latin) {
        const english = searchEnglish(query, db).map((row) => fromRow(row, "english"));
        const roman = ready && /^[a-z]{2,40}$/u.test(key) ? banglish(db, key) : [];
        return combine(key, english, roman);
    }
    if (!ready) {
        const rows = searchBangla(query, db).map((row) =>
            fromRow(row, searchKey(row[0]) === key ? "exact" : "prefix"),
        );
        return rows.length ? [{ kind: "bangla", results: rows }] : [];
    }
    return bangla(db, key, query.trim().normalize("NFC"));
}

function fromRow([lemma, slug, meaning, draft, homograph]: SearchRow, reason: Reason): Result {
    return { lemma, slug, meaning, draft: !!draft, homograph, reasons: [reason] };
}

// Preserve rank while reading the definitions only for the chosen entries.
function hydrate(db: Db, candidates: Candidate[]): Result[] {
    const ids = [...new Set(candidates.map((r) => r.id))].slice(0, LIMIT);
    if (!ids.length) return [];
    const words = db
        .select({
            id: entries.id,
            lemma: entries.lemma,
            draft: entries.review_status,
            homograph: entries.homograph,
        })
        .from(entries)
        .where(inArray(entries.id, ids))
        .all();
    const gloss = meanings(ids, db);
    const out: Result[] = [];
    for (const id of ids) {
        const word = words.find((w) => w.id === id);
        const candidate = candidates.find((c) => c.id === id);
        if (!word || !candidate) continue;
        const { reason, id: _, ...extra } = candidate;
        out.push({
            lemma: word.lemma,
            slug: slugOf(id),
            meaning: gloss.get(id) ?? "",
            draft: word.draft !== "approved",
            homograph: word.homograph ?? 0,
            reasons: [reason],
            ...extra,
        });
    }
    return out;
}

function bangla(db: Db, key: string, written: string): Group[] {
    const direct: Candidate[] = db
        .select({ id: entries.id })
        .from(entries)
        .where(eq(entries.search_key, key))
        .orderBy(desc(eq(entries.lemma, written)), asc(entries.id))
        .limit(LIMIT)
        .all()
        .map((row) => ({ ...row, reason: "exact" }));
    // Multiple analyses of the same form must not consume the result budget.
    const matches = db
        .select({ id: forms.entry_id, matchedForm: forms.text, formType: forms.type })
        .from(forms)
        .where(or(eq(forms.text, key), eq(forms.normalized, key)))
        .orderBy(asc(forms.entry_id), desc(eq(forms.text, written)), asc(forms.position))
        .all();
    for (const row of matches) direct.push({ ...row, reason: "form" });
    const base = direct.length === 0 ? pluralBase(key) : null;
    const prefixes = db
        .select({ id: entries.id })
        .from(entries)
        .where(and(gt(entries.search_key, key), lt(entries.search_key, `${key}\u{10FFFF}`)))
        .orderBy(sql`length(${entries.search_key})`, asc(entries.search_key), asc(entries.id))
        .limit(LIMIT)
        .all();
    for (const row of prefixes) direct.push({ ...row, reason: "prefix" });
    const results = hydrate(db, direct);
    const groups: Group[] = results.length ? [{ kind: "bangla", results }] : [];
    if (base && results.length < LIMIT) {
        const parents = db
            .select({ id: entries.id })
            .from(entries)
            .where(eq(entries.search_key, base))
            .orderBy(asc(entries.id))
            .limit(LIMIT - results.length)
            .all();
        if (parents.length)
            groups.push({
                kind: "base",
                results: hydrate(
                    db,
                    parents.map((row) => ({ ...row, reason: "base" })),
                ),
            });
    }
    if (!groups.length && suggestible(key)) {
        const suggestions = spellings(db, key);
        if (suggestions.length) groups.push({ kind: "spelling", results: suggestions });
    }
    return groups;
}

function spellings(db: Db, key: string): Result[] {
    const shorter = deletions(key);
    const single = undouble(key);
    if (single !== key) shorter.push(single);
    const cols = { id: entries.id, key: entries.search_key };
    const candidates = db
        .select(cols)
        .from(entries)
        .where(inArray(entries.search_key, shorter))
        .orderBy(asc(entries.search_key), asc(entries.id))
        .limit(MAX_CANDIDATES)
        .all();
    // A deletion hit need not be one edit away. Check the original keys before displaying it.
    const seen = new Set(candidates.map((c) => c.id));
    const hits = db
        .select(cols)
        .from(search_keys)
        .innerJoin(entries, eq(entries.id, search_keys.entry_id))
        .where(and(eq(search_keys.kind, "deletion"), inArray(search_keys.key, [key, ...shorter])))
        .orderBy(asc(search_keys.key), asc(search_keys.entry_id))
        .limit(MAX_CANDIDATES - candidates.length)
        .all();
    for (const hit of hits)
        if (!seen.has(hit.id)) {
            seen.add(hit.id);
            candidates.push(hit);
        }
    const ranked = candidates
        .flatMap((c) => {
            const score = editScore(key, c.key);
            return score === null ? [] : [{ ...c, score }];
        })
        .sort((a, b) => a.score - b.score || compare(a.key, b.key) || compare(a.id, b.id));
    return hydrate(
        db,
        ranked.slice(0, 3).map(({ id }) => ({ id, reason: "spelling" })),
    );
}

function compare(a: string, b: string): number {
    return a === b ? 0 : a < b ? -1 : 1;
}

function banglish(db: Db, key: string): Result[] {
    const candidates: Candidate[] = [];
    for (const kind of ["latin", "alias"] as const) {
        const rows = db
            .select({ id: search_keys.entry_id })
            .from(search_keys)
            .where(and(eq(search_keys.kind, kind), eq(search_keys.key, key)))
            .orderBy(asc(search_keys.entry_id))
            .limit(LIMIT)
            .all();
        for (const { id } of rows) candidates.push({ id, reason: kind });
    }
    if (key.length >= 3 && candidates.length < LIMIT) {
        const prefixes = (["latin", "alias"] as const).flatMap((kind) =>
            db
                .select({ id: search_keys.entry_id, key: search_keys.key })
                .from(search_keys)
                .where(
                    and(
                        eq(search_keys.kind, kind),
                        gt(search_keys.key, key),
                        lt(search_keys.key, `${key}\u{10FFFF}`),
                    ),
                )
                .orderBy(asc(search_keys.key), asc(search_keys.entry_id))
                .limit(LIMIT * 8)
                .all(),
        );
        prefixes.sort(
            (a, b) => a.key.length - b.key.length || compare(a.key, b.key) || compare(a.id, b.id),
        );
        for (const { id } of prefixes) candidates.push({ id, reason: "latinPrefix" });
    }
    return hydrate(db, candidates);
}

function combine(key: string, english: Result[], roman: Result[]): Group[] {
    const exactEnglish = english.some(
        (r) => searchKey(r.meaning).replace(/^(to|a|an|the) /u, "") === key,
    );
    const first: Group = { kind: "english", results: english };
    const second: Group = { kind: "banglish", results: roman };
    const [top, other] =
        !exactEnglish && roman.some((r) => !r.reasons.includes("latinPrefix"))
            ? ([second, first] as const)
            : ([first, second] as const);
    const bySlug = new Map(top.results.map((r) => [r.slug, r]));
    other.results = other.results.filter((r) => {
        const existing = bySlug.get(r.slug);
        if (!existing) return true;
        existing.reasons.push(...r.reasons);
        return false;
    });
    top.results = top.results.slice(0, LIMIT - Math.min(5, other.results.length));
    other.results = other.results.slice(0, LIMIT - top.results.length);
    return [top, other].filter((g) => g.results.length);
}
