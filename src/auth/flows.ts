import type { Database } from "bun:sqlite";
import type { Mailer } from "../mail/mail";
import { logAudit } from "./audit";
import type { RateLimiter } from "./rate-limit";
import { createSession, deleteUserSessions } from "./sessions";
import { createEmailToken, peekEmailToken, useEmailToken } from "./tokens";
import {
    type FieldError,
    findUserByLogin,
    getUser,
    isUsable,
    markLogin,
    markVerified,
    passwordErrors,
    registerUser,
    setPassword,
    type User,
    verifyPassword,
} from "./users";

/** Why sign-in failed. `invalid` covers both unknown accounts and wrong passwords. */
export type LoginFailure = "rate" | "invalid" | "blocked" | "suspended";

// Hashed once so sign-in with an unknown account takes as long as with a known one.
const DUMMY_HASH = Bun.password.hash("not a real password", { algorithm: "argon2id" });

/** Registers an account and emails a verification link. */
export async function startRegistration(
    db: Database,
    mailer: Mailer,
    input: { username: string; email: string; password: string },
    baseUrl: string,
    ip: string | null,
): Promise<{ ok: true; user: User } | { ok: false; errors: FieldError[] }> {
    const result = await registerUser(db, input);
    if (!result.ok) return result;
    logAudit(db, {
        action: "user.register",
        actorId: result.user.id,
        targetUserId: result.user.id,
        ip,
    });
    await sendVerification(db, mailer, result.user, baseUrl);
    return result;
}

/** Emails a fresh verification link (also used by "send again" on the account page). */
export async function sendVerification(
    db: Database,
    mailer: Mailer,
    user: User,
    baseUrl: string,
): Promise<void> {
    const token = createEmailToken(db, user.id, "verify");
    const link = `${baseUrl}/verify/?token=${token}`;
    await mailer({
        to: user.email,
        subject: "শব্দায়ন: ইমেইল যাচাই করুন / Verify your email",
        text: `${user.username},\n\nআপনার ইমেইল ঠিকানা যাচাই করতে এই লিংকে যান (২৪ ঘণ্টা কার্যকর):\nTo verify your email address, open this link (valid for 24 hours):\n\n${link}\n\nআপনি শব্দায়নে অ্যাকাউন্ট না খুলে থাকলে এই ইমেইলটি উপেক্ষা করুন।\nIf you did not create a Shobdayon account, ignore this email.\n`,
    });
}

/** Marks the email verified; false if the link is unknown, used or expired. */
export function verifyEmail(db: Database, token: string, now = new Date()): boolean {
    const userId = useEmailToken(db, token, "verify", now);
    if (userId === null) return false;
    markVerified(db, userId, now);
    logAudit(db, { action: "user.verify", actorId: userId, targetUserId: userId }, now);
    return true;
}

/** Checks the password and starts a session. Status is revealed only after a correct password. */
export async function login(
    db: Database,
    loginName: string,
    password: string,
    ip: string | null,
    limiter: RateLimiter,
    now = new Date(),
): Promise<{ ok: true; token: string; user: User } | { ok: false; code: LoginFailure }> {
    const user = findUserByLogin(db, loginName);
    const allowed =
        limiter.hit(`login:ip:${ip ?? "?"}`) &&
        (user === null || limiter.hit(`login:user:${user.id}`));
    if (!allowed) return { ok: false, code: "rate" };
    const valid =
        user === null
            ? (await Bun.password.verify(password, await DUMMY_HASH)) && false
            : await verifyPassword(db, user.id, password);
    if (user === null || !valid) {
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
    if (!isUsable(user, now))
        return { ok: false, code: user.status === "blocked" ? "blocked" : "suspended" };
    if (user.status === "suspended") {
        // The suspension has ended: reactivate the account.
        db.query("UPDATE users SET status = 'active', suspended_until = NULL WHERE id = ?").run(
            user.id,
        );
    }
    const token = createSession(db, user.id, now);
    markLogin(db, user.id, now);
    logAudit(db, { action: "user.login", actorId: user.id, targetUserId: user.id, ip }, now);
    return { ok: true, token, user };
}

/**
 * Emails a reset link if the address belongs to an account. Always returns the same way, so the
 * form cannot be used to find out which addresses have accounts.
 */
export async function requestReset(
    db: Database,
    mailer: Mailer,
    email: string,
    baseUrl: string,
    ip: string | null,
    limiter: RateLimiter,
): Promise<void> {
    if (!limiter.hit(`reset:ip:${ip ?? "?"}`)) return;
    const user = email.includes("@") ? findUserByLogin(db, email) : null;
    if (user === null || user.status === "blocked") return;
    if (!limiter.hit(`reset:user:${user.id}`)) return;
    const token = createEmailToken(db, user.id, "reset");
    await mailer({
        to: user.email,
        subject: "শব্দায়ন: পাসওয়ার্ড পরিবর্তন / Reset your password",
        text: `${user.username},\n\nনতুন পাসওয়ার্ড দিতে এই লিংকে যান (১ ঘণ্টা কার্যকর):\nTo choose a new password, open this link (valid for 1 hour):\n\n${baseUrl}/reset/?token=${token}\n\nআপনি অনুরোধ না করে থাকলে এই ইমেইলটি উপেক্ষা করুন; পাসওয়ার্ড বদলাবে না।\nIf you did not ask for this, ignore this email; your password stays the same.\n`,
    });
}

/** Sets a new password from a reset link and signs the person out everywhere. */
export async function resetPassword(
    db: Database,
    token: string,
    password: string,
    ip: string | null,
    now = new Date(),
): Promise<{ ok: true } | { ok: false; errors: FieldError[] } | { ok: false; code: "token" }> {
    const userId = peekEmailToken(db, token, "reset", now);
    const user = userId === null ? null : getUser(db, userId);
    if (user === null) return { ok: false, code: "token" };
    const errors = passwordErrors(password, user.username, user.email);
    if (errors.length > 0) return { ok: false, errors };
    if (useEmailToken(db, token, "reset", now) === null) return { ok: false, code: "token" };
    await setPassword(db, user, password);
    deleteUserSessions(db, user.id);
    logAudit(
        db,
        { action: "user.password_reset", actorId: user.id, targetUserId: user.id, ip },
        now,
    );
    return { ok: true };
}

/** Changes the password after checking the current one. Other sessions are signed out. */
export async function changePassword(
    db: Database,
    user: User,
    current: string,
    next: string,
    ip: string | null,
): Promise<
    | { ok: true; token: string }
    | { ok: false; errors: FieldError[] }
    | { ok: false; code: "wrong-password" }
> {
    if (!(await verifyPassword(db, user.id, current))) return { ok: false, code: "wrong-password" };
    const errors = await setPassword(db, user, next);
    if (errors.length > 0) return { ok: false, errors };
    deleteUserSessions(db, user.id);
    logAudit(db, { action: "user.password_change", actorId: user.id, targetUserId: user.id, ip });
    return { ok: true, token: createSession(db, user.id) };
}
