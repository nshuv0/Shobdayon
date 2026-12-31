import { logAudit } from "../auth/audit";
import { can } from "../auth/permissions";
import type { User } from "../auth/users";
import { readEntry } from "../db/entries";
import type { Db } from "../db/open";
import type { LexicalEntry } from "../schema/entry";
import type { Finding } from "../validation/types";
import { checkEntryValue, type EntryDeps } from "../validation/validate";
import {
    cleanText,
    commitChange,
    currentVersion,
    getVersion,
    nextEntryId,
    StaleError,
} from "./history";
import { checkLinks } from "./links";
import { NEW_ENTRY_ID, prepareEntry, SUMMARY_MAX, withdrawAll } from "./proposals";

export type PublishResult =
    | { ok: true; n: number; entryId: string }
    | { ok: false; findings: Finding[] }
    | { ok: false; reason: "stale" | "forbidden" | "summary" | "not-found" };

/** Why a remove, restore or revert was refused. */
export type WordRefusal = "relation-target" | "forbidden" | "stale" | "reason" | "not-found";

/**
 * A direct edit by someone whose changes go live at once (trusted and above). `checked` from a
 * reviewer marks the word approved; an edit by anyone else to an approved word sends it back to
 * the queue (`review`).
 */
export function publishEdit(
    db: Db,
    deps: EntryDeps,
    editor: User,
    input: {
        entryId: string | null;
        baseN: number;
        entry: LexicalEntry;
        summary: string;
        checked?: boolean;
    },
    now = new Date(),
): PublishResult {
    if (!can(editor.role, "changes.publish") || editor.emailVerifiedAt === null) {
        return { ok: false, reason: "forbidden" };
    }
    const summary = cleanText(input.summary);
    if (summary === "" || summary.length > SUMMARY_MAX) return { ok: false, reason: "summary" };
    const reviewer = can(editor.role, "changes.review");
    const checked = reviewer && input.checked === true;
    return db.transaction((): PublishResult => {
        const live = input.entryId === null ? null : readEntry(db, input.entryId);
        if (input.entryId !== null && live === null) return { ok: false, reason: "not-found" };
        const entryId = input.entryId ?? nextEntryId(db);
        const entry = prepareEntry(
            db,
            input.entryId === null ? { ...input.entry, id: NEW_ENTRY_ID } : input.entry,
            entryId,
            live,
            editor,
        );
        if (checked) {
            entry.review = {
                status: "approved",
                reviewed_by: editor.username,
                reviewed_at: now.toISOString(),
            };
        } else if (live === null || (live.review.status === "approved" && !reviewer)) {
            entry.review = { status: "review" };
        } else {
            entry.review = live.review;
        }
        const { findings, index } = checkEntryValue(entry.id, entry, deps);
        if (index) findings.push(...checkLinks(db, entry.id, entry));
        if (findings.some((f) => f.severity === "error")) return { ok: false, findings };
        try {
            const n = commitChange(
                db,
                {
                    entryId,
                    baseN: input.baseN,
                    entry,
                    kind: checked ? "check" : "edit",
                    authorId: editor.id,
                    reviewerId: checked ? editor.id : null,
                    reason: summary,
                },
                now,
            );
            return { ok: true, n, entryId };
        } catch (e) {
            if (e instanceof StaleError) return { ok: false, reason: "stale" };
            throw e;
        }
    });
}

/** Removes a live word, keeping it in history, and withdraws its pending proposals. */
export function removeWord(
    db: Db,
    actor: User,
    entryId: string,
    baseN: number,
    reason: string,
    now = new Date(),
): WordRefusal | null {
    return wordAction(db, actor, reason, () => {
        if (readEntry(db, entryId) === null) return "not-found";
        if (checkLinks(db, entryId, null).length) return "relation-target";
        const n = commitChange(
            db,
            {
                entryId,
                baseN,
                entry: null,
                kind: "remove",
                authorId: actor.id,
                reason: reasonText(reason),
            },
            now,
        );
        withdrawAll(db, { entryId }, "word removed", now);
        audit(db, "entry.remove", actor, { entryId, n, reason: reasonText(reason) }, now);
        return null;
    });
}

/** Writes a removed word back as it was when removed. */
export function restoreWord(
    db: Db,
    actor: User,
    entryId: string,
    reason: string,
    now = new Date(),
): WordRefusal | null {
    return wordAction(db, actor, reason, () => {
        if (!isRemoved(db, entryId)) return "not-found";
        const current = currentVersion(db, entryId);
        const last = getVersion(db, entryId, current);
        if (last === null) return "not-found";
        if (checkLinks(db, entryId, last.entry).some((f) => f.severity === "error"))
            return "relation-target";
        const n = commitChange(
            db,
            {
                entryId,
                baseN: current,
                entry: last.entry,
                kind: "restore",
                authorId: actor.id,
                reason: reasonText(reason),
            },
            now,
        );
        audit(db, "entry.restore", actor, { entryId, n, reason: reasonText(reason) }, now);
        return null;
    });
}

/**
 * Writes the content of version `toN` as a new version (history is never rewound). The word's
 * review status stays as it is now: reverting is itself a reviewer's decision.
 */
export function revertWord(
    db: Db,
    actor: User,
    entryId: string,
    toN: number,
    baseN: number,
    reason: string,
    now = new Date(),
): WordRefusal | null {
    return wordAction(db, actor, reason, () => {
        const live = readEntry(db, entryId);
        const target = getVersion(db, entryId, toN);
        if (live === null || target === null) return "not-found";
        const entry = { ...target.entry, review: live.review };
        if (checkLinks(db, entryId, entry).some((f) => f.severity === "error"))
            return "relation-target";
        const n = commitChange(
            db,
            {
                entryId,
                baseN,
                entry,
                kind: "revert",
                authorId: actor.id,
                reason: reasonText(reason),
            },
            now,
        );
        audit(db, "entry.revert", actor, { entryId, n, to: toN, reason: reasonText(reason) }, now);
        return null;
    });
}

/** No live word, and the last version removed it. */
export function isRemoved(db: Db, entryId: string): boolean {
    if (readEntry(db, entryId) !== null) return false;
    const last = getVersion(db, entryId, currentVersion(db, entryId));
    return last?.kind === "remove";
}

/** A reason as stored: like a summary, but cut instead of refused. */
function reasonText(reason: string): string {
    return cleanText(reason).slice(0, SUMMARY_MAX);
}

/** Shared checks and the transaction for remove, restore and revert. */
function wordAction(
    db: Db,
    actor: User,
    reason: string,
    run: () => WordRefusal | null,
): WordRefusal | null {
    if (!can(actor.role, "changes.review")) return "forbidden";
    if (reasonText(reason) === "") return "reason";
    try {
        return db.transaction(run);
    } catch (e) {
        if (e instanceof StaleError) return "stale";
        throw e;
    }
}

function audit(
    db: Db,
    action: "entry.remove" | "entry.restore" | "entry.revert",
    actor: User,
    details: Record<string, unknown>,
    now: Date,
): void {
    logAudit(db, { action, actorId: actor.id, details }, now);
}
