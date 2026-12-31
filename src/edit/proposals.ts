import { and, asc, count, desc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { logAudit } from "../auth/audit";
import { can } from "../auth/permissions";
import type { User } from "../auth/users";
import { readEntry } from "../db/entries";
import type { Db } from "../db/open";
import { content_proposals, entries, proposal_comments, proposals, users } from "../db/schema";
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
import { checkLinks } from "./links";
import { reviewRevision } from "./revision";
import type { Comment, Proposal, ProposalStatus } from "./types";

export type SaveResult =
    | { ok: true; proposal: Proposal; findings: Finding[] }
    | { ok: false; findings: Finding[] }
    | {
          ok: false;
          refusal: "stale" | "limit" | "decided" | "unverified" | "summary" | "not-found";
      };

export type ApproveResult =
    | { ok: true; n: number; entryId: string }
    | {
          ok: false;
          reason: "forbidden" | "stale" | "changed" | "invalid" | "not-pending" | "removed";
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
    status: string;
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
export const NOTE_MAX = 500;
export const COMMENT_MAX = 2000;

const author = alias(users, "a");
const reviewer = alias(users, "r");

/** Names are null for deleted accounts, so pages can say "deleted user". */
function proposalRows(db: Db) {
    return db
        .select({
            id: proposals.id,
            entry_id: proposals.entry_id,
            base_n: proposals.base_n,
            json: proposals.json,
            summary: proposals.summary,
            author_id: proposals.author_id,
            status: proposals.status,
            warnings: proposals.warnings,
            created_at: proposals.created_at,
            updated_at: proposals.updated_at,
            reviewer_id: proposals.reviewer_id,
            reviewed_at: proposals.reviewed_at,
            review_note: proposals.review_note,
            author_name: sql<
                string | null
            >`CASE WHEN ${author.deleted_at} IS NULL THEN ${author.username} END`,
            reviewer_name: sql<
                string | null
            >`CASE WHEN ${reviewer.deleted_at} IS NULL THEN ${reviewer.username} END`,
        })
        .from(proposals)
        .innerJoin(author, eq(author.id, proposals.author_id))
        .leftJoin(reviewer, eq(reviewer.id, proposals.reviewer_id));
}

/**
 * Saves a contributor's change for review. Updates the author's open (pending or rejected)
 * proposal for the same word, or the one named by `proposalId`, returning it to pending;
 * otherwise starts a new one. Errors block the save; warnings are kept for the reviewer.
 */
export function saveProposal(
    db: Db,
    deps: EntryDeps,
    author: User,
    input: {
        entryId: string | null;
        baseN: number;
        entry: LexicalEntry;
        summary: string;
        proposalId?: number;
        /** Revision of the author’s open proposal, if this is an editor resubmission. */
        revision?: string;
    },
    now = new Date(),
): SaveResult {
    if (author.emailVerifiedAt === null) return { ok: false, refusal: "unverified" };
    const summary = cleanText(input.summary);
    if (summary === "" || summary.length > SUMMARY_MAX) return { ok: false, refusal: "summary" };

    return db.transaction(
        (): SaveResult => {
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
            const entryId = existing ? existing.entryId : input.entryId;
            const liveN = entryId === null ? 0 : currentVersion(db, entryId);
            // An old form must not restore credits anonymized while it was open.
            if (
                existing &&
                input.revision !== undefined &&
                (existing.status === "pending" || input.proposalId !== undefined)
            ) {
                if (input.revision !== reviewRevision(existing, liveN))
                    return { ok: false, refusal: "stale" };
            } else if (input.baseN !== liveN || input.revision)
                return { ok: false, refusal: "stale" };

            const live = entryId === null ? null : readEntry(db, entryId);
            if (entryId !== null && live === null) return { ok: false, refusal: "not-found" };
            const entry = prepareEntry(db, input.entry, entryId ?? NEW_ENTRY_ID, live, author);
            entry.review = live?.review ?? { status: "draft" };
            const { findings, index } = checkEntryValue(entry.id, entry, deps);
            if (index) findings.push(...checkLinks(db, entry.id, entry));
            if (findings.some((f) => f.severity === "error")) return { ok: false, findings };
            const warnings = findings.length;

            const at = now.toISOString();
            if (existing === null || existing.status !== "pending") {
                if (
                    !can(author.role, "changes.publish") &&
                    pendingCount(db, author.id) >= PENDING_LIMIT
                ) {
                    return { ok: false, refusal: "limit" };
                }
            }
            let id: number;
            if (existing === null) {
                const row = db
                    .insert(proposals)
                    .values({
                        entry_id: entryId,
                        base_n: entryId === null ? null : input.baseN,
                        json: storedJson(entry),
                        summary,
                        author_id: author.id,
                        status: "pending",
                        warnings,
                        created_at: at,
                        updated_at: at,
                    })
                    .returning({ id: proposals.id })
                    .get();
                if (row === undefined) throw new Error("proposal insert returned nothing");
                id = row.id;
            } else {
                id = existing.id;
                db.update(proposals)
                    .set({
                        base_n: entryId === null ? null : input.baseN,
                        json: storedJson(entry),
                        summary,
                        warnings,
                        status: "pending",
                        updated_at: at,
                        reviewer_id: null,
                        reviewed_at: null,
                        review_note: null,
                    })
                    .where(eq(proposals.id, id))
                    .run();
            }
            const proposal = getProposal(db, id);
            if (proposal === null) throw new Error(`proposal ${id} vanished`);
            return { ok: true, proposal, findings };
        },
        { behavior: "immediate" },
    );
}

export function withdrawProposal(db: Db, author: User, id: number, now = new Date()): boolean {
    const r = db
        .update(proposals)
        .set({ status: "withdrawn", updated_at: now.toISOString() })
        .where(
            and(
                eq(proposals.id, id),
                eq(proposals.author_id, author.id),
                eq(proposals.status, "pending"),
            ),
        )
        .returning({ id: proposals.id })
        .all();
    return r.length === 1;
}

/**
 * Publishes a pending proposal, optionally as fixed by the reviewer (`entry`). Refuses with
 * `changed` when the word moved on since the proposal started, unless `confirmChanged`.
 */
export function approveProposal(
    db: Db,
    reviewer: User,
    id: number,
    opts: {
        revision: string;
        entry?: LexicalEntry;
        note: string | null;
        checked: boolean;
        confirmChanged: boolean;
    },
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
        if (opts.revision !== reviewRevision(p, baseN)) return { ok: false, reason: "stale" };
        const source = opts.entry ?? p.entry;
        let entry = renumber(source, source.id, entryId);
        entry = assignItemIds(db, cleanEntry(entry));
        const note = opts.note === null ? "" : cleanText(opts.note).slice(0, NOTE_MAX);
        entry.review = opts.checked
            ? {
                  status: "approved",
                  reviewed_by: reviewer.username,
                  reviewed_at: at,
                  ...(note === "" ? {} : { note }),
              }
            : (live?.review ?? { status: "review" });
        const { findings, index } = checkEntryValue(entry.id, entry, deps);
        if (index) findings.push(...checkLinks(db, entry.id, entry));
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
        db.update(proposals)
            .set({
                status: "approved",
                entry_id: entryId,
                json: storedJson(entry),
                reviewer_id: reviewer.id,
                reviewed_at: at,
                review_note: note === "" ? null : note,
                updated_at: at,
            })
            .where(eq(proposals.id, p.id))
            .run();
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
    });
}

/** Turns a pending proposal down. The note is required; the author may edit and resubmit. */
export function rejectProposal(
    db: Db,
    reviewer: User,
    id: number,
    note: string,
    revision: string,
    now = new Date(),
): boolean {
    const text = cleanText(note).slice(0, NOTE_MAX);
    if (!can(reviewer.role, "changes.review") || text === "") return false;
    return db.transaction((): boolean => {
        const p = getProposal(db, id);
        if (
            !p ||
            revision !== reviewRevision(p, p.entryId === null ? 0 : currentVersion(db, p.entryId))
        )
            return false;
        const at = now.toISOString();
        const r = db
            .update(proposals)
            .set({
                status: "rejected",
                reviewer_id: reviewer.id,
                reviewed_at: at,
                review_note: text,
                updated_at: at,
            })
            .where(and(eq(proposals.id, id), eq(proposals.status, "pending")))
            .returning({ id: proposals.id })
            .all();
        if (r.length !== 1) return false;
        logAudit(
            db,
            {
                action: "proposal.reject",
                actorId: reviewer.id,
                targetUserId: p.authorId,
                details: { proposalId: id, entryId: p.entryId },
            },
            now,
        );
        return true;
    });
}

/** Withdraws every pending proposal for a word or by a person, with a note. */
export function withdrawAll(
    db: Db,
    where: { entryId: string } | { authorId: number },
    note: string,
    now = new Date(),
): void {
    const match =
        "entryId" in where
            ? eq(proposals.entry_id, where.entryId)
            : eq(proposals.author_id, where.authorId);
    db.update(proposals)
        .set({ status: "withdrawn", review_note: note, updated_at: now.toISOString() })
        .where(and(match, eq(proposals.status, "pending")))
        .run();
}

export function getProposal(db: Db, id: number): Proposal | null {
    const row = proposalRows(db).where(eq(proposals.id, id)).get();
    return row === undefined ? null : toProposal(row);
}

/** The person's pending proposal for a word, if any. */
export function pendingProposalFor(db: Db, authorId: number, entryId: string): Proposal | null {
    const row = proposalRows(db)
        .where(
            and(
                eq(proposals.author_id, authorId),
                eq(proposals.entry_id, entryId),
                eq(proposals.status, "pending"),
            ),
        )
        .get();
    return row === undefined ? null : toProposal(row);
}

/** Whether the word changed after the proposal started from it. */
export function isChanged(db: Db, p: Proposal | null): boolean {
    if (p === null || p.entryId === null || p.baseN === null) return false;
    return currentVersion(db, p.entryId) !== p.baseN;
}

/**
 * The word as the proposal's author saw it: its starting version, or with no history then, the
 * baseline stored before the first change (or the live word if nothing changed since). Null for
 * a new word.
 */
export function proposalBase(db: Db, p: Proposal): LexicalEntry | null {
    if (p.entryId === null || p.baseN === null) return null;
    if (p.baseN > 0) return getVersion(db, p.entryId, p.baseN)?.entry ?? null;
    const first = getVersion(db, p.entryId, 1);
    return first?.kind === "baseline" ? first.entry : readEntry(db, p.entryId);
}

/** Pending proposals oldest first; others newest first. */
export function listProposals(
    db: Db,
    opts: {
        status?: ProposalStatus;
        authorId?: number;
        entryId?: string;
        limit: number;
        offset: number;
    },
): { proposals: Proposal[]; total: number } {
    const where: (SQL | undefined)[] = [];
    if (opts.status !== undefined) where.push(eq(proposals.status, opts.status));
    if (opts.authorId !== undefined) where.push(eq(proposals.author_id, opts.authorId));
    if (opts.entryId !== undefined) where.push(eq(proposals.entry_id, opts.entryId));
    const clause = and(...where);
    const order =
        opts.status === "pending"
            ? [asc(proposals.created_at), asc(proposals.id)]
            : [desc(proposals.updated_at), desc(proposals.id)];
    const rows = proposalRows(db)
        .where(clause)
        .orderBy(...order)
        .limit(opts.limit)
        .offset(opts.offset)
        .all();
    const total = db.select({ n: count() }).from(proposals).where(clause).get()?.n ?? 0;
    return { proposals: rows.map(toProposal), total };
}

/** Its author and reviewers may read a proposal and its comments. */
export function canSeeProposal(user: User | null, p: Proposal | null): boolean {
    if (user === null || p === null) return false;
    return user.id === p.authorId || can(user.role, "changes.review");
}

export function addComment(
    db: Db,
    author: User,
    proposalId: number,
    body: string,
    now = new Date(),
): boolean {
    // Counted as the browser's maxlength does: before NFC, which makes some letters longer.
    const typed = body.trim().replace(/\r\n?/gu, "\n");
    if (typed.length > COMMENT_MAX) return false;
    const text = cleanText(typed);
    if (text === "" || author.emailVerifiedAt === null) return false;
    if (!canSeeProposal(author, getProposal(db, proposalId))) return false;
    db.insert(proposal_comments)
        .values({
            proposal_id: proposalId,
            author_id: author.id,
            at: now.toISOString(),
            body: text,
        })
        .run();
    return true;
}

/** Oldest first. */
export function listComments(db: Db, proposalId: number): Comment[] {
    return db
        .select({
            id: proposal_comments.id,
            author_id: proposal_comments.author_id,
            at: proposal_comments.at,
            body: proposal_comments.body,
            author_name: sql<
                string | null
            >`CASE WHEN ${users.deleted_at} IS NULL THEN ${users.username} END`,
        })
        .from(proposal_comments)
        .innerJoin(users, eq(users.id, proposal_comments.author_id))
        .where(eq(proposal_comments.proposal_id, proposalId))
        .orderBy(asc(proposal_comments.at), asc(proposal_comments.id))
        .all()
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
    db: Db,
    opts: { letter?: string; withProposal?: boolean; limit: number; offset: number },
): { rows: UncheckedRow[]; total: number } {
    const pending = sql<number>`(${db
        .select({ n: count() })
        .from(proposals)
        .where(and(eq(proposals.entry_id, entries.id), eq(proposals.status, "pending")))})`;
    const clause = and(
        inArray(entries.review_status, ["draft", "review"]),
        opts.letter === undefined
            ? undefined
            : sql`substr(${entries.lemma}, 1, 1) = ${opts.letter}`,
        opts.withProposal === true ? sql`${pending} > 0` : undefined,
    );
    const rows = db
        .select({
            id: entries.id,
            lemma: entries.lemma,
            status: entries.review_status,
            proposals: pending,
        })
        .from(entries)
        .where(clause)
        .orderBy(sql`${entries.review_status} = 'draft'`, asc(entries.search_key), asc(entries.id))
        .limit(opts.limit)
        .offset(opts.offset)
        .all();
    const total = db.select({ n: count() }).from(entries).where(clause).get()?.n ?? 0;
    return { rows: rows.map((r) => ({ ...r, status: r.status as UncheckedRow["status"] })), total };
}

/** What waits for reviewers: changes to words, changes to site pages, and unchecked words. */
export function queueCounts(db: Db): { proposals: number; pages: number; unchecked: number } {
    const pending =
        db.select({ n: count() }).from(proposals).where(eq(proposals.status, "pending")).get()?.n ??
        0;
    const pages =
        db
            .select({ n: count() })
            .from(content_proposals)
            .where(eq(content_proposals.status, "pending"))
            .get()?.n ?? 0;
    const unchecked =
        db
            .select({ n: count() })
            .from(entries)
            .where(inArray(entries.review_status, ["draft", "review"]))
            .get()?.n ?? 0;
    return { proposals: pending, pages, unchecked };
}

/**
 * NFC throughout (outside `extensions`), with the editor's restrictions applied: the ID is the
 * word's, items without an ID get one, and only reviewers set `editorial_note`. Callers set
 * `review`.
 */
export function prepareEntry(
    db: Db,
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

function openProposalFor(db: Db, authorId: number, entryId: string): Proposal | null {
    const row = proposalRows(db)
        .where(
            and(
                eq(proposals.author_id, authorId),
                eq(proposals.entry_id, entryId),
                inArray(proposals.status, ["pending", "rejected"]),
            ),
        )
        .orderBy(sql`${proposals.status} = 'rejected'`, desc(proposals.updated_at))
        .limit(1)
        .get();
    return row === undefined ? null : toProposal(row);
}

function pendingCount(db: Db, authorId: number): number {
    return (
        db
            .select({ n: count() })
            .from(proposals)
            .where(and(eq(proposals.author_id, authorId), eq(proposals.status, "pending")))
            .get()?.n ?? 0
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
        status: row.status as ProposalStatus,
        warnings: row.warnings,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        reviewerId: row.reviewer_id,
        reviewerName: row.reviewer_name,
        reviewedAt: row.reviewed_at,
        reviewNote: row.review_note,
    };
}
