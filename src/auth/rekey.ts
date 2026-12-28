import { and, eq, isNotNull, isNull, like, notLike, or } from "drizzle-orm";
import type { Connection, Db } from "../db/open";
import { audit_log, users } from "../db/schema";
import { hasPrivateDetails } from "./audit";
import { type KeyRing, keyRing, type SealedColumn, seal, sealedWith, unseal } from "./crypto";
import { emailKey, usernameKey } from "./users";

export type RekeyResult = {
    /** The current key's ID. */
    key: string;
    users: number;
    auditRows: number;
    /** False when another program held the database, so old copies may remain in the file. */
    compacted: boolean;
};

/**
 * Brings every stored account value under the current key, all or nothing: values from before
 * encryption, and those made with an older key. Then rewrites the file, so nothing of the old
 * values stays in its unused space. Does nothing when all is current, unless `compact` is set.
 */
export function rekeyAccounts(
    db: Connection,
    ring: KeyRing = keyRing(),
    opts: { compact?: boolean } = {},
): RekeyResult {
    const result = { key: ring.current, users: 0, auditRows: 0, compacted: true };
    const stale = staleUsers(db, ring).length > 0 || staleAudit(db, ring).length > 0;
    if (stale) {
        // Overwrites the old values in the file instead of only marking their space as free.
        db.$client.run("PRAGMA secure_delete = ON");
        db.transaction(
            (tx) => {
                result.users = rekeyUsers(tx, ring);
                result.auditRows = rekeyAudit(tx, ring);
            },
            { behavior: "immediate" },
        );
    }
    if (stale || opts.compact === true) result.compacted = compact(db);
    return result;
}

function rekeyUsers(db: Db, ring: KeyRing): number {
    const rows = staleUsers(db, ring);
    for (const r of rows) {
        const email = plain("users.email", r.email, ring);
        const hash = plain("users.password_hash", r.password_hash, ring);
        db.update(users)
            .set({
                username_key: usernameKey(r.username, ring),
                email: seal("users.email", email, ring),
                email_key: emailKey(email, ring),
                password_hash: seal("users.password_hash", hash, ring),
            })
            .where(eq(users.id, r.id))
            .run();
    }
    return rows.length;
}

function rekeyAudit(db: Db, ring: KeyRing): number {
    const rows = staleAudit(db, ring);
    for (const r of rows) {
        const ip = r.ip === null ? null : plain("audit_log.ip", r.ip, ring);
        db.update(audit_log)
            .set({
                ip: ip === null ? null : seal("audit_log.ip", ip, ring),
                details:
                    r.details !== null && hasPrivateDetails(r.action)
                        ? rekeyDetails(r.details, ring)
                        : r.details,
            })
            .where(eq(audit_log.id, r.id))
            .run();
    }
    return rows.length;
}

/** Encrypted details are a JSON string; from before encryption they are a JSON object. */
function rekeyDetails(stored: string, ring: KeyRing): string {
    const value: unknown = JSON.parse(stored);
    const json = typeof value === "string" ? unseal("audit_log.details", value, ring) : stored;
    return JSON.stringify(seal("audit_log.details", json, ring));
}

function plain(column: SealedColumn, stored: string, ring: KeyRing): string {
    return sealedWith(stored) === null ? stored : unseal(column, stored, ring);
}

/** Accounts with a value not under the current key; deleted ones hold nothing to encrypt. */
function staleUsers(db: Db, ring: KeyRing) {
    const sealed = `enc:${ring.current}:%`;
    const lookup = `${ring.current}:%`;
    return db
        .select({
            id: users.id,
            username: users.username,
            email: users.email,
            password_hash: users.password_hash,
        })
        .from(users)
        .where(
            and(
                isNull(users.deleted_at),
                or(
                    notLike(users.email, sealed),
                    notLike(users.password_hash, sealed),
                    notLike(users.email_key, lookup),
                    notLike(users.username_key, lookup),
                ),
            ),
        )
        .all();
}

function staleAudit(db: Db, ring: KeyRing) {
    const sealed = `enc:${ring.current}:%`;
    return db
        .select({
            id: audit_log.id,
            action: audit_log.action,
            ip: audit_log.ip,
            details: audit_log.details,
        })
        .from(audit_log)
        .where(
            or(
                and(isNotNull(audit_log.ip), notLike(audit_log.ip, sealed)),
                and(
                    like(audit_log.action, "user.%"),
                    isNotNull(audit_log.details),
                    notLike(audit_log.details, `"${sealed}`),
                ),
            ),
        )
        .all();
}

/** False when another program is using the database; the data itself is already safe by then. */
function compact(db: Connection): boolean {
    try {
        db.$client.run("VACUUM");
        const row = db.$client.query<{ busy: number }, []>("PRAGMA wal_checkpoint(TRUNCATE)").get();
        return row === null || row.busy === 0;
    } catch (error) {
        const code = error instanceof Error && "code" in error ? String(error.code) : "";
        if (code.startsWith("SQLITE_BUSY") || code.startsWith("SQLITE_LOCKED")) return false;
        throw error;
    }
}
