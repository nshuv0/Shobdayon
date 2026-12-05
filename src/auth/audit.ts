import type { Database } from "bun:sqlite";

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
] as const;

export function logAudit(db: Database, entry: AuditInput, now = new Date()): void {
    db.query(
        "INSERT INTO audit_log (at, actor_id, action, target_user_id, ip, details) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(
        now.toISOString(),
        entry.actorId ?? null,
        entry.action,
        entry.targetUserId ?? null,
        entry.ip ?? null,
        entry.details === undefined || entry.details === null
            ? null
            : JSON.stringify(entry.details),
    );
}

/** Newest first. `userId` matches entries by or about that user. */
export function listAudit(
    db: Database,
    opts: { action?: string; userId?: number; limit: number; offset: number },
): { entries: AuditEntry[]; total: number } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts.action !== undefined) {
        where.push("a.action = ?");
        params.push(opts.action);
    }
    if (opts.userId !== undefined) {
        where.push("(a.actor_id = ? OR a.target_user_id = ?)");
        params.push(opts.userId, opts.userId);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const total =
        db
            .query<{ n: number }, (string | number)[]>(
                `SELECT count(*) AS n FROM audit_log a ${clause}`,
            )
            .get(...params)?.n ?? 0;
    const rows = db
        .query<
            {
                id: number;
                at: string;
                action: string;
                actor_id: number | null;
                actor_name: string | null;
                target_user_id: number | null;
                target_name: string | null;
                ip: string | null;
                details: string | null;
            },
            (string | number)[]
        >(
            `SELECT a.id, a.at, a.action, a.actor_id,
                CASE WHEN u1.deleted_at IS NULL THEN u1.username END AS actor_name,
                a.target_user_id,
                CASE WHEN u2.deleted_at IS NULL THEN u2.username END AS target_name,
                a.ip, a.details
             FROM audit_log a
             LEFT JOIN users u1 ON u1.id = a.actor_id
             LEFT JOIN users u2 ON u2.id = a.target_user_id
             ${clause} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
        )
        .all(...params, opts.limit, opts.offset);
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
            ip: r.ip,
            details: r.details === null ? null : (JSON.parse(r.details) as Record<string, unknown>),
        })),
    };
}
