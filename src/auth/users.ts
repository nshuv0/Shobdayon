import type { Database } from "bun:sqlite";
import { searchKey } from "../text/unicode";
import { logAudit } from "./audit";
import { canManageUser, type Refusal, type Role, type Status } from "./permissions";

export type User = {
    id: number;
    username: string;
    email: string;
    role: Role;
    status: Status;
    suspendedUntil: string | null;
    emailVerifiedAt: string | null;
    createdAt: string;
    lastLoginAt: string | null;
    /** Set when the person deleted the account; it then stays blocked with its details erased. */
    deletedAt: string | null;
};

/** Field problems on registration and password changes, as message codes. */
export type FieldError =
    | "username.invalid"
    | "username.taken"
    | "email.invalid"
    | "email.taken"
    | "password.short"
    | "password.long"
    | "password.same";

type UserRow = {
    id: number;
    username: string;
    email: string;
    role: string;
    status: string;
    suspended_until: string | null;
    email_verified_at: string | null;
    created_at: string;
    last_login_at: string | null;
    deleted_at: string | null;
};

// Letters (Latin or Bengali), digits, `_` and `-`; 3 to 30 code points.
const USERNAME_RE = /^[A-Za-z0-9_\-\p{Script=Bengali}]{3,30}$/u;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PASSWORD_MIN = 10;
const PASSWORD_MAX = 200;
const COLUMNS =
    "id, username, email, role, status, suspended_until, email_verified_at, created_at, last_login_at, deleted_at";

/** Creates an active, unverified contributor account. */
export async function registerUser(
    db: Database,
    input: { username: string; email: string; password: string },
    now = new Date(),
): Promise<{ ok: true; user: User } | { ok: false; errors: FieldError[] }> {
    const username = input.username.normalize("NFC").trim();
    const email = input.email.trim();
    const errors: FieldError[] = [];
    if (!USERNAME_RE.test(username)) errors.push("username.invalid");
    else if (getUserByUsername(db, username) !== null) errors.push("username.taken");
    if (email.length > 254 || !EMAIL_RE.test(email)) errors.push("email.invalid");
    else if (findByEmail(db, email) !== null) errors.push("email.taken");
    errors.push(...passwordErrors(input.password, username, email));
    if (errors.length > 0) return { ok: false, errors };

    const hash = await hashPassword(input.password);
    const row = db
        .query<{ id: number }, [string, string, string, string, string, string]>(
            `INSERT INTO users (username, username_key, email, email_key, password_hash, role, status, created_at)
             VALUES (?, ?, ?, ?, ?, 'contributor', 'active', ?) RETURNING id`,
        )
        .get(username, searchKey(username), email, emailKey(email), hash, now.toISOString());
    const user = row === null ? null : getUser(db, row.id);
    if (user === null) throw new Error("User insert returned no row");
    return { ok: true, user };
}

/** Problems with a new password; empty when it is acceptable. */
export function passwordErrors(password: string, username: string, email: string): FieldError[] {
    if (password.length < PASSWORD_MIN) return ["password.short"];
    if (password.length > PASSWORD_MAX) return ["password.long"];
    const lower = password.toLowerCase();
    if (lower === username.toLowerCase() || lower === email.toLowerCase()) return ["password.same"];
    return [];
}

export function getUser(db: Database, id: number): User | null {
    const row = db.query<UserRow, [number]>(`SELECT ${COLUMNS} FROM users WHERE id = ?`).get(id);
    return row === null ? null : toUser(row);
}

/** Case- and joiner-insensitive, like the uniqueness rule. */
export function getUserByUsername(db: Database, username: string): User | null {
    const row = db
        .query<UserRow, [string]>(`SELECT ${COLUMNS} FROM users WHERE username_key = ?`)
        .get(searchKey(username.normalize("NFC")));
    return row === null ? null : toUser(row);
}

/** Sign-in accepts a username or an email address. */
export function findUserByLogin(db: Database, login: string): User | null {
    const trimmed = login.trim();
    return trimmed.includes("@") ? findByEmail(db, trimmed) : getUserByUsername(db, trimmed);
}

export async function verifyPassword(
    db: Database,
    userId: number,
    password: string,
): Promise<boolean> {
    const row = db
        .query<{ password_hash: string }, [number]>("SELECT password_hash FROM users WHERE id = ?")
        .get(userId);
    // A deleted account has no password hash.
    if (row === null || row.password_hash === "") return false;
    return Bun.password.verify(password, row.password_hash);
}

/** Sets a new password if it passes the rules; returns the problems otherwise. */
export async function setPassword(
    db: Database,
    user: User,
    password: string,
): Promise<FieldError[]> {
    const errors = passwordErrors(password, user.username, user.email);
    if (errors.length > 0) return errors;
    db.query("UPDATE users SET password_hash = ? WHERE id = ?").run(
        await hashPassword(password),
        user.id,
    );
    return [];
}

/** Active, or suspended with the end date passed. */
export function isUsable(user: User, now = new Date()): boolean {
    if (user.status === "active") return true;
    return (
        user.status === "suspended" &&
        user.suspendedUntil !== null &&
        user.suspendedUntil <= now.toISOString()
    );
}

/** Changes a role as `actor`. Returns a refusal code, or null when done (and logged). */
export function changeRole(
    db: Database,
    actor: User,
    targetId: number,
    role: Role,
    reason: string,
    ip: string | null = null,
): Refusal | "not-found" | null {
    const target = getUser(db, targetId);
    if (target === null) return "not-found";
    const refusal = canManageUser(actor, target, role) ?? lastSuperadminGuard(db, target, role);
    if (refusal !== null) return refusal;
    applyRole(db, target, role, { actorId: actor.id, ip, reason });
    return null;
}

/** For the CLI's emergency use: no actor checks, but still never removes the last super admin. */
export function forceRole(
    db: Database,
    targetId: number,
    role: Role,
): "not-found" | "last-superadmin" | null {
    const target = getUser(db, targetId);
    if (target === null) return "not-found";
    const refusal = lastSuperadminGuard(db, target, role);
    if (refusal !== null) return refusal;
    applyRole(db, target, role, { actorId: null, ip: null, reason: null, via: "cli" });
    return null;
}

/**
 * Suspends (until a date), blocks or reactivates an account as `actor`. Suspending or blocking
 * signs the person out everywhere. Returns a refusal code, or null when done (and logged).
 */
export function setStatus(
    db: Database,
    actor: User,
    targetId: number,
    change: { status: "active" } | { status: "blocked" } | { status: "suspended"; until: Date },
    reason: string,
    ip: string | null = null,
): Refusal | "not-found" | null {
    const target = getUser(db, targetId);
    if (target === null || target.deletedAt !== null) return "not-found";
    const refusal =
        canManageUser(actor, target) ??
        (change.status === "active" ? null : lastSuperadminGuard(db, target, null));
    if (refusal !== null) return refusal;
    const until = change.status === "suspended" ? change.until.toISOString() : null;
    db.transaction(() => {
        db.query("UPDATE users SET status = ?, suspended_until = ? WHERE id = ?").run(
            change.status,
            until,
            target.id,
        );
        if (change.status !== "active") {
            db.query("DELETE FROM sessions WHERE user_id = ?").run(target.id);
        }
        logAudit(db, {
            action:
                change.status === "active"
                    ? "user.unblock"
                    : change.status === "blocked"
                      ? "user.block"
                      : "user.suspend",
            actorId: actor.id,
            targetUserId: target.id,
            ip,
            details: { from: target.status, to: change.status, until, reason },
        });
    })();
    return null;
}

/**
 * Deletes the person's own account: erases email, password and username (replaced by
 * `deleted:<id>`, which registration cannot produce), blocks it, ends its sessions and email
 * tokens and withdraws its pending proposals. Its versions and comments stay, by "deleted user".
 */
export async function deleteAccount(
    db: Database,
    user: User,
    password: string,
    now = new Date(),
): Promise<"password" | "last-superadmin" | null> {
    if (!(await verifyPassword(db, user.id, password))) return "password";
    if (lastSuperadminGuard(db, user, null) !== null) return "last-superadmin";
    const at = now.toISOString();
    const placeholder = `deleted:${user.id}`;
    db.transaction(() => {
        db.query(
            `UPDATE users SET username = ?, username_key = ?, email = '', email_key = ?,
             password_hash = '', status = 'blocked', suspended_until = NULL, deleted_at = ?
             WHERE id = ?`,
        ).run(placeholder, placeholder, placeholder, at, user.id);
        db.query("DELETE FROM sessions WHERE user_id = ?").run(user.id);
        db.query("DELETE FROM email_tokens WHERE user_id = ?").run(user.id);
        db.query(
            `UPDATE proposals SET status = 'withdrawn', review_note = 'account deleted',
             updated_at = ? WHERE author_id = ? AND status = 'pending'`,
        ).run(at, user.id);
        logAudit(db, { action: "user.delete", actorId: user.id, targetUserId: user.id }, now);
    })();
    return null;
}

/** One page of users, newest first; `q` matches username or email. */
export function listUsers(
    db: Database,
    opts: { q?: string; role?: Role; status?: Status; limit: number; offset: number },
): { users: User[]; total: number } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts.q !== undefined && opts.q.trim() !== "") {
        where.push("(username_key LIKE ? OR email_key LIKE ?)");
        const like = `%${searchKey(opts.q)}%`;
        params.push(like, like);
    }
    if (opts.role !== undefined) {
        where.push("role = ?");
        params.push(opts.role);
    }
    if (opts.status !== undefined) {
        where.push("status = ?");
        params.push(opts.status);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const total =
        db
            .query<{ n: number }, (string | number)[]>(`SELECT count(*) AS n FROM users ${clause}`)
            .get(...params)?.n ?? 0;
    const rows = db
        .query<UserRow, (string | number)[]>(
            `SELECT ${COLUMNS} FROM users ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`,
        )
        .all(...params, opts.limit, opts.offset);
    return { users: rows.map(toUser), total };
}

/** Accounts per role and per status, for the admin dashboard. */
export function userCounts(db: Database): {
    byRole: Map<string, number>;
    byStatus: Map<string, number>;
} {
    const byRole = new Map<string, number>();
    const byStatus = new Map<string, number>();
    for (const r of db
        .query<{ role: string; status: string; n: number }, []>(
            "SELECT role, status, count(*) AS n FROM users GROUP BY role, status",
        )
        .all()) {
        byRole.set(r.role, (byRole.get(r.role) ?? 0) + r.n);
        byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + r.n);
    }
    return { byRole, byStatus };
}

export function markVerified(db: Database, userId: number, now = new Date()): void {
    db.query(
        "UPDATE users SET email_verified_at = coalesce(email_verified_at, ?) WHERE id = ?",
    ).run(now.toISOString(), userId);
}

export function markLogin(db: Database, userId: number, now = new Date()): void {
    db.query("UPDATE users SET last_login_at = ? WHERE id = ?").run(now.toISOString(), userId);
}

// Private helpers

function findByEmail(db: Database, email: string): User | null {
    const row = db
        .query<UserRow, [string]>(`SELECT ${COLUMNS} FROM users WHERE email_key = ?`)
        .get(emailKey(email));
    return row === null ? null : toUser(row);
}

function emailKey(email: string): string {
    return email.trim().toLowerCase();
}

function hashPassword(password: string): Promise<string> {
    return Bun.password.hash(password, { algorithm: "argon2id" });
}

/** Refuses to leave no usable super admin (`newRole` null means the account is being disabled). */
function lastSuperadminGuard(
    db: Database,
    target: User,
    newRole: Role | null,
): "last-superadmin" | null {
    if (target.role !== "superadmin" || newRole === "superadmin") return null;
    const others =
        db
            .query<{ n: number }, [number]>(
                "SELECT count(*) AS n FROM users WHERE role = 'superadmin' AND status = 'active' AND id != ?",
            )
            .get(target.id)?.n ?? 0;
    return others === 0 ? "last-superadmin" : null;
}

function applyRole(
    db: Database,
    target: User,
    role: Role,
    by: { actorId: number | null; ip: string | null; reason: string | null; via?: string },
): void {
    db.transaction(() => {
        db.query("UPDATE users SET role = ? WHERE id = ?").run(role, target.id);
        logAudit(db, {
            action: "user.role_change",
            actorId: by.actorId,
            targetUserId: target.id,
            ip: by.ip,
            details: {
                from: target.role,
                to: role,
                reason: by.reason,
                ...(by.via === undefined ? {} : { via: by.via }),
            },
        });
    })();
}

function toUser(r: UserRow): User {
    return {
        id: r.id,
        username: r.username,
        email: r.email,
        role: r.role as Role,
        status: r.status as Status,
        suspendedUntil: r.suspended_until,
        emailVerifiedAt: r.email_verified_at,
        createdAt: r.created_at,
        lastLoginAt: r.last_login_at,
        deletedAt: r.deleted_at,
    };
}
