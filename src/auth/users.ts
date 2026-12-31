import { and, count, desc, eq, like, ne, type SQL, sql } from "drizzle-orm";
import type { Db } from "../db/open";
import { content_proposals, email_tokens, proposals, sessions, users } from "../db/schema";
import { searchKey } from "../text/unicode";
import { logAudit } from "./audit";
import { eraseCredits } from "./credits";
import { type KeyRing, lookupKey, seal, unseal } from "./crypto";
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

// The columns of `User`; never `password_hash` or the lookup keys.
const COLUMNS = {
    id: users.id,
    username: users.username,
    email: users.email,
    role: users.role,
    status: users.status,
    suspended_until: users.suspended_until,
    email_verified_at: users.email_verified_at,
    created_at: users.created_at,
    last_login_at: users.last_login_at,
    deleted_at: users.deleted_at,
};

/** Creates an active, unverified contributor account. */
export async function registerUser(
    db: Db,
    input: { username: string; email: string; password: string },
    now = new Date(),
): Promise<{ ok: true; user: User } | { ok: false; errors: FieldError[] }> {
    const username = input.username.normalize("NFC").trim();
    const email = input.email.trim();
    const errors: FieldError[] = [];
    if (!USERNAME_RE.test(username)) errors.push("username.invalid");
    if (email.length > 254 || !EMAIL_RE.test(email)) errors.push("email.invalid");
    errors.push(...takenErrors(db, username, email));
    errors.push(...passwordErrors(input.password, username, email));
    if (errors.length > 0) return { ok: false, errors };

    const hash = await hashPassword(input.password);
    return db.transaction(
        () => {
            // Someone else may have registered the same name while the password was hashed.
            const taken = takenErrors(db, username, email);
            if (taken.length > 0) return { ok: false, errors: taken } as const;
            const row = db
                .insert(users)
                .values({
                    username,
                    username_key: usernameKey(username),
                    email: seal("users.email", email),
                    email_key: emailKey(email),
                    password_hash: hash,
                    role: "contributor",
                    status: "active",
                    created_at: now.toISOString(),
                })
                .returning({ id: users.id })
                .get();
            const user = row === undefined ? null : getUser(db, row.id);
            if (user === null) throw new Error("User insert returned no row");
            return { ok: true, user } as const;
        },
        { behavior: "immediate" },
    );
}

/** Problems with a new password; empty when it is acceptable. */
export function passwordErrors(password: string, username: string, email: string): FieldError[] {
    if (password.length < PASSWORD_MIN) return ["password.short"];
    if (password.length > PASSWORD_MAX) return ["password.long"];
    const lower = password.toLowerCase();
    if (lower === username.toLowerCase() || lower === email.toLowerCase()) return ["password.same"];
    return [];
}

export function getUser(db: Db, id: number): User | null {
    const row = db.select(COLUMNS).from(users).where(eq(users.id, id)).get();
    return row === undefined ? null : toUser(row);
}

/** Case- and joiner-insensitive, like the uniqueness rule. */
export function getUserByUsername(db: Db, username: string): User | null {
    const row = db
        .select(COLUMNS)
        .from(users)
        .where(eq(users.username_key, usernameKey(username)))
        .get();
    return row === undefined ? null : toUser(row);
}

/** Sign-in accepts a username or an email address. */
export function findUserByLogin(db: Db, login: string): User | null {
    const trimmed = login.trim();
    return trimmed.includes("@") ? findByEmail(db, trimmed) : getUserByUsername(db, trimmed);
}

export async function verifyPassword(db: Db, userId: number, password: string): Promise<boolean> {
    return (await verifiedPasswordState(db, userId, password)) !== null;
}

/** The sealed credential that was verified. Recheck it after asynchronous work. */
export async function verifiedPasswordState(
    db: Db,
    userId: number,
    password: string,
): Promise<string | null> {
    const stored = passwordState(db, userId);
    if (!stored || !(await Bun.password.verify(password, unseal("users.password_hash", stored))))
        return null;
    return stored;
}

export function passwordState(db: Db, userId: number): string | null {
    const row = db
        .select({ password_hash: users.password_hash })
        .from(users)
        .where(eq(users.id, userId))
        .get();
    return row?.password_hash || null;
}

/** Sets a new password if it passes the rules; returns the problems otherwise. */
export async function setPassword(db: Db, user: User, password: string): Promise<FieldError[]> {
    const errors = passwordErrors(password, user.username, user.email);
    if (errors.length > 0) return errors;
    const hash = await hashPassword(password);
    db.transaction(() => replacePassword(db, user.id, hash));
    return [];
}

/** Within the caller's transaction, retire all old sessions and password-reset links. */
export function replacePassword(db: Db, id: number, hash: string): void {
    db.update(users)
        .set({ password_hash: hash })
        .where(and(eq(users.id, id), ne(users.password_hash, "")))
        .run();
    db.delete(email_tokens)
        .where(and(eq(email_tokens.user_id, id), eq(email_tokens.purpose, "reset")))
        .run();
    db.delete(sessions).where(eq(sessions.user_id, id)).run();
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
    db: Db,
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
    db: Db,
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
    db: Db,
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
        db.update(users)
            .set({ status: change.status, suspended_until: until })
            .where(eq(users.id, target.id))
            .run();
        if (change.status !== "active") {
            db.delete(sessions).where(eq(sessions.user_id, target.id)).run();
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
    });
    return null;
}

/**
 * Deletes the person's own account (never a super admin's: that role is handed over first, so
 * the site always has someone in charge): erases email, password and username (replaced by
 * `deleted:<id>`, which registration cannot produce), blocks it, ends its sessions and email
 * tokens and withdraws its pending proposals, for words and for site pages. Its versions and
 * comments stay, by "deleted user".
 */
export async function deleteAccount(
    db: Db,
    user: User,
    password: string,
    now = new Date(),
): Promise<"password" | "superadmin" | null> {
    if (user.role === "superadmin") return "superadmin";
    const verified = await verifiedPasswordState(db, user.id, password);
    if (verified === null) return "password";
    const at = now.toISOString();
    const placeholder = `deleted:${user.id}`;
    return db.transaction(
        () => {
            if (passwordState(db, user.id) !== verified) return "password";
            if (getUser(db, user.id)?.role === "superadmin") return "superadmin";
            db.update(users)
                .set({
                    username: placeholder,
                    username_key: placeholder,
                    email: "",
                    email_key: placeholder,
                    password_hash: "",
                    status: "blocked",
                    suspended_until: null,
                    deleted_at: at,
                })
                .where(eq(users.id, user.id))
                .run();
            db.delete(sessions).where(eq(sessions.user_id, user.id)).run();
            db.delete(email_tokens).where(eq(email_tokens.user_id, user.id)).run();
            for (const table of [proposals, content_proposals]) {
                db.update(table)
                    .set({ status: "withdrawn", review_note: "account deleted", updated_at: at })
                    .where(and(eq(table.author_id, user.id), eq(table.status, "pending")))
                    .run();
            }
            const creditsRemoved = eraseCredits(db, user.username, now);
            logAudit(
                db,
                {
                    action: "user.delete",
                    details: creditsRemoved ? { creditsRemoved } : null,
                    actorId: user.id,
                    targetUserId: user.id,
                },
                now,
            );
            return null;
        },
        { behavior: "immediate" },
    );
}

/**
 * One page of users, newest first; `q` matches part of a username, or a full email address (the
 * database holds only its hash, which has no parts to match).
 */
export function listUsers(
    db: Db,
    opts: { q?: string; role?: Role; status?: Status; limit: number; offset: number },
): { users: User[]; total: number } {
    const where: (SQL | undefined)[] = [];
    if (opts.q !== undefined && opts.q.trim() !== "") {
        where.push(
            opts.q.includes("@")
                ? eq(users.email_key, emailKey(opts.q))
                : like(users.username, `%${searchKey(opts.q)}%`),
        );
    }
    if (opts.role !== undefined) where.push(eq(users.role, opts.role));
    if (opts.status !== undefined) where.push(eq(users.status, opts.status));
    const clause = and(...where);
    const total = db.select({ n: count() }).from(users).where(clause).get()?.n ?? 0;
    const rows = db
        .select(COLUMNS)
        .from(users)
        .where(clause)
        .orderBy(desc(users.id))
        .limit(opts.limit)
        .offset(opts.offset)
        .all();
    return { users: rows.map(toUser), total };
}

/** Accounts per role and per status, for the admin dashboard. */
export function userCounts(db: Db): {
    byRole: Map<string, number>;
    byStatus: Map<string, number>;
} {
    const byRole = new Map<string, number>();
    const byStatus = new Map<string, number>();
    for (const r of db
        .select({ role: users.role, status: users.status, n: count() })
        .from(users)
        .groupBy(users.role, users.status)
        .all()) {
        byRole.set(r.role, (byRole.get(r.role) ?? 0) + r.n);
        byStatus.set(r.status, (byStatus.get(r.status) ?? 0) + r.n);
    }
    return { byRole, byStatus };
}

export function markVerified(db: Db, userId: number, now = new Date()): void {
    db.update(users)
        .set({ email_verified_at: sql`coalesce(${users.email_verified_at}, ${now.toISOString()})` })
        .where(eq(users.id, userId))
        .run();
}

export function markLogin(db: Db, userId: number, now = new Date()): void {
    db.update(users).set({ last_login_at: now.toISOString() }).where(eq(users.id, userId)).run();
}

/** The lookup hash of an email address, ignoring letter case and outer spaces. */
export function emailKey(email: string, ring?: KeyRing): string {
    return lookupKey("users.email_key", email.trim().toLowerCase(), ring);
}

/** The lookup hash of a username, ignoring letter case and joiners. */
export function usernameKey(username: string, ring?: KeyRing): string {
    return lookupKey("users.username_key", searchKey(username), ring);
}

function findByEmail(db: Db, email: string): User | null {
    const row = db
        .select(COLUMNS)
        .from(users)
        .where(eq(users.email_key, emailKey(email)))
        .get();
    return row === undefined ? null : toUser(row);
}

/** The argon2id hash, encrypted so a copy of the database cannot be used to guess passwords. */
export async function hashPassword(password: string): Promise<string> {
    const hash = await Bun.password.hash(password, { algorithm: "argon2id" });
    return seal("users.password_hash", hash);
}

/** Which of the two another account already has. */
function takenErrors(db: Db, username: string, email: string): FieldError[] {
    const errors: FieldError[] = [];
    if (getUserByUsername(db, username) !== null) errors.push("username.taken");
    if (findByEmail(db, email) !== null) errors.push("email.taken");
    return errors;
}

/** Refuses to leave no usable super admin (`newRole` null means the account is being disabled). */
function lastSuperadminGuard(db: Db, target: User, newRole: Role | null): "last-superadmin" | null {
    if (target.role !== "superadmin" || newRole === "superadmin") return null;
    const others =
        db
            .select({ n: count() })
            .from(users)
            .where(
                and(
                    eq(users.role, "superadmin"),
                    eq(users.status, "active"),
                    ne(users.id, target.id),
                ),
            )
            .get()?.n ?? 0;
    return others === 0 ? "last-superadmin" : null;
}

function applyRole(
    db: Db,
    target: User,
    role: Role,
    by: { actorId: number | null; ip: string | null; reason: string | null; via?: string },
): void {
    db.transaction(() => {
        db.update(users).set({ role }).where(eq(users.id, target.id)).run();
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
    });
}

function toUser(r: UserRow): User {
    return {
        id: r.id,
        username: r.username,
        // A deleted account has no email.
        email: r.email === "" ? "" : unseal("users.email", r.email),
        role: r.role as Role,
        status: r.status as Status,
        suspendedUntil: r.suspended_until,
        emailVerifiedAt: r.email_verified_at,
        createdAt: r.created_at,
        lastLoginAt: r.last_login_at,
        deletedAt: r.deleted_at,
    };
}
