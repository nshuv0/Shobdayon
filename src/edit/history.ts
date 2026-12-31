import { and, count, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { alias, type SQLiteColumn } from "drizzle-orm/sqlite-core";
import { deleteEntry, readEntry, writeEntry } from "../db/entries";
import type { Db } from "../db/open";
import { entries, entry_versions, import_records, proposals, users } from "../db/schema";
import type { LexicalEntry } from "../schema/entry";
import { canonicalizeEntry } from "../store/canonical";
import type { Version, VersionKind } from "./types";

export type Change = {
    entryId: string;
    /** The version the caller started from: 0 for a word with no history. */
    baseN: number;
    /** The new word, or null to remove it. */
    entry: LexicalEntry | null;
    kind: VersionKind;
    authorId: number | null;
    reviewerId?: number | null;
    reason: string | null;
    proposalId?: number | null;
};

export type NewVersion = {
    entryId: string;
    n: number;
    entry: LexicalEntry;
    kind: VersionKind;
    at: string;
    authorId: number | null;
    reviewerId: number | null;
    reason: string | null;
    proposalId: number | null;
};

type VersionRow = {
    entry_id: string;
    n: number;
    json: string;
    at: string;
    author_id: number | null;
    author_name: string | null;
    reviewer_id: number | null;
    reviewer_name: string | null;
    kind: string;
    reason: string | null;
    proposal_id: number | null;
};

const author = alias(users, "a");
const reviewer = alias(users, "r");

/** Names are null for deleted accounts, so pages can say "deleted user". */
function versionRows(db: Db) {
    return db
        .select({
            entry_id: entry_versions.entry_id,
            n: entry_versions.n,
            json: entry_versions.json,
            at: entry_versions.at,
            author_id: entry_versions.author_id,
            reviewer_id: entry_versions.reviewer_id,
            kind: entry_versions.kind,
            reason: entry_versions.reason,
            proposal_id: entry_versions.proposal_id,
            author_name: sql<
                string | null
            >`CASE WHEN ${author.deleted_at} IS NULL THEN ${author.username} END`,
            reviewer_name: sql<
                string | null
            >`CASE WHEN ${reviewer.deleted_at} IS NULL THEN ${reviewer.username} END`,
        })
        .from(entry_versions)
        .leftJoin(author, eq(author.id, entry_versions.author_id))
        .leftJoin(reviewer, eq(reviewer.id, entry_versions.reviewer_id));
}

/** Prefixes of item IDs inside an entry ID: `s3`, `s3:e2`, `s3:i1`, `f1`, `p1`, `y1`. */
const ITEM_ID = /^(s\d+:[ei]|[sfpy])(\d+)$/u;

/** The word changed after the caller read it; nothing was written. */
export class StaleError extends Error {
    constructor(entryId: string, expected: number, found: number) {
        super(`${entryId} is at version ${found}, not ${expected}.`);
        this.name = "StaleError";
    }
}

/** Highest version number of a word, 0 when it has no history. */
export function currentVersion(db: Db, entryId: string): number {
    return (
        db
            .select({ n: sql<number | null>`max(${entry_versions.n})` })
            .from(entry_versions)
            .where(eq(entry_versions.entry_id, entryId))
            .get()?.n ?? 0
    );
}

/**
 * The one way a person changes a live word: checks the starting version, stores the word as it
 * was the first time (`baseline`), writes or removes the live rows and appends the version, all
 * in one transaction. Returns the new version number. Throws {@link StaleError}.
 */
export function commitChange(db: Db, change: Change, now = new Date()): number {
    return db.transaction((): number => {
        const found = currentVersion(db, change.entryId);
        if (found !== change.baseN) throw new StaleError(change.entryId, change.baseN, found);
        const at = now.toISOString();
        const live = readEntry(db, change.entryId);
        let n = found;
        if (n === 0 && live !== null) {
            n = 1;
            appendVersion(db, {
                entryId: change.entryId,
                n,
                entry: live,
                kind: "baseline",
                at,
                authorId: null,
                reviewerId: null,
                reason: "before first edit",
                proposalId: null,
            });
        }
        let stored: LexicalEntry;
        if (change.entry === null) {
            if (live === null) throw new Error(`${change.entryId} is not a live word.`);
            deleteEntry(db, change.entryId);
            stored = live;
        } else {
            if (change.entry.id !== change.entryId) {
                throw new Error(`Entry ${change.entry.id} does not match ${change.entryId}.`);
            }
            writeEntry(db, change.entry);
            stored = change.entry;
        }
        n += 1;
        appendVersion(db, {
            entryId: change.entryId,
            n,
            entry: stored,
            kind: change.kind,
            at,
            authorId: change.authorId,
            reviewerId: change.reviewerId ?? null,
            reason: change.reason,
            proposalId: change.proposalId ?? null,
        });
        return n;
    });
}

/** Appends one version as given. Callers outside this file only use it inside a transaction. */
export function appendVersion(db: Db, v: NewVersion): void {
    db.insert(entry_versions)
        .values({
            entry_id: v.entryId,
            n: v.n,
            json: storedJson(v.entry),
            at: v.at,
            author_id: v.authorId,
            reviewer_id: v.reviewerId,
            kind: v.kind,
            reason: v.reason,
            proposal_id: v.proposalId,
        })
        .run();
}

/** Newest first. */
export function listVersions(
    db: Db,
    entryId: string,
    opts: { limit: number; offset: number },
): { versions: Version[]; total: number } {
    const rows = versionRows(db)
        .where(eq(entry_versions.entry_id, entryId))
        .orderBy(desc(entry_versions.n))
        .limit(opts.limit)
        .offset(opts.offset)
        .all();
    const total =
        db
            .select({ n: count() })
            .from(entry_versions)
            .where(eq(entry_versions.entry_id, entryId))
            .get()?.n ?? 0;
    return { versions: rows.map(toVersion), total };
}

/**
 * Removed words: the newest version removed the word and nothing brought it back. Most recently
 * removed first; each version is the removal itself (who, when, why).
 */
export function listRemoved(
    db: Db,
    opts: { limit: number; offset: number },
): { versions: Version[]; total: number } {
    const clause = and(
        eq(entry_versions.kind, "remove"),
        sql`${entry_versions.n} = (select max(v2.n) from entry_versions v2 where v2.entry_id = ${entry_versions.entry_id})`,
        sql`not exists (select 1 from entries e where e.id = ${entry_versions.entry_id})`,
    );
    const rows = versionRows(db)
        .where(clause)
        .orderBy(desc(entry_versions.at))
        .limit(opts.limit)
        .offset(opts.offset)
        .all();
    const total = db.select({ n: count() }).from(entry_versions).where(clause).get()?.n ?? 0;
    return { versions: rows.map(toVersion), total };
}

export function getVersion(db: Db, entryId: string, n: number): Version | null {
    const row = versionRows(db)
        .where(and(eq(entry_versions.entry_id, entryId), eq(entry_versions.n, n)))
        .get();
    return row === undefined ? null : toVersion(row);
}

/** Versions a person wrote, newest first. Baselines and imports have no author. */
export function versionsByAuthor(
    db: Db,
    userId: number,
    opts: { limit: number; offset: number },
): { versions: Version[]; total: number } {
    const rows = versionRows(db)
        .where(eq(entry_versions.author_id, userId))
        .orderBy(desc(entry_versions.at), entry_versions.entry_id, desc(entry_versions.n))
        .limit(opts.limit)
        .offset(opts.offset)
        .all();
    const total =
        db
            .select({ n: count() })
            .from(entry_versions)
            .where(eq(entry_versions.author_id, userId))
            .get()?.n ?? 0;
    return { versions: rows.map(toVersion), total };
}

/** The next entry ID: above every number used live, in history or by an import. */
export function nextEntryId(db: Db): string {
    const max = (id: SQLiteColumn) => sql<number | null>`max(CAST(substr(${id}, 4) AS INTEGER))`;
    const live =
        db
            .select({ n: max(entries.id) })
            .from(entries)
            .get()?.n ?? 0;
    const history =
        db
            .select({ n: max(entry_versions.entry_id) })
            .from(entry_versions)
            .get()?.n ?? 0;
    const imported =
        db
            .select({ n: max(import_records.entry_id) })
            .from(import_records)
            .get()?.n ?? 0;
    const next = Math.max(live, history, imported) + 1;
    return `bn:${String(next).padStart(6, "0")}`;
}

/**
 * A copy of `entry` where every item with an empty `id` gets the next number above any used for
 * its kind in the entry and in all of its versions, so an item ID is never reused in a word.
 */
export function assignItemIds(db: Db, entry: LexicalEntry): LexicalEntry {
    const out = structuredClone(entry);
    const used = new Map<string, number>();
    const note = (id: string): void => {
        if (!id.startsWith(`${entry.id}:`)) return;
        const m = ITEM_ID.exec(id.slice(entry.id.length + 1));
        const prefix = m?.[1];
        const num = m?.[2];
        if (prefix === undefined || num === undefined) return;
        used.set(prefix, Math.max(used.get(prefix) ?? 0, Number(num)));
    };
    for (const id of itemIds(out)) note(id);
    // The first edit allocates IDs before commitChange records the baseline.
    const live = readEntry(db, entry.id);
    if (live !== null) for (const id of itemIds(live)) note(id);
    for (const id of reservedItemIds(db, entry.id)) note(id);
    const take = (prefix: string): string => {
        const n = (used.get(prefix) ?? 0) + 1;
        used.set(prefix, n);
        return `${entry.id}:${prefix}${n}`;
    };
    for (const sense of out.senses) {
        if (sense.id === "") sense.id = take("s");
        const local = sense.id.slice(entry.id.length + 1);
        for (const ex of sense.examples) if (ex.id === "") ex.id = take(`${local}:e`);
        for (const im of sense.images) if (im.id === "") im.id = take(`${local}:i`);
    }
    for (const f of out.forms) if (f.id === "") f.id = take("f");
    for (const p of out.pronunciations) if (p.id === "") p.id = take("p");
    for (const y of out.etymologies) if (y.id === "") y.id = take("y");
    return out;
}

/** The JSON stored for a version: canonical key order and NFC, compact, without `$schema`. */
export function storedJson(entry: LexicalEntry): string {
    const { $schema: _, ...rest } = entry;
    return JSON.stringify(JSON.parse(canonicalizeEntry(rest)));
}

/** Trimmed and NFC, keeping ZWJ and ZWNJ. */
export function cleanText(text: string): string {
    return text.trim().normalize("NFC");
}

/** Canonical key order and NFC, as stored. */
export function cleanEntry(entry: LexicalEntry): LexicalEntry {
    return JSON.parse(storedJson(entry)) as LexicalEntry;
}

/** Moves an entry and its item IDs (and relations to itself) from one entry ID to another. */
export function renumber(entry: LexicalEntry, from: string, to: string): LexicalEntry {
    if (from === to) return structuredClone(entry);
    const out = structuredClone(entry);
    out.id = to;
    const move = (id: string): string =>
        id === from ? to : id.startsWith(`${from}:`) ? to + id.slice(from.length) : id;
    for (const item of [
        ...out.forms,
        ...out.pronunciations,
        ...out.senses.flatMap((s) => s.examples),
    ]) {
        if (item.usage?.sense_id) item.usage.sense_id = move(item.usage.sense_id);
        if (item.usage?.form_id) item.usage.form_id = move(item.usage.form_id);
    }
    for (const s of out.senses) {
        s.id = move(s.id);
        for (const e of s.examples) e.id = move(e.id);
        for (const i of s.images) i.id = move(i.id);
        for (const r of s.relations) {
            if ("entry" in r.target) {
                r.target.entry = move(r.target.entry);
                if (r.target.sense !== undefined) r.target.sense = move(r.target.sense);
            }
        }
    }
    for (const f of out.forms) f.id = move(f.id);
    for (const p of out.pronunciations) p.id = move(p.id);
    for (const y of out.etymologies) y.id = move(y.id);
    return out;
}

function toVersion(row: VersionRow): Version {
    return {
        entryId: row.entry_id,
        n: row.n,
        entry: JSON.parse(row.json) as LexicalEntry,
        at: row.at,
        authorId: row.author_id,
        authorName: row.author_name,
        reviewerId: row.reviewer_id,
        reviewerName: row.reviewer_name,
        kind: row.kind as VersionKind,
        reason: row.reason,
        proposalId: row.proposal_id,
    };
}

/** History and proposals that can still go live reserve IDs for editors and importers alike. */
export function* reservedItemIds(db: Db, entryId?: string): Generator<string> {
    const past = db
        .select({ json: entry_versions.json })
        .from(entry_versions)
        .where(entryId === undefined ? undefined : eq(entry_versions.entry_id, entryId));
    const pending = db
        .select({ json: proposals.json })
        .from(proposals)
        .where(
            and(
                inArray(proposals.status, ["pending", "rejected"]),
                entryId === undefined
                    ? isNotNull(proposals.entry_id)
                    : eq(proposals.entry_id, entryId),
            ),
        );
    for (const query of [past, pending]) {
        for (const { json } of query.all()) yield* itemIds(JSON.parse(json) as LexicalEntry);
    }
}

function itemIds(entry: LexicalEntry): string[] {
    return [
        ...entry.senses.flatMap((s) => [
            s.id,
            ...s.examples.map((e) => e.id),
            ...s.images.map((i) => i.id),
        ]),
        ...entry.forms.map((f) => f.id),
        ...entry.pronunciations.map((p) => p.id),
        ...entry.etymologies.map((y) => y.id),
    ];
}
