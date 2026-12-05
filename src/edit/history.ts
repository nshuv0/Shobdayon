import type { Database } from "bun:sqlite";
import { deleteEntry, readEntry, writeEntry } from "../db/entries";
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
    kind: VersionKind;
    reason: string | null;
    proposal_id: number | null;
};

/** Names are null for deleted accounts, so pages can say "deleted user". */
const VERSION_SELECT = `
SELECT v.entry_id, v.n, v.json, v.at, v.author_id, v.reviewer_id, v.kind, v.reason, v.proposal_id,
       CASE WHEN a.deleted_at IS NULL THEN a.username END AS author_name,
       CASE WHEN r.deleted_at IS NULL THEN r.username END AS reviewer_name
FROM entry_versions v
LEFT JOIN users a ON a.id = v.author_id
LEFT JOIN users r ON r.id = v.reviewer_id`;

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
export function currentVersion(db: Database, entryId: string): number {
    return (
        db
            .query<{ n: number | null }, [string]>(
                "SELECT max(n) AS n FROM entry_versions WHERE entry_id = ?",
            )
            .get(entryId)?.n ?? 0
    );
}

/**
 * The one way a person changes a live word: checks the starting version, stores the word as it
 * was the first time (`baseline`), writes or removes the live rows and appends the version, all
 * in one transaction. Returns the new version number. Throws {@link StaleError}.
 */
export function commitChange(db: Database, change: Change, now = new Date()): number {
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
    })();
}

/** Appends one version as given. Callers outside this file only use it inside a transaction. */
export function appendVersion(db: Database, v: NewVersion): void {
    db.query(
        "INSERT INTO entry_versions (entry_id, n, json, at, author_id, reviewer_id, kind, reason, proposal_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
        v.entryId,
        v.n,
        storedJson(v.entry),
        v.at,
        v.authorId,
        v.reviewerId,
        v.kind,
        v.reason,
        v.proposalId,
    );
}

/** Newest first. */
export function listVersions(
    db: Database,
    entryId: string,
    opts: { limit: number; offset: number },
): { versions: Version[]; total: number } {
    const rows = db
        .query<VersionRow, [string, number, number]>(
            `${VERSION_SELECT} WHERE v.entry_id = ? ORDER BY v.n DESC LIMIT ? OFFSET ?`,
        )
        .all(entryId, opts.limit, opts.offset);
    const total =
        db
            .query<{ n: number }, [string]>(
                "SELECT count(*) AS n FROM entry_versions WHERE entry_id = ?",
            )
            .get(entryId)?.n ?? 0;
    return { versions: rows.map(toVersion), total };
}

export function getVersion(db: Database, entryId: string, n: number): Version | null {
    const row = db
        .query<VersionRow, [string, number]>(`${VERSION_SELECT} WHERE v.entry_id = ? AND v.n = ?`)
        .get(entryId, n);
    return row === null ? null : toVersion(row);
}

/** Versions a person wrote, newest first. Baselines and imports have no author. */
export function versionsByAuthor(
    db: Database,
    userId: number,
    opts: { limit: number; offset: number },
): { versions: Version[]; total: number } {
    const rows = db
        .query<VersionRow, [number, number, number]>(
            `${VERSION_SELECT} WHERE v.author_id = ? ORDER BY v.at DESC, v.entry_id, v.n DESC LIMIT ? OFFSET ?`,
        )
        .all(userId, opts.limit, opts.offset);
    const total =
        db
            .query<{ n: number }, [number]>(
                "SELECT count(*) AS n FROM entry_versions WHERE author_id = ?",
            )
            .get(userId)?.n ?? 0;
    return { versions: rows.map(toVersion), total };
}

/** The next entry ID: above every number used live, in history or by an import. */
export function nextEntryId(db: Database): string {
    const row = db
        .query<{ n: number | null }, []>(
            `SELECT max(n) AS n FROM (
                SELECT max(CAST(substr(id, 4) AS INTEGER)) AS n FROM entries
                UNION ALL SELECT max(CAST(substr(entry_id, 4) AS INTEGER)) FROM entry_versions
                UNION ALL SELECT max(CAST(substr(entry_id, 4) AS INTEGER)) FROM import_records
            )`,
        )
        .get();
    const next = (row?.n ?? 0) + 1;
    return `bn:${String(next).padStart(6, "0")}`;
}

/**
 * A copy of `entry` where every item with an empty `id` gets the next number above any used for
 * its kind in the entry and in all of its versions, so an item ID is never reused in a word.
 */
export function assignItemIds(db: Database, entry: LexicalEntry): LexicalEntry {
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
    const history = db
        .query<{ json: string }, [string]>("SELECT json FROM entry_versions WHERE entry_id = ?")
        .all(entry.id);
    for (const { json } of history) {
        for (const id of itemIds(JSON.parse(json) as LexicalEntry)) note(id);
    }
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
        kind: row.kind,
        reason: row.reason,
        proposalId: row.proposal_id,
    };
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
