import { and, asc, count, desc, eq, isNotNull, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { can } from "../auth/permissions";
import type { User } from "../auth/users";
import type { Db } from "../db/open";
import { entries, report_replies, reports, users } from "../db/schema";

export type ReportType = (typeof REPORT_TYPES)[number];
export type ReportState = "waiting" | "open" | "closed";
export type CloseReason = (typeof CLOSE_REASONS)[number];
export type ReportView = (typeof REPORT_VIEWS)[number];
export type ReportProblem = (typeof REPORT_PROBLEMS)[number];

/** As typed in the form. */
export type ReportInput = {
    type: string;
    title: string;
    body: string;
    url?: string;
    entryId: string | null;
};

export type SaveReportResult =
    | { ok: true; id: number }
    /** No problems listed means the person may not do this. */
    | { ok: false; problems: ReportProblem[] };

export type Report = {
    id: number;
    type: ReportType;
    title: string;
    body: string;
    url: string | null;
    entryId: string | null;
    authorId: number | null;
    /** Null for a visitor or a deleted account; `visitor` tells which. */
    authorName: string | null;
    visitor: boolean;
    state: ReportState;
    closeReason: CloseReason | null;
    closedByName: string | null;
    closedAt: string | null;
    hidden: boolean;
    createdAt: string;
    /** Replies shown to everyone. */
    replies: number;
};

export type Reply = {
    id: number;
    authorName: string | null;
    at: string;
    body: string;
    hidden: boolean;
};

type ReportRow = NonNullable<ReturnType<ReturnType<typeof reportRows>["get"]>>;

export const REPORT_TYPES = ["word", "site", "missing", "idea"] as const;
const COMMON_REASONS = ["not_needed", "duplicate"] as const;
/** Why a report was closed. An author's own closing is `withdrawn`. */
export const CLOSE_REASONS = [
    "fixed",
    "implemented",
    "unconfirmed",
    ...COMMON_REASONS,
    "withdrawn",
] as const;
/** The lists of reports; `waiting` and `hidden` are for maintainers. */
export const REPORT_VIEWS = ["open", "closed", "waiting", "hidden"] as const;
export const REPORT_PROBLEMS = [
    "type",
    "title",
    "titleLong",
    "body",
    "bodyLong",
    "url",
    "word",
    "rate",
] as const;
export const REPORT_URL_MAX = 2048;
export const REPORT_TITLE_MAX = 120;
export const REPORT_BODY_MAX = 4000;

const author = alias(users, "a");
const closer = alias(users, "c");

/** Whether someone may approve, close, hide and see everything. */
export function managesReports(user: User | null): boolean {
    return user !== null && can(user.role, "reports.manage");
}

// #region Changes

/** What is wrong with a report as typed; empty when it can be saved. */
export function checkReport(db: Db, input: ReportInput): ReportProblem[] {
    const problems: ReportProblem[] = [];
    const title = cleanLine(input.title);
    const body = cleanBody(input.body);
    if (!isOneOf(REPORT_TYPES, input.type)) problems.push("type");
    if (!hasWords(title)) problems.push("title");
    else if (title.length > REPORT_TITLE_MAX) problems.push("titleLong");
    if (!hasWords(body)) problems.push("body");
    else if (body.length > REPORT_BODY_MAX) problems.push("bodyLong");
    if (input.url?.trim() && !publicLink(input.url)) problems.push("url");
    if (input.entryId !== null && !entryExists(db, input.entryId)) problems.push("word");
    return problems;
}

/** Saves a report: public at once from an account, waiting for approval from a visitor (null). */
export function createReport(
    db: Db,
    author: User | null,
    input: ReportInput,
    now = new Date(),
): SaveReportResult {
    const problems = checkReport(db, input);
    if (problems.length > 0) return { ok: false, problems };
    const at = now.toISOString();
    const row = db
        .insert(reports)
        .values({
            type: input.type,
            title: cleanLine(input.title),
            body: cleanBody(input.body),
            url: publicLink(input.url),
            entry_id: input.entryId,
            author_id: author?.id ?? null,
            state: author === null ? "waiting" : "open",
            created_at: at,
            updated_at: at,
        })
        .returning({ id: reports.id })
        .get();
    return { ok: true, id: row.id };
}

/** The author changes an open report's type, title, message and link; the word stays. */
export function editReport(
    db: Db,
    user: User,
    id: number,
    input: ReportInput,
    now = new Date(),
): SaveReportResult {
    const report = getReport(db, user, id);
    if (report === null || report.authorId !== user.id || report.state !== "open") {
        return { ok: false, problems: [] };
    }
    const problems = checkReport(db, { ...input, entryId: null });
    if (problems.length > 0) return { ok: false, problems };
    const ok = change(db, id, eq(reports.state, "open"), now, {
        type: input.type,
        title: cleanLine(input.title),
        body: cleanBody(input.body),
        url: publicLink(input.url),
    });
    return ok ? { ok: true, id } : { ok: false, problems: [] };
}

/** Publishes a visitor's report. */
export function approveReport(db: Db, user: User, id: number, now = new Date()): boolean {
    if (!managesReports(user)) return false;
    return change(db, id, eq(reports.state, "waiting"), now, { state: "open" });
}

/** The reasons a maintainer may give for closing a report of this type. */
export function closingReasons(type: ReportType): readonly CloseReason[] {
    return type === "idea" || type === "missing"
        ? ["implemented", ...COMMON_REASONS]
        : ["fixed", "unconfirmed", ...COMMON_REASONS];
}

/** Maintainers close with one of their reasons; an author may only withdraw their own report. */
export function closeReport(
    db: Db,
    user: User,
    id: number,
    reason: string,
    now = new Date(),
): boolean {
    const report = getReport(db, user, id);
    if (report?.state !== "open") return false;
    if (reason === "withdrawn") {
        if (report.authorId !== user.id) return false;
    } else if (!managesReports(user) || !isOneOf(closingReasons(report.type), reason)) {
        return false;
    }
    return change(db, id, and(eq(reports.state, "open"), eq(reports.type, report.type)), now, {
        state: "closed",
        close_reason: reason,
        closed_by: user.id,
        closed_at: now.toISOString(),
    });
}

export function reopenReport(db: Db, user: User, id: number, now = new Date()): boolean {
    if (!managesReports(user)) return false;
    return change(db, id, eq(reports.state, "closed"), now, {
        state: "open",
        close_reason: null,
        closed_by: null,
        closed_at: null,
    });
}

/** Takes a report off the public site, or puts it back in the state it had. */
export function setReportHidden(
    db: Db,
    user: User,
    id: number,
    hidden: boolean,
    now = new Date(),
): boolean {
    if (!managesReports(user)) return false;
    return change(db, id, undefined, now, {
        hidden_by: hidden ? user.id : null,
        hidden_at: hidden ? now.toISOString() : null,
    });
}

export function addReply(
    db: Db,
    user: User,
    reportId: number,
    body: string,
    now = new Date(),
): boolean {
    const text = cleanBody(body);
    if (!hasWords(text) || text.length > REPORT_BODY_MAX) return false;
    if (getReport(db, user, reportId) === null) return false;
    db.insert(report_replies)
        .values({ report_id: reportId, author_id: user.id, at: now.toISOString(), body: text })
        .run();
    return true;
}

export function setReplyHidden(
    db: Db,
    user: User,
    reportId: number,
    replyId: number,
    hidden: boolean,
    now = new Date(),
): boolean {
    if (!managesReports(user)) return false;
    const changed = db
        .update(report_replies)
        .set({
            hidden_by: hidden ? user.id : null,
            hidden_at: hidden ? now.toISOString() : null,
        })
        .where(and(eq(report_replies.id, replyId), eq(report_replies.report_id, reportId)))
        .returning({ id: report_replies.id })
        .all();
    return changed.length === 1;
}
// #endregion

// #region Reading

/** A report, or null when it does not exist or `viewer` may not see it. */
export function getReport(db: Db, viewer: User | null, id: number): Report | null {
    const visible = managesReports(viewer) ? undefined : isPublic();
    const row = reportRows(db)
        .where(and(eq(reports.id, id), visible))
        .get();
    return row === undefined ? null : toReport(row);
}

/** Newest first; visitors' waiting reports oldest first, because someone is waiting. */
export function listReports(
    db: Db,
    viewer: User | null,
    opts: { view: ReportView; type?: ReportType; q?: string; limit: number; offset: number },
): { reports: Report[]; total: number } {
    const privateView = opts.view === "waiting" || opts.view === "hidden";
    if (privateView && !managesReports(viewer)) return { reports: [], total: 0 };
    const q = cleanLine(opts.q ?? "").toLowerCase();
    const has = (column: SQL | typeof reports.title | typeof reports.body) =>
        sql`instr(lower(${column}), ${q}) > 0`;
    const clause = and(
        opts.view === "hidden"
            ? isNotNull(reports.hidden_at)
            : and(eq(reports.state, opts.view), isNull(reports.hidden_at)),
        opts.type === undefined ? undefined : eq(reports.type, opts.type),
        q === "" ? undefined : or(has(reports.title), has(reports.body)),
    );
    const order = opts.view === "waiting" ? asc(reports.id) : desc(reports.id);
    const rows = reportRows(db)
        .where(clause)
        .orderBy(order)
        .limit(opts.limit)
        .offset(opts.offset)
        .all();
    const total = db.select({ n: count() }).from(reports).where(clause).get()?.n ?? 0;
    return { reports: rows.map(toReport), total };
}

/** Oldest first; maintainers also get the hidden ones, marked. */
export function listReplies(db: Db, viewer: User | null, reportId: number): Reply[] {
    if (getReport(db, viewer, reportId) === null) return [];
    return db
        .select({
            id: report_replies.id,
            authorName: nameOf(users),
            at: report_replies.at,
            body: report_replies.body,
            hidden_at: report_replies.hidden_at,
        })
        .from(report_replies)
        .innerJoin(users, eq(users.id, report_replies.author_id))
        .where(
            and(
                eq(report_replies.report_id, reportId),
                managesReports(viewer) ? undefined : isNull(report_replies.hidden_at),
            ),
        )
        .orderBy(asc(report_replies.id))
        .all()
        .map(({ hidden_at, ...r }) => ({ ...r, hidden: hidden_at !== null }));
}

/** The newest public open reports about a word. */
export function openReportsFor(db: Db, entryId: string): { id: number; title: string }[] {
    return db
        .select({ id: reports.id, title: reports.title })
        .from(reports)
        .where(
            and(
                eq(reports.entry_id, entryId),
                eq(reports.state, "open"),
                isNull(reports.hidden_at),
            ),
        )
        .orderBy(desc(reports.id))
        .limit(5)
        .all();
}

/**
 * A report's link as shown: without the scheme, and with letters and digits readable, so a Bangla
 * address is not a row of codes. Everything else stays encoded, because it could disguise the link.
 */
export function linkText(url: string): string {
    return url
        .replace(/^https?:\/\//iu, "")
        .replace(/^([^/]+)\/$/u, "$1")
        .replace(/(?:%[\da-f]{2})+/giu, (codes) => {
            try {
                return Array.from(decodeURIComponent(codes), (c) =>
                    /[\p{L}\p{M}\p{N}\u200c\u200d]/u.test(c) ? c : encodeURIComponent(c),
                ).join("");
            } catch {
                return codes;
            }
        });
}

export function reportCounts(db: Db): Record<ReportState, number> {
    const counts: Record<ReportState, number> = { waiting: 0, open: 0, closed: 0 };
    const rows = db
        .select({ state: reports.state, n: count() })
        .from(reports)
        .where(isNull(reports.hidden_at))
        .groupBy(reports.state)
        .all();
    for (const r of rows) counts[r.state as ReportState] = r.n;
    return counts;
}
// #endregion

function reportRows(db: Db) {
    return db
        .select({
            id: reports.id,
            type: reports.type,
            title: reports.title,
            body: reports.body,
            url: reports.url,
            entry_id: reports.entry_id,
            author_id: reports.author_id,
            author_name: nameOf(author),
            state: reports.state,
            close_reason: reports.close_reason,
            closer_name: nameOf(closer),
            closed_at: reports.closed_at,
            hidden_at: reports.hidden_at,
            created_at: reports.created_at,
            replies: sql<number>`(${db
                .select({ n: count() })
                .from(report_replies)
                .where(
                    and(eq(report_replies.report_id, reports.id), isNull(report_replies.hidden_at)),
                )})`,
        })
        .from(reports)
        .leftJoin(author, eq(author.id, reports.author_id))
        .leftJoin(closer, eq(closer.id, reports.closed_by));
}

function toReport(r: ReportRow): Report {
    return {
        id: r.id,
        type: r.type as ReportType,
        title: r.title,
        body: r.body,
        url: r.url,
        entryId: r.entry_id,
        authorId: r.author_id,
        authorName: r.author_name,
        visitor: r.author_id === null,
        state: r.state as ReportState,
        closeReason: r.close_reason as CloseReason | null,
        closedByName: r.closer_name,
        closedAt: r.closed_at,
        hidden: r.hidden_at !== null,
        createdAt: r.created_at,
        replies: r.replies,
    };
}

/** Null for a deleted account. */
function nameOf(table: typeof users | typeof author | typeof closer) {
    return sql<string | null>`CASE WHEN ${table.deleted_at} IS NULL THEN ${table.username} END`;
}

function isPublic(): SQL | undefined {
    return and(ne(reports.state, "waiting"), isNull(reports.hidden_at));
}

/** Updates one report if it still matches `where`. */
function change(
    db: Db,
    id: number,
    where: SQL | undefined,
    now: Date,
    values: Partial<typeof reports.$inferInsert>,
): boolean {
    const changed = db
        .update(reports)
        .set({ ...values, updated_at: now.toISOString() })
        .where(and(eq(reports.id, id), where))
        .returning({ id: reports.id })
        .all();
    return changed.length === 1;
}

function entryExists(db: Db, id: string): boolean {
    return (
        db.select({ id: entries.id }).from(entries).where(eq(entries.id, id)).get() !== undefined
    );
}

/** NFC, without control and text-direction characters (which can disguise text); ZWNJ stays. */
function cleanBody(text: string): string {
    return text
        .replace(/\r\n?/gu, "\n")
        .replace(/(?![\n\t])\p{Cc}|\p{Bidi_Control}/gu, "")
        .normalize("NFC")
        .trim();
}

/** Optional public reference. Never fetch the submitted URL. */
function publicLink(raw = ""): string | null {
    const value = raw.trim();
    if (
        value.length > REPORT_URL_MAX ||
        !/^https?:\/\/[^/\\]/iu.test(value) ||
        /[\s\p{Cc}\p{Bidi_Control}\\]/u.test(value)
    )
        return null;
    const url = URL.parse(value);
    if (!url || url.username || url.password || url.href.length > REPORT_URL_MAX) return null;
    return url.href;
}

function cleanLine(text: string): string {
    return cleanBody(text).replace(/\s+/gu, " ");
}

function hasWords(text: string): boolean {
    return /[\p{L}\p{N}]/u.test(text);
}

function isOneOf<T extends string>(list: readonly T[], value: string): value is T {
    return (list as readonly string[]).includes(value);
}
