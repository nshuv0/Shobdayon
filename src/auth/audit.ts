import { and, count, desc, eq, or, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { Db } from "../db/open";
import { audit_log, users } from "../db/schema";
import { seal, unseal } from "./crypto";

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditInput = {
    action: AuditAction;
    actorId?: number | null;
    targetUserId?: number | null;
    ip?: string | null;
    details?: Record<string, unknown> | null;
};

export type AuditEntry = {
    id: number;
    at: string;
    action: string;
    actorId: number | null;
    actorName: string | null;
    targetUserId: number | null;
    targetName: string | null;
    ip: string | null;
    details: Record<string, unknown> | null;
};

/** Every action the audit log records (a closed list, like finding codes). */
export const AUDIT_ACTIONS = [
    "user.register",
    "user.verify",
    "user.login",
    "user.login_failed",
    "user.logout",
    "user.password_change",
    "user.password_reset",
    "user.role_change",
    "user.suspend",
    "user.block",
    "user.unblock",
    "text.change",
    "text.import",
    "user.delete",
    "entry.remove",
    "entry.restore",
    "entry.revert",
    "proposal.approve",
    "proposal.reject",
    "page.approve",
    "page.reject",
    "page.revert",
    "source.add",
    "source.change",
    "source.delete",
    "term.add",
    "term.change",
] as const;

export function logAudit(db: Db, entry: AuditInput, now = new Date()): void {
    db.insert(audit_log)
        .values({
            at: now.toISOString(),
            actor_id: entry.actorId ?? null,
            action: entry.action,
            target_user_id: entry.targetUserId ?? null,
            ip: entry.ip == null ? null : seal("audit_log.ip", entry.ip),
            details: entry.details == null ? null : storedDetails(entry.action, entry.details),
        })
        .run();
}

/**
 * Entries about accounts hold what people typed (sign-in names, reasons for a suspension), so
 * their details are encrypted, kept as a JSON string; the other actions are about words.
 */
export function hasPrivateDetails(action: string): boolean {
    return action.startsWith("user.");
}

/** Newest first. `userId` matches entries by or about that user. */
export function listAudit(
    db: Db,
    opts: { action?: string; userId?: number; limit: number; offset: number },
): { entries: AuditEntry[]; total: number } {
    const where: (SQL | undefined)[] = [];
    if (opts.action !== undefined) where.push(eq(audit_log.action, opts.action));
    if (opts.userId !== undefined) {
        where.push(
            or(eq(audit_log.actor_id, opts.userId), eq(audit_log.target_user_id, opts.userId)),
        );
    }
    const clause = and(...where);
    const total = db.select({ n: count() }).from(audit_log).where(clause).get()?.n ?? 0;
    const actor = alias(users, "u1");
    const target = alias(users, "u2");
    const rows = db
        .select({
            id: audit_log.id,
            at: audit_log.at,
            action: audit_log.action,
            actor_id: audit_log.actor_id,
            // A deleted account's name is not shown.
            actor_name: sql<
                string | null
            >`CASE WHEN ${actor.deleted_at} IS NULL THEN ${actor.username} END`,
            target_user_id: audit_log.target_user_id,
            target_name: sql<
                string | null
            >`CASE WHEN ${target.deleted_at} IS NULL THEN ${target.username} END`,
            ip: audit_log.ip,
            details: audit_log.details,
        })
        .from(audit_log)
        .leftJoin(actor, eq(actor.id, audit_log.actor_id))
        .leftJoin(target, eq(target.id, audit_log.target_user_id))
        .where(clause)
        .orderBy(desc(audit_log.id))
        .limit(opts.limit)
        .offset(opts.offset)
        .all();
    return {
        total,
        entries: rows.map((r) => ({
            id: r.id,
            at: r.at,
            action: r.action,
            actorId: r.actor_id,
            actorName: r.actor_name,
            targetUserId: r.target_user_id,
            targetName: r.target_name,
            ip: r.ip === null ? null : unseal("audit_log.ip", r.ip),
            details: r.details === null ? null : readDetails(r.action, r.details),
        })),
    };
}

function storedDetails(action: AuditAction, details: Record<string, unknown>): string {
    const json = JSON.stringify(details);
    return hasPrivateDetails(action) ? JSON.stringify(seal("audit_log.details", json)) : json;
}

function readDetails(action: string, stored: string): Record<string, unknown> {
    const json = hasPrivateDetails(action)
        ? unseal("audit_log.details", String(JSON.parse(stored)))
        : stored;
    return JSON.parse(json) as Record<string, unknown>;
}
