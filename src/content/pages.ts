import { and, count, desc, eq, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { logAudit } from "../auth/audit";
import { can } from "../auth/permissions";
import type { User } from "../auth/users";
import type { Db } from "../db/open";
import { content_pages, content_proposals, content_versions, users } from "../db/schema";
import { reviewRevision } from "../edit/revision";
import { type Doc, emptyDoc, isBlank, parseDocJson } from "./doc";

export type PageState = { doc: Doc; n: number; updatedAt: string | null };

export type PageVersion = {
    page: string;
    n: number;
    doc: Doc;
    at: string;
    authorId: number | null;
    authorName: string | null;
    reviewerId: number | null;
    reviewerName: string | null;
    kind: "edit" | "proposal" | "revert";
    reason: string | null;
};

export type PageProposalStatus = "pending" | "approved" | "rejected" | "withdrawn";

export type PageProposal = {
    id: number;
    page: string;
    baseN: number;
    doc: Doc;
    summary: string;
    authorId: number;
    authorName: string | null;
    status: PageProposalStatus;
    createdAt: string;
    updatedAt: string;
    reviewerName: string | null;
    reviewedAt: string | null;
    reviewNote: string | null;
};

export type PageRefusal =
    | "forbidden"
    | "unverified"
    | "stale"
    | "changed"
    | "summary"
    | "invalid"
    | "reason"
    | "not-found"
    | "not-pending";

export type PageResult = { ok: true; n: number } | { ok: false; reason: PageRefusal };

export const PAGE_KEYS = ["language"] as const;
export type PageKey = (typeof PAGE_KEYS)[number];

export const SUMMARY_MAX = 200;
const NOTE_MAX = 500;

const author = alias(users, "a");
const reviewer = alias(users, "r");

export function isPageKey(value: string): value is PageKey {
    return (PAGE_KEYS as readonly string[]).includes(value);
}

/** The page as it is now; an empty document at version 0 when nobody has written it yet. */
export function readPage(db: Db, key: string): PageState {
    const row = db.select().from(content_pages).where(eq(content_pages.key, key)).get();
    if (row === undefined) return { doc: emptyDoc(), n: 0, updatedAt: null };
    return { doc: parseDocJson(row.doc) ?? emptyDoc(), n: row.n, updatedAt: row.updated_at };
}

/** A direct edit by someone whose changes go live at once (trusted and above). */
export function publishPage(
    db: Db,
    editor: User,
    key: PageKey,
    input: { baseN: number; doc: Doc; summary: string },
    now = new Date(),
): PageResult {
    if (!can(editor.role, "changes.publish")) return { ok: false, reason: "forbidden" };
    if (editor.emailVerifiedAt === null) return { ok: false, reason: "unverified" };
    const summary = clean(input.summary);
    if (summary === "" || summary.length > SUMMARY_MAX) return { ok: false, reason: "summary" };
    if (isBlank(input.doc)) return { ok: false, reason: "invalid" };
    return db.transaction((): PageResult => {
        if (readPage(db, key).n !== input.baseN) return { ok: false, reason: "stale" };
        const n = writeVersion(db, key, input.doc, {
            kind: "edit",
            authorId: editor.id,
            reviewerId: null,
            reason: summary,
            at: now.toISOString(),
        });
        return { ok: true, n };
    });
}

/** A contributor's suggestion, kept until a reviewer decides. One open suggestion per person. */
export function proposePage(
    db: Db,
    user: User,
    key: PageKey,
    input: { baseN: number; doc: Doc; summary: string },
    now = new Date(),
): { ok: true; proposal: PageProposal } | { ok: false; reason: PageRefusal } {
    if (!can(user.role, "changes.suggest")) return { ok: false, reason: "forbidden" };
    if (user.emailVerifiedAt === null) return { ok: false, reason: "unverified" };
    const summary = clean(input.summary);
    if (summary === "" || summary.length > SUMMARY_MAX) return { ok: false, reason: "summary" };
    if (isBlank(input.doc)) return { ok: false, reason: "invalid" };
    const at = now.toISOString();
    const doc = JSON.stringify(input.doc);
    const id = db.transaction((): number => {
        const open = db
            .select({ id: content_proposals.id })
            .from(content_proposals)
            .where(
                and(
                    eq(content_proposals.author_id, user.id),
                    eq(content_proposals.page, key),
                    eq(content_proposals.status, "pending"),
                ),
            )
            .get();
        if (open !== undefined) {
            db.update(content_proposals)
                .set({ doc, summary, base_n: input.baseN, updated_at: at })
                .where(eq(content_proposals.id, open.id))
                .run();
            return open.id;
        }
        return db
            .insert(content_proposals)
            .values({
                page: key,
                base_n: input.baseN,
                doc,
                summary,
                author_id: user.id,
                status: "pending",
                created_at: at,
                updated_at: at,
            })
            .returning({ id: content_proposals.id })
            .get().id;
    });
    const proposal = getProposal(db, id);
    if (proposal === null) throw new Error("A proposal just saved was not found.");
    return { ok: true, proposal };
}

/**
 * Approves a suggestion: its text becomes the next version, credited to its author. If the page
 * changed since the suggestion was written, the reviewer must confirm having looked at that.
 */
export function approvePageProposal(
    db: Db,
    actor: User,
    id: number,
    opts: { revision: string; note: string | null; confirmChanged: boolean },
    now = new Date(),
): PageResult {
    if (!can(actor.role, "changes.review")) return { ok: false, reason: "forbidden" };
    return db.transaction((): PageResult => {
        const p = getProposal(db, id);
        if (p === null) return { ok: false, reason: "not-found" };
        if (p.status !== "pending") return { ok: false, reason: "not-pending" };
        const liveN = readPage(db, p.page).n;
        if (opts.revision !== reviewRevision(p, liveN)) return { ok: false, reason: "stale" };
        if (liveN !== p.baseN && !opts.confirmChanged) {
            return { ok: false, reason: "changed" };
        }
        const at = now.toISOString();
        const note = opts.note === null ? null : clean(opts.note).slice(0, NOTE_MAX) || null;
        const n = writeVersion(db, p.page, p.doc, {
            kind: "proposal",
            authorId: p.authorId,
            reviewerId: actor.id,
            reason: p.summary,
            at,
            proposalId: p.id,
        });
        db.update(content_proposals)
            .set({
                status: "approved",
                reviewer_id: actor.id,
                reviewed_at: at,
                review_note: note,
                updated_at: at,
            })
            .where(eq(content_proposals.id, id))
            .run();
        logAudit(
            db,
            { action: "page.approve", actorId: actor.id, details: { page: p.page, n } },
            now,
        );
        return { ok: true, n };
    });
}

export function rejectPageProposal(
    db: Db,
    actor: User,
    id: number,
    note: string,
    revision: string,
    now = new Date(),
): PageResult {
    if (!can(actor.role, "changes.review")) return { ok: false, reason: "forbidden" };
    const cleaned = clean(note).slice(0, NOTE_MAX);
    if (cleaned === "") return { ok: false, reason: "reason" };
    return db.transaction((): PageResult => {
        const p = getProposal(db, id);
        if (p === null) return { ok: false, reason: "not-found" };
        if (p.status !== "pending") return { ok: false, reason: "not-pending" };
        if (revision !== reviewRevision(p, readPage(db, p.page).n))
            return { ok: false, reason: "stale" };
        const at = now.toISOString();
        db.update(content_proposals)
            .set({
                status: "rejected",
                reviewer_id: actor.id,
                reviewed_at: at,
                review_note: cleaned,
                updated_at: at,
            })
            .where(eq(content_proposals.id, id))
            .run();
        logAudit(
            db,
            { action: "page.reject", actorId: actor.id, details: { page: p.page, id } },
            now,
        );
        return { ok: true, n: 0 };
    });
}

/** The author takes back a suggestion that nobody has decided yet. */
export function withdrawPageProposal(db: Db, user: User, id: number, now = new Date()): PageResult {
    const p = getProposal(db, id);
    if (p === null) return { ok: false, reason: "not-found" };
    if (p.authorId !== user.id) return { ok: false, reason: "forbidden" };
    if (p.status !== "pending") return { ok: false, reason: "not-pending" };
    db.update(content_proposals)
        .set({ status: "withdrawn", updated_at: now.toISOString() })
        .where(eq(content_proposals.id, id))
        .run();
    return { ok: true, n: 0 };
}

/** Writes an earlier version's text as a new version (history is never rewound). */
export function revertPage(
    db: Db,
    actor: User,
    key: PageKey,
    input: { toN: number; baseN: number; reason: string },
    now = new Date(),
): PageResult {
    if (!can(actor.role, "changes.review")) return { ok: false, reason: "forbidden" };
    const reason = clean(input.reason).slice(0, SUMMARY_MAX);
    if (reason === "") return { ok: false, reason: "reason" };
    return db.transaction((): PageResult => {
        const target = getVersion(db, key, input.toN);
        if (target === null) return { ok: false, reason: "not-found" };
        if (readPage(db, key).n !== input.baseN) return { ok: false, reason: "stale" };
        const n = writeVersion(db, key, target.doc, {
            kind: "revert",
            authorId: actor.id,
            reviewerId: actor.id,
            reason,
            at: now.toISOString(),
        });
        logAudit(
            db,
            { action: "page.revert", actorId: actor.id, details: { page: key, n, to: input.toN } },
            now,
        );
        return { ok: true, n };
    });
}

/** Newest first. */
export function listPageVersions(
    db: Db,
    key: string,
    opts: { limit: number; offset: number },
): { versions: PageVersion[]; total: number } {
    const where = eq(content_versions.page, key);
    const rows = versionRows(db)
        .where(where)
        .orderBy(desc(content_versions.n))
        .limit(opts.limit)
        .offset(opts.offset)
        .all();
    const total = db.select({ n: count() }).from(content_versions).where(where).get()?.n ?? 0;
    return { versions: rows.map(toVersion), total };
}

export function getVersion(db: Db, key: string, n: number): PageVersion | null {
    const row = versionRows(db)
        .where(and(eq(content_versions.page, key), eq(content_versions.n, n)))
        .get();
    return row === undefined ? null : toVersion(row);
}

export function getProposal(db: Db, id: number): PageProposal | null {
    const row = proposalRows(db).where(eq(content_proposals.id, id)).get();
    return row === undefined ? null : toProposal(row);
}

/** The person's own open suggestion for a page, if any. */
export function pendingProposalFor(db: Db, userId: number, key: string): PageProposal | null {
    const row = proposalRows(db)
        .where(
            and(
                eq(content_proposals.author_id, userId),
                eq(content_proposals.page, key),
                eq(content_proposals.status, "pending"),
            ),
        )
        .get();
    return row === undefined ? null : toProposal(row);
}

/** Newest first. */
export function listPageProposals(
    db: Db,
    opts: { status?: PageProposalStatus; authorId?: number; limit: number; offset: number },
): { proposals: PageProposal[]; total: number } {
    const conditions: SQL[] = [];
    if (opts.status !== undefined) conditions.push(eq(content_proposals.status, opts.status));
    if (opts.authorId !== undefined)
        conditions.push(eq(content_proposals.author_id, opts.authorId));
    const where = and(...conditions);
    const rows = proposalRows(db)
        .where(where)
        .orderBy(desc(content_proposals.created_at))
        .limit(opts.limit)
        .offset(opts.offset)
        .all();
    const total = db.select({ n: count() }).from(content_proposals).where(where).get()?.n ?? 0;
    return { proposals: rows.map(toProposal), total };
}

// #region Helpers
/** Appends a version and makes it the page's current text. */
function writeVersion(
    db: Db,
    key: string,
    doc: Doc,
    v: {
        kind: PageVersion["kind"];
        authorId: number;
        reviewerId: number | null;
        reason: string;
        at: string;
        proposalId?: number;
    },
): number {
    const n = readPage(db, key).n + 1;
    const json = JSON.stringify(doc);
    db.insert(content_versions)
        .values({
            page: key,
            n,
            doc: json,
            at: v.at,
            author_id: v.authorId,
            reviewer_id: v.reviewerId,
            kind: v.kind,
            reason: v.reason,
            proposal_id: v.proposalId ?? null,
        })
        .run();
    db.insert(content_pages)
        .values({ key, doc: json, n, updated_at: v.at })
        .onConflictDoUpdate({ target: content_pages.key, set: { doc: json, n, updated_at: v.at } })
        .run();
    return n;
}

function clean(text: string): string {
    return text.normalize("NFC").trim();
}

function versionRows(db: Db) {
    return db
        .select({
            page: content_versions.page,
            n: content_versions.n,
            doc: content_versions.doc,
            at: content_versions.at,
            author_id: content_versions.author_id,
            author_name: author.username,
            reviewer_id: content_versions.reviewer_id,
            reviewer_name: reviewer.username,
            kind: content_versions.kind,
            reason: content_versions.reason,
            author_deleted: author.deleted_at,
            reviewer_deleted: reviewer.deleted_at,
        })
        .from(content_versions)
        .leftJoin(author, eq(content_versions.author_id, author.id))
        .leftJoin(reviewer, eq(content_versions.reviewer_id, reviewer.id));
}

function toVersion(r: ReturnType<ReturnType<typeof versionRows>["all"]>[number]): PageVersion {
    return {
        page: r.page,
        n: r.n,
        doc: parseDocJson(r.doc) ?? emptyDoc(),
        at: r.at,
        authorId: r.author_id,
        authorName: r.author_deleted === null ? r.author_name : null,
        reviewerId: r.reviewer_id,
        reviewerName: r.reviewer_deleted === null ? r.reviewer_name : null,
        kind: r.kind as PageVersion["kind"],
        reason: r.reason,
    };
}

function proposalRows(db: Db) {
    return db
        .select({
            id: content_proposals.id,
            page: content_proposals.page,
            base_n: content_proposals.base_n,
            doc: content_proposals.doc,
            summary: content_proposals.summary,
            author_id: content_proposals.author_id,
            author_name: author.username,
            author_deleted: author.deleted_at,
            status: content_proposals.status,
            created_at: content_proposals.created_at,
            updated_at: content_proposals.updated_at,
            reviewer_name: reviewer.username,
            reviewed_at: content_proposals.reviewed_at,
            review_note: content_proposals.review_note,
        })
        .from(content_proposals)
        .leftJoin(author, eq(content_proposals.author_id, author.id))
        .leftJoin(reviewer, eq(content_proposals.reviewer_id, reviewer.id));
}

function toProposal(r: ReturnType<ReturnType<typeof proposalRows>["all"]>[number]): PageProposal {
    return {
        id: r.id,
        page: r.page,
        baseN: r.base_n,
        doc: parseDocJson(r.doc) ?? emptyDoc(),
        summary: r.summary,
        authorId: r.author_id,
        authorName: r.author_deleted === null ? r.author_name : null,
        status: r.status as PageProposalStatus,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        reviewerName: r.reviewer_name,
        reviewedAt: r.reviewed_at,
        reviewNote: r.review_note,
    };
}
// #endregion
