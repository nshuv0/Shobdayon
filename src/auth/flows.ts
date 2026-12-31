import { eq } from "drizzle-orm";
import type { Db } from "../db/open";
import { users } from "../db/schema";
import { type RateLimiter, visitorKey } from "../limits/rate-limit";
import { accountEmail, type Mailer, type MailMessage } from "../mail/mail";
import type { TextFn } from "../text/i18n";
import { logAudit } from "./audit";
import { createSession, deleteUserSessions } from "./sessions";
import { createEmailToken, peekEmailToken, useEmailToken } from "./tokens";
import {
    type FieldError,
    findUserByLogin,
    getUser,
    hashPassword,
    isUsable,
    markLogin,
    markVerified,
    passwordErrors,
    passwordState,
    registerUser,
    replacePassword,
    type User,
    verifiedPasswordState,
} from "./users";

/** Why sign-in failed. `invalid` covers both unknown accounts and wrong passwords. */
export type LoginFailure = "rate" | "invalid" | "unverified" | "blocked" | "suspended";

/**
 * Sign-in attempts per account from all addresses together. Far above the limit per address, so
 * one person cannot lock someone else out, but guessing from many addresses still stops.
 */
export const ACCOUNT_ATTEMPTS = 100;

// Hashed once so sign-in with an unknown account takes as long as with a known one.
const DUMMY_HASH = Bun.password.hash("not a real password", { algorithm: "argon2id" });

/** Registers an account and emails a verification link. */
export async function startRegistration(
    db: Db,
    mailer: Mailer,
    text: TextFn,
    input: { username: string; email: string; password: string },
    baseUrl: string,
    ip: string | null,
): Promise<
    { ok: true; user: User; verificationSent: boolean } | { ok: false; errors: FieldError[] }
> {
    const result = await registerUser(db, input);
    if (!result.ok) return result;
    logAudit(db, {
        action: "user.register",
        actorId: result.user.id,
        targetUserId: result.user.id,
        ip,
    });
    const verificationSent = await sendVerification(db, mailer, text, result.user, baseUrl);
    return { ...result, verificationSent };
}

/**
 * Keep the public response identical for unknown, verified and throttled accounts. The email is
 * not waited for: the delay would show that the account exists.
 */
export async function requestVerification(
    db: Db,
    mailer: Mailer,
    text: TextFn,
    email: string,
    baseUrl: string,
    ip: string | null,
    limiter: RateLimiter,
): Promise<void> {
    if (!limiter.hit(`verify:ip:${visitorKey(ip)}`) || !email.includes("@")) return;
    const user = findUserByLogin(db, email);
    if (!user || user.emailVerifiedAt !== null || !isUsable(user)) return;
    if (!limiter.hit(`verify:user:${user.id}`)) return;
    void deliver(mailer, verificationEmail(db, text, user, baseUrl));
}

/** Issue a verification link in the language of the page requesting it. */
export async function sendVerification(
    db: Db,
    mailer: Mailer,
    text: TextFn,
    user: User,
    baseUrl: string,
): Promise<boolean> {
    return deliver(mailer, verificationEmail(db, text, user, baseUrl));
}

/** Marks the email verified; false if the link is unknown, used or expired. */
export function verifyEmail(db: Db, token: string, now = new Date()): boolean {
    const userId = useEmailToken(db, token, "verify", now);
    if (userId === null) return false;
    // Invalidate outstanding cookies once, when the account becomes verified.
    if (getUser(db, userId)?.emailVerifiedAt === null) deleteUserSessions(db, userId);
    markVerified(db, userId, now);
    logAudit(db, { action: "user.verify", actorId: userId, targetUserId: userId }, now);
    return true;
}

/** Checks the password and starts a session. Status is revealed only after a correct password. */
export async function login(
    db: Db,
    loginName: string,
    password: string,
    ip: string | null,
    limiter: RateLimiter,
    now = new Date(),
): Promise<{ ok: true; token: string; user: User } | { ok: false; code: LoginFailure }> {
    const user = findUserByLogin(db, loginName);
    // Unknown names are counted too, or being refused would show that the account exists.
    const account = user?.id ?? `?${loginName.trim().toLowerCase().slice(0, 100)}`;
    const allowed =
        limiter.hit(`login:ip:${visitorKey(ip)}`) &&
        limiter.hit(`login:user:${account}`, undefined, ACCOUNT_ATTEMPTS);
    if (!allowed) return { ok: false, code: "rate" };
    if (user === null) await Bun.password.verify(password, await DUMMY_HASH);
    const verified = user === null ? null : await verifiedPasswordState(db, user.id, password);
    if (user === null || verified === null) {
        logAudit(
            db,
            {
                action: "user.login_failed",
                targetUserId: user?.id ?? null,
                ip,
                details: user === null ? { login: loginName.slice(0, 100) } : null,
            },
            now,
        );
        return { ok: false, code: "invalid" };
    }
    const id = user.id;
    return db.transaction(
        () => {
            const user = getUser(db, id);
            if (!user || verified !== passwordState(db, id))
                return { ok: false, code: "invalid" } as const;
            if (!isUsable(user, now))
                return {
                    ok: false,
                    code: user.status === "blocked" ? "blocked" : "suspended",
                } as const;
            if (user.emailVerifiedAt === null) return { ok: false, code: "unverified" } as const;
            if (user.status === "suspended") {
                // The suspension has ended: reactivate the account.
                db.update(users)
                    .set({ status: "active", suspended_until: null })
                    .where(eq(users.id, user.id))
                    .run();
            }
            const token = createSession(db, user.id, now);
            markLogin(db, user.id, now);
            logAudit(
                db,
                { action: "user.login", actorId: user.id, targetUserId: user.id, ip },
                now,
            );
            return { ok: true, token, user } as const;
        },
        { behavior: "immediate" },
    );
}

/**
 * Emails a reset link if the address belongs to an account. Always returns the same way, and
 * without waiting for the email, so the form cannot be used to find out which addresses have
 * accounts.
 */
export async function requestReset(
    db: Db,
    mailer: Mailer,
    text: TextFn,
    email: string,
    baseUrl: string,
    ip: string | null,
    limiter: RateLimiter,
): Promise<void> {
    if (!limiter.hit(`reset:ip:${visitorKey(ip)}`)) return;
    const user = email.includes("@") ? findUserByLogin(db, email) : null;
    if (user === null || user.status === "blocked") return;
    if (!limiter.hit(`reset:user:${user.id}`)) return;
    const token = createEmailToken(db, user.id, "reset");
    void deliver(mailer, accountEmail("reset", text, user, `${baseUrl}/reset/?token=${token}`));
}

/** Sets a new password from a reset link and signs the person out everywhere. */
export async function resetPassword(
    db: Db,
    token: string,
    password: string,
    ip: string | null,
    now?: Date,
): Promise<{ ok: true } | { ok: false; errors: FieldError[] } | { ok: false; code: "token" }> {
    const userId = peekEmailToken(db, token, "reset", now);
    const user = userId === null ? null : getUser(db, userId);
    if (user === null) return { ok: false, code: "token" };
    const errors = passwordErrors(password, user.username, user.email);
    if (errors.length > 0) return { ok: false, errors };
    const hash = await hashPassword(password);
    return db.transaction(
        () => {
            if (useEmailToken(db, token, "reset", now) !== user.id)
                return { ok: false, code: "token" } as const;
            replacePassword(db, user.id, hash);
            logAudit(
                db,
                { action: "user.password_reset", actorId: user.id, targetUserId: user.id, ip },
                now,
            );
            return { ok: true } as const;
        },
        { behavior: "immediate" },
    );
}

/** Changes the password after checking the current one. Other sessions are signed out. */
export async function changePassword(
    db: Db,
    user: User,
    current: string,
    next: string,
    ip: string | null,
): Promise<
    | { ok: true; token: string }
    | { ok: false; errors: FieldError[] }
    | { ok: false; code: "wrong-password" }
> {
    const verified = await verifiedPasswordState(db, user.id, current);
    if (verified === null) return { ok: false, code: "wrong-password" };
    const errors = passwordErrors(next, user.username, user.email);
    if (errors.length > 0) return { ok: false, errors };
    const hash = await hashPassword(next);
    return db.transaction(
        () => {
            if (verified !== passwordState(db, user.id))
                return { ok: false, code: "wrong-password" } as const;
            replacePassword(db, user.id, hash);
            logAudit(db, {
                action: "user.password_change",
                actorId: user.id,
                targetUserId: user.id,
                ip,
            });
            return { ok: true, token: createSession(db, user.id) } as const;
        },
        { behavior: "immediate" },
    );
}

function verificationEmail(db: Db, text: TextFn, user: User, baseUrl: string): MailMessage {
    const token = createEmailToken(db, user.id, "verify");
    return accountEmail("verify", text, user, `${baseUrl}/verify/?token=${token}`);
}

// Registration has already persisted the user. A reset request must respond identically
// for unknown accounts and delivery failures. Keep transport errors and links private.
async function deliver(mailer: Mailer, message: MailMessage): Promise<boolean> {
    try {
        await mailer(message);
        return true;
    } catch {
        // The transport records delivery failures without exposing the message.
        return false;
    }
}
