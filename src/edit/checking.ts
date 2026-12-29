import { and, asc, count, desc, eq, exists, inArray, notExists, type SQL, sql } from "drizzle-orm";
import { can } from "../auth/permissions";
import type { User } from "../auth/users";
import { readEntry } from "../db/entries";
import type { Db } from "../db/open";
import { check_skips, entries, proposals, search_uses } from "../db/schema";
import type { LexicalEntry } from "../schema/entry";
import type { EntryDeps } from "../validation/validate";
import { commitChange, currentVersion, getVersion, storedJson } from "./history";
import { type PublishResult, publishEdit } from "./words";

/** The word to check now, how many are left (this one included), and how many were skipped. */
export type CheckQueue = { entryId: string | null; left: number; skipped: number };

/**
 * The next word nobody has checked, for one reviewer. Words someone edited since their last check
 * come first, then the ones the dictionary's own text uses most. Words with a pending suggestion
 * are left out (they are decided in the proposals queue), and so are the ones this person skipped.
 */
export function nextUnchecked(db: Db, userId: number, letter?: string): CheckQueue {
    const skips = db
        .select({ id: check_skips.entry_id })
        .from(check_skips)
        .where(and(eq(check_skips.user_id, userId), eq(check_skips.entry_id, entries.id)));
    const suggestions = db
        .select({ id: proposals.id })
        .from(proposals)
        .where(and(eq(proposals.entry_id, entries.id), eq(proposals.status, "pending")));
    const waiting = and(
        inArray(entries.review_status, ["draft", "review"]),
        letter === undefined ? undefined : sql`substr(${entries.lemma}, 1, 1) = ${letter}`,
        notExists(suggestions),
    );
    const open = and(waiting, notExists(skips));
    const total = (clause: SQL | undefined): number =>
        db.select({ n: count() }).from(entries).where(clause).get()?.n ?? 0;
    const next = db
        .select({ id: entries.id })
        .from(entries)
        .leftJoin(search_uses, eq(search_uses.word, entries.search_key))
        .where(open)
        .orderBy(
            sql`${entries.review_status} = 'draft'`,
            desc(sql`coalesce(${search_uses.uses}, 0)`),
            asc(entries.search_key),
            asc(entries.id),
        )
        .limit(1)
        .get();
    return {
        entryId: next?.id ?? null,
        left: total(open),
        skipped: total(and(waiting, exists(skips))),
    };
}

/** Marks a word checked as it stands. Refused as `stale` when it is no longer version `baseN`. */
export function approveWord(
    db: Db,
    deps: EntryDeps,
    reviewer: User,
    entryId: string,
    baseN: number,
    now = new Date(),
): PublishResult {
    if (!can(reviewer.role, "changes.review")) return { ok: false, reason: "forbidden" };
    const entry = readEntry(db, entryId);
    if (entry === null) return { ok: false, reason: "not-found" };
    const input = { entryId, baseN, entry, summary: "quick check", checked: true };
    return publishEdit(db, deps, reviewer, input, now);
}

/** Whether this person's approval is the word's last version and changed nothing but its status. */
export function canUndoApproval(db: Db, reviewer: User, entryId: string): boolean {
    return approvalBefore(db, reviewer, entryId) !== null;
}

/** Takes back one's own approval, as a new version. False when there is nothing to take back. */
export function undoApproval(db: Db, reviewer: User, entryId: string, now = new Date()): boolean {
    return db.transaction((): boolean => {
        const before = approvalBefore(db, reviewer, entryId);
        if (before === null) return false;
        const change = {
            entryId,
            baseN: currentVersion(db, entryId),
            entry: before,
            kind: "revert" as const,
            authorId: reviewer.id,
            reason: "approval undone",
        };
        commitChange(db, change, now);
        return true;
    });
}

/** Puts a word out of this person's way. False when it does not exist or they may not review. */
export function skipWord(db: Db, reviewer: User, entryId: string): boolean {
    if (!can(reviewer.role, "changes.review") || readEntry(db, entryId) === null) return false;
    db.insert(check_skips)
        .values({ user_id: reviewer.id, entry_id: entryId })
        .onConflictDoNothing()
        .run();
    return true;
}

/** Brings back every word this person skipped. */
export function clearSkips(db: Db, reviewer: User): void {
    db.delete(check_skips).where(eq(check_skips.user_id, reviewer.id)).run();
}

/** The word as it was before this person's approval, or null when that cannot be undone. */
function approvalBefore(db: Db, reviewer: User, entryId: string): LexicalEntry | null {
    if (!can(reviewer.role, "changes.review")) return null;
    const live = readEntry(db, entryId);
    const n = currentVersion(db, entryId);
    const last = getVersion(db, entryId, n);
    const before = getVersion(db, entryId, n - 1)?.entry;
    if (live === null || before === undefined) return null;
    if (last?.kind !== "check" || last.authorId !== reviewer.id) return null;
    const content = (e: LexicalEntry): string => storedJson({ ...e, review: { status: "draft" } });
    return content(before) === content(live) ? before : null;
}
