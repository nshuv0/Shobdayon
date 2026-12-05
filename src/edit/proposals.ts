import type { Database } from "bun:sqlite";
import { logAudit } from "../auth/audit";
import { can } from "../auth/permissions";
import type { User } from "../auth/users";
import { readEntry } from "../db/entries";
import type { LexicalEntry } from "../schema/entry";
import type { Finding } from "../validation/types";
import { checkEntryValue, type EntryDeps } from "../validation/validate";
import {
    assignItemIds,
    cleanEntry,
    cleanText,
    commitChange,
    currentVersion,
    getVersion,
    nextEntryId,
    renumber,
    storedJson,
} from "./history";
import type { Comment, Proposal, ProposalStatus } from "./types";

export type SaveResult =
    | { ok: true; proposal: Proposal; findings: Finding[] }
    | { ok: false; findings: Finding[] }
    | { ok: false; refusal: "limit" | "decided" | "unverified" | "summary" | "not-found" };

export type ApproveResult =
    | { ok: true; n: number; entryId: string }
    | {
          ok: false;
          reason: "forbidden" | "changed" | "invalid" | "not-pending" | "removed";
          findings?: Finding[];
      };

export type UncheckedRow = {
    id: string;
    lemma: string;
    status: "draft" | "review";
    proposals: number;
};

type ProposalRow = {
    id: number;
    entry_id: string | null;
    base_n: number | null;
    json: string;
    summary: string;
    author_id: number;
    author_name: string | null;
    status: ProposalStatus;
    warnings: number;
    created_at: string;
    updated_at: string;
    reviewer_id: number | null;
    reviewer_name: string | null;
    reviewed_at: string | null;
    review_note: string | null;
};

/** The ID a new word carries until a maintainer approves it. */
export const NEW_ENTRY_ID = "bn:000000";
/** Pending proposals a contributor may have at once. */
export const PENDING_LIMIT = 20;
export const SUMMARY_MAX = 200;

const PROPOSAL_SELECT = `
SELECT p.id, p.entry_id, p.base_n, p.json, p.summary, p.author_id, p.status, p.warnings,
       p.created_at, p.updated_at, p.reviewer_id, p.reviewed_at, p.review_note,
       CASE WHEN a.deleted_at IS NULL THEN a.username END AS author_name,
       CASE WHEN r.deleted_at IS NULL THEN r.username END AS reviewer_name
FROM proposals p
JOIN users a ON a.id = p.author_id
LEFT JOIN users r ON r.id = p.reviewer_id`;

/**
 * Saves a contributor's change for review. Updates the author's open (pending or rejected)
 * proposal for the same word, or the one named by `proposalId`, returning it to pending;
 * otherwise starts a new one. Errors block the save; warnings are kept for the reviewer.
 */
export function saveProposal(
    db: Database,
    deps: EntryDeps,
    author: User,
    input: {
        entryId: string | null;
        baseN: number;
        entry: LexicalEntry;
        summary: string;
        proposalId?: number;
    },
    now = new Date(),
): SaveResult {
    if (author.emailVerifiedAt === null) return { ok: false, refusal: "unverified" };
    const summary = cleanText(input.summary);
    if (summary === "" || summary.length > SUMMARY_MAX) return { ok: false, refusal: "summary" };

    let existing: Proposal | null = null;
    if (input.proposalId !== undefined) {
        existing = getProposal(db, input.proposalId);
        if (existing === null || existing.authorId !== author.id) {
            return { ok: false, refusal: "not-found" };
        }
        if (existing.status !== "pending" && existing.status !== "rejected") {
            return { ok: false, refusal: "decided" };
        }
    } else if (input.entryId !== null) {
        existing = openProposalFor(db, author.id, input.entryId);
    }
    const entryId = existing?.entryId ?? input.entryId;

    const live = entryId === null ? null : readEntry(db, entryId);
    if (entryId !== null && live === null) return { ok: false, refusal: "not-found" };
    const entry = prepareEntry(db, input.entry, entryId ?? NEW_ENTRY_ID, live, author);
    entry.review = live?.review ?? { status: "draft" };
    const { findings } = checkEntryValue(entry.id, entry, deps);
    if (findings.some((f) => f.severity === "error")) return { ok: false, findings };
    const warnings = findings.length;

    const at = now.toISOString();
    if (existing === null || existing.status !== "pending") {
        if (!can(author.role, "changes.publish") && pendingCount(db, author.id) >= PENDING_LIMIT) {
            return { ok: false, refusal: "limit" };
        }
    }
    let id: number;
    if (existing === null) {
        const row = db
            .query<
                { id: number },
                [string | null, number | null, string, string, number, number, string, string]
            >(
                `INSERT INTO proposals (entry_id, base_n, json, summary, author_id, status, warnings, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?) RETURNING id`,
            )
            .get(
                entryId,
                entryId === null ? null : input.baseN,
                storedJson(entry),
                summary,
                author.id,
                warnings,
                at,
                at,
            );
        if (row === null) throw new Error("proposal insert returned nothing");
        id = row.id;
    } else {
        id = existing.id;
        db.query(
            `UPDATE proposals SET base_n = ?, json = ?, summary = ?, warnings = ?, status = 'pending',
             updated_at = ?, reviewer_id = NULL, reviewed_at = NULL, review_note = NULL WHERE id = ?`,
        ).run(entryId === null ? null : input.baseN, storedJson(entry), summary, warnings, at, id);
    }
    const proposal = getProposal(db, id);
    if (proposal === null) throw new Error(`proposal ${id} vanished`);
    return { ok: true, proposal, findings };
}

export function withdrawProposal(
    db: Database,
    author: User,
    id: number,
    now = new Date(),
): boolean {
    const r = db
        .query(
            "UPDATE proposals SET status = 'withdrawn', updated_at = ? WHERE id = ? AND author_id = ? AND status = 'pending'",
        )
        .run(now.toISOString(), id, author.id);
    return r.changes === 1;
}

/**
 * Publishes a pending proposal, optionally as fixed by the reviewer (`entry`). Refuses with
 * `changed` when the word moved on since the proposal started, unless `confirmChanged`.
 */
export function approveProposal(
    db: Database,
    reviewer: User,
    id: number,
    opts: { entry?: LexicalEntry; note: string | null; checked: boolean; confirmChanged: boolean },
    deps: EntryDeps,
    now = new Date(),
): ApproveResult {
    if (!can(reviewer.role, "changes.review")) return { ok: false, reason: "forbidden" };
    return db.transaction((): ApproveResult => {
        const p = getProposal(db, id);
        if (p === null || p.status !== "pending") return { ok: false, reason: "not-pending" };
        const at = now.toISOString();
        let entryId: string;
        let baseN: number;
        let live: LexicalEntry | null = null;
        if (p.entryId === null) {
            entryId = nextEntryId(db);
            baseN = 0;
        } else {
            entryId = p.entryId;
            live = readEntry(db, entryId);
            if (live === null) return { ok: false, reason: "removed" };
            const current = currentVersion(db, entryId);
            if (current !== p.baseN && !opts.confirmChanged) {
                return { ok: false, reason: "changed" };
            }
            baseN = current;
        }
        const source = opts.entry ?? p.entry;
        let entry = renumber(source, source.id, entryId);
        entry = assignItemIds(db, cleanEntry(entry));
        const note = opts.note === null ? "" : cleanText(opts.note);
        entry.review = opts.checked
            ? {
                  status: "approved",
                  reviewed_by: reviewer.username,
                  reviewed_at: at,
                  ...(note === "" ? {} : { note }),
              }
            : (live?.review ?? { status: "review" });
        const { findings } = checkEntryValue(entry.id, entry, deps);
        if (findings.some((f) => f.severity === "error")) {
            return { ok: false, reason: "invalid", findings };
        }
        const n = commitChange(
            db,
            {
                entryId,
                baseN,
                entry,
                kind: "proposal",
                authorId: p.authorId,
                reviewerId: reviewer.id,
                reason: p.summary,
                proposalId: p.id,
            },
            now,
        );
        db.query(
            `UPDATE proposals SET status = 'approved', entry_id = ?, json = ?, reviewer_id = ?,
             reviewed_at = ?, review_note = ?, updated_at = ? WHERE id = ?`,
        ).run(entryId, storedJson(entry), reviewer.id, at, note === "" ? null : note, at, p.id);
        logAudit(
            db,
            {
                action: "proposal.approve",
                actorId: reviewer.id,
                targetUserId: p.authorId,
                details: { proposalId: p.id, entryId, n },
            },
            now,
        );
        return { ok: true, n, entryId };
    })();
}

/** Turns a pending proposal down. The note is required; the author may edit and resubmit. */
export function rejectProposal(
    db: Database,
    reviewer: User,
    id: number,
    note: string,
    now = new Date(),
): boolean {
    const text = cleanText(note);
    if (!can(reviewer.role, "changes.review") || text === "") return false;
    return db.transaction((): boolean => {
        const at = now.toISOString();
        const r = db
            .query(
                `UPDATE proposals SET status = 'rejected', reviewer_id = ?, reviewed_at = ?,
                 review_note = ?, updated_at = ? WHERE id = ? AND status = 'pending'`,
            )
            .run(reviewer.id, at, text, at, id);
        if (r.changes !== 1) return false;
        const p = getProposal(db, id);
        logAudit(
            db,
            {
                action: "proposal.reject",
                actorId: reviewer.id,
                targetUserId: p?.authorId ?? null,
                details: { proposalId: id, entryId: p?.entryId ?? null },
            },
            now,
        );
        return true;
    })();
}

/** Withdraws every pending proposal for a word or by a person, with a note. */
export function withdrawAll(
    db: Database,
    where: { entryId: string } | { authorId: number },
    note: string,
    now = new Date(),
): void {
    const [column, value] =
        "entryId" in where ? ["entry_id", where.entryId] : ["author_id", where.authorId];
    db.query(
        `UPDATE proposals SET status = 'withdrawn', review_note = ?, updated_at = ?
         WHERE ${column} = ? AND status = 'pending'`,
    ).run(note, now.toISOString(), value);
}

export function getProposal(db: Database, id: number): Proposal | null {
    const row = db.query<ProposalRow, [number]>(`${PROPOSAL_SELECT} WHERE p.id = ?`).get(id);
    return row === null ? null : toProposal(row);
}

/** The person's pending proposal for a word, if any. */
export function pendingProposalFor(
    db: Database,
    authorId: number,
    entryId: string,
): Proposal | null {
    const row = db
        .query<ProposalRow, [number, string]>(
            `${PROPOSAL_SELECT} WHERE p.author_id = ? AND p.entry_id = ? AND p.status = 'pending'`,
        )
        .get(authorId, entryId);
    return row === null ? null : toProposal(row);
}

/** Whether the word changed after the proposal started from it. */
export function isChanged(db: Database, p: Proposal | null): boolean {
    if (p === null || p.entryId === null || p.baseN === null) return false;
    return currentVersion(db, p.entryId) !== p.baseN;
}

/**
 * The word as the proposal's author saw it: its starting version, or with no history then, the
 * baseline stored before the first change (or the live word if nothing changed since). Null for
 * a new word.
 */
export function proposalBase(db: Database, p: Proposal): LexicalEntry | null {
    if (p.entryId === null || p.baseN === null) return null;
    if (p.baseN > 0) return getVersion(db, p.entryId, p.baseN)?.entry ?? null;
    const first = getVersion(db, p.entryId, 1);
    return first?.kind === "baseline" ? first.entry : readEntry(db, p.entryId);
}

/** Pending proposals oldest first; others newest first. */
export function listProposals(
    db: Database,
    opts: {
        status?: ProposalStatus;
        authorId?: number;
        entryId?: string;
        limit: number;
        offset: number;
    },
): { proposals: Proposal[]; total: number } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts.status !== undefined) {
        where.push("p.status = ?");
        params.push(opts.status);
    }
    if (opts.authorId !== undefined) {
        where.push("p.author_id = ?");
        params.push(opts.authorId);
    }
    if (opts.entryId !== undefined) {
        where.push("p.entry_id = ?");
        params.push(opts.entryId);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const order = opts.status === "pending" ? "p.created_at, p.id" : "p.updated_at DESC, p.id DESC";
    const rows = db
        .query<ProposalRow, (string | number)[]>(
            `${PROPOSAL_SELECT} ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`,
        )
        .all(...params, opts.limit, opts.offset);
    const total =
        db
            .query<{ n: number }, (string | number)[]>(
                `SELECT count(*) AS n FROM proposals p ${clause}`,
            )
            .get(...params)?.n ?? 0;
    return { proposals: rows.map(toProposal), total };
}

/** Its author and reviewers may read a proposal and its comments. */
export function canSeeProposal(user: User | null, p: Proposal | null): boolean {
    if (user === null || p === null) return false;
    return user.id === p.authorId || can(user.role, "changes.review");
}

export function addComment(
    db: Database,
    author: User,
    proposalId: number,
    body: string,
    now = new Date(),
): boolean {
    const text = cleanText(body);
    if (text === "" || author.emailVerifiedAt === null) return false;
    if (!canSeeProposal(author, getProposal(db, proposalId))) return false;
    db.query(
        "INSERT INTO proposal_comments (proposal_id, author_id, at, body) VALUES (?, ?, ?, ?)",
    ).run(proposalId, author.id, now.toISOString(), text);
    return true;
}

/** Oldest first. */
export function listComments(db: Database, proposalId: number): Comment[] {
    return db
        .query<
            { id: number; author_id: number; author_name: string | null; at: string; body: string },
            [number]
        >(
            `SELECT c.id, c.author_id, c.at, c.body,
                    CASE WHEN u.deleted_at IS NULL THEN u.username END AS author_name
             FROM proposal_comments c JOIN users u ON u.id = c.author_id
             WHERE c.proposal_id = ? ORDER BY c.at, c.id`,
        )
        .all(proposalId)
        .map((r) => ({
            id: r.id,
            authorId: r.author_id,
            authorName: r.author_name,
            at: r.at,
            body: r.body,
        }));
}

/** Words never checked: `review` before `draft`, then alphabetically by search key. */
export function unchecked(
    db: Database,
    opts: { letter?: string; withProposal?: boolean; limit: number; offset: number },
): { rows: UncheckedRow[]; total: number } {
    const where = ["e.review_status IN ('draft', 'review')"];
    const params: (string | number)[] = [];
    if (opts.letter !== undefined) {
        where.push("substr(e.lemma, 1, 1) = ?");
        params.push(opts.letter);
    }
    const pending =
        "(SELECT count(*) FROM proposals p WHERE p.entry_id = e.id AND p.status = 'pending')";
    if (opts.withProposal === true) where.push(`${pending} > 0`);
    const clause = `WHERE ${where.join(" AND ")}`;
    const rows = db
        .query<UncheckedRow, (string | number)[]>(
            `SELECT e.id, e.lemma, e.review_status AS status, ${pending} AS proposals
             FROM entries e ${clause}
             ORDER BY e.review_status = 'draft', e.search_key, e.id LIMIT ? OFFSET ?`,
        )
        .all(...params, opts.limit, opts.offset);
    const total =
        db
            .query<{ n: number }, (string | number)[]>(
                `SELECT count(*) AS n FROM entries e ${clause}`,
            )
            .get(...params)?.n ?? 0;
    return { rows, total };
}

export function queueCounts(db: Database): { proposals: number; unchecked: number } {
    const row = db
        .query<{ proposals: number; unchecked: number }, []>(
            `SELECT (SELECT count(*) FROM proposals WHERE status = 'pending') AS proposals,
                    (SELECT count(*) FROM entries WHERE review_status IN ('draft', 'review')) AS unchecked`,
        )
        .get();
    return { proposals: row?.proposals ?? 0, unchecked: row?.unchecked ?? 0 };
}

/**
 * NFC throughout (outside `extensions`), with the editor's restrictions applied: the ID is the
 * word's, items without an ID get one, and only reviewers set `editorial_note`. Callers set
 * `review`.
 */
export function prepareEntry(
    db: Database,
    input: LexicalEntry,
    entryId: string,
    live: LexicalEntry | null,
    author: User,
): LexicalEntry {
    const entry = cleanEntry(renumber(input, input.id, entryId));
    if (!can(author.role, "changes.review")) {
        if (live?.editorial_note === undefined) delete entry.editorial_note;
        else entry.editorial_note = live.editorial_note;
    }
    return assignItemIds(db, entry);
}

function openProposalFor(db: Database, authorId: number, entryId: string): Proposal | null {
    const row = db
        .query<ProposalRow, [number, string]>(
            `${PROPOSAL_SELECT} WHERE p.author_id = ? AND p.entry_id = ?
             AND p.status IN ('pending', 'rejected')
             ORDER BY p.status = 'rejected', p.updated_at DESC LIMIT 1`,
        )
        .get(authorId, entryId);
    return row === null ? null : toProposal(row);
}

function pendingCount(db: Database, authorId: number): number {
    return (
        db
            .query<{ n: number }, [number]>(
                "SELECT count(*) AS n FROM proposals WHERE author_id = ? AND status = 'pending'",
            )
            .get(authorId)?.n ?? 0
    );
}

function toProposal(row: ProposalRow): Proposal {
    return {
        id: row.id,
        entryId: row.entry_id,
        baseN: row.base_n,
        entry: JSON.parse(row.json) as LexicalEntry,
        summary: row.summary,
        authorId: row.author_id,
        authorName: row.author_name,
        status: row.status,
        warnings: row.warnings,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        reviewerId: row.reviewer_id,
        reviewerName: row.reviewer_name,
        reviewedAt: row.reviewed_at,
        reviewNote: row.review_note,
    };
}
