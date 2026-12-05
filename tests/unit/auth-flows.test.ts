import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { listAudit } from "../../src/auth/audit";
import {
    changePassword,
    login,
    requestReset,
    resetPassword,
    startRegistration,
    verifyEmail,
} from "../../src/auth/flows";
import { RateLimiter } from "../../src/auth/rate-limit";
import { createSession, sessionUser } from "../../src/auth/sessions";
import { getUser } from "../../src/auth/users";
import { type Connection, openDatabase } from "../../src/db/open";
import { users } from "../../src/db/schema";
import type { MailMessage } from "../../src/mail/mail";

const BASE = "https://dict.example.org";
const PASSWORD = "correct horse battery";

/** Stands in for interface text: the key, then the parameter values (so links can be found). */
const TEXT = (key: string, params: Readonly<Record<string, string>> = {}) =>
    [key, ...Object.values(params)].join(" ");

function fakeMailer(): { sent: MailMessage[]; mailer: (m: MailMessage) => Promise<void> } {
    const sent: MailMessage[] = [];
    return { sent, mailer: async (m) => void sent.push(m) };
}

function tokenFrom(message: MailMessage | undefined, path: string): string {
    const m = message?.text.match(new RegExp(`${BASE}${path}\\?token=([A-Za-z0-9_-]+)`, "u"));
    const token = m?.[1];
    if (token === undefined) throw new Error("no token in mail");
    return token;
}

async function registered(): Promise<{ db: Connection; userId: number; sent: MailMessage[] }> {
    const db = openDatabase(":memory:");
    const { sent, mailer } = fakeMailer();
    const r = await startRegistration(
        db,
        mailer,
        TEXT,
        { username: "nayef", email: "n@example.org", password: PASSWORD },
        BASE,
        "1.1.1.1",
    );
    if (!r.ok) throw new Error("register failed");
    return { db, userId: r.user.id, sent };
}

describe("registration", () => {
    test("sends a verification link that verifies once", async () => {
        const { db, userId, sent } = await registered();
        expect(sent).toHaveLength(1);
        expect(sent[0]?.to).toBe("n@example.org");
        const token = tokenFrom(sent[0], "/verify/");
        expect(verifyEmail(db, token)).toBe(true);
        expect(verifyEmail(db, token)).toBe(false);
        expect(getUser(db, userId)?.emailVerifiedAt).not.toBeNull();
        const actions = listAudit(db, { userId, limit: 10, offset: 0 }).entries.map(
            (e) => e.action,
        );
        expect(actions).toEqual(["user.verify", "user.register"]);
    });

    test("invalid input sends nothing", async () => {
        const db = openDatabase(":memory:");
        const { sent, mailer } = fakeMailer();
        const r = await startRegistration(
            db,
            mailer,
            TEXT,
            { username: "x", email: "y", password: "z" },
            BASE,
            null,
        );
        expect(r.ok).toBe(false);
        expect(sent).toHaveLength(0);
    });
});

describe("login", () => {
    test("right password starts a session; wrong or unknown is invalid and logged", async () => {
        const { db, userId } = await registered();
        const limiter = new RateLimiter(10, 900_000);
        const ok = await login(db, "NAYEF", PASSWORD, "2.2.2.2", limiter);
        expect(ok.ok).toBe(true);
        if (ok.ok) expect(sessionUser(db, ok.token)?.id).toBe(userId);
        expect(await login(db, "nayef", "wrong password!", "2.2.2.2", limiter)).toEqual({
            ok: false,
            code: "invalid",
        });
        expect(await login(db, "nobody", PASSWORD, "2.2.2.2", limiter)).toEqual({
            ok: false,
            code: "invalid",
        });
        const failed = listAudit(db, { action: "user.login_failed", limit: 10, offset: 0 });
        expect(failed.total).toBe(2);
        expect(getUser(db, userId)?.lastLoginAt).not.toBeNull();
    });

    test("too many attempts are refused", async () => {
        const { db } = await registered();
        const limiter = new RateLimiter(2, 900_000);
        await login(db, "nayef", "bad password 1", "3.3.3.3", limiter);
        await login(db, "nayef", "bad password 2", "3.3.3.3", limiter);
        expect(await login(db, "nayef", PASSWORD, "3.3.3.3", limiter)).toEqual({
            ok: false,
            code: "rate",
        });
    });

    test("blocked and suspended accounts say so only after a correct password", async () => {
        const { db, userId } = await registered();
        const limiter = new RateLimiter(100, 900_000);
        db.update(users).set({ status: "blocked" }).where(eq(users.id, userId)).run();
        expect(await login(db, "nayef", "wrong password!", null, limiter)).toEqual({
            ok: false,
            code: "invalid",
        });
        expect(await login(db, "nayef", PASSWORD, null, limiter)).toEqual({
            ok: false,
            code: "blocked",
        });
        db.update(users)
            .set({ status: "suspended", suspended_until: "2000-01-01T00:00:00.000Z" })
            .where(eq(users.id, userId))
            .run();
        const after = await login(db, "nayef", PASSWORD, null, limiter);
        expect(after.ok).toBe(true);
        expect(getUser(db, userId)?.status).toBe("active");
    });
});

describe("password reset", () => {
    test("an unknown address sends nothing and returns like a known one", async () => {
        const { db } = await registered();
        const { sent, mailer } = fakeMailer();
        const limiter = new RateLimiter(10, 900_000);
        expect(
            await requestReset(db, mailer, TEXT, "nobody@example.org", BASE, null, limiter),
        ).toBeUndefined();
        expect(sent).toHaveLength(0);
        expect(
            await requestReset(db, mailer, TEXT, "N@Example.org", BASE, null, limiter),
        ).toBeUndefined();
        expect(sent).toHaveLength(1);
    });

    test("a reset checks the password first, then signs out every session", async () => {
        const { db, userId } = await registered();
        const { sent, mailer } = fakeMailer();
        const old = createSession(db, userId);
        await requestReset(
            db,
            mailer,
            TEXT,
            "n@example.org",
            BASE,
            null,
            new RateLimiter(10, 900_000),
        );
        const token = tokenFrom(sent[0], "/reset/");
        expect(await resetPassword(db, token, "short", null)).toEqual({
            ok: false,
            errors: ["password.short"],
        });
        expect(await resetPassword(db, token, "a brand new password", null)).toEqual({ ok: true });
        expect(await resetPassword(db, token, "another new password", null)).toEqual({
            ok: false,
            code: "token",
        });
        expect(sessionUser(db, old)).toBeNull();
        const r = await login(
            db,
            "nayef",
            "a brand new password",
            null,
            new RateLimiter(10, 900_000),
        );
        expect(r.ok).toBe(true);
    });
});

describe("changePassword", () => {
    test("needs the current password and returns a fresh session", async () => {
        const { db, userId } = await registered();
        const user = getUser(db, userId);
        if (user === null) throw new Error("missing");
        expect(await changePassword(db, user, "wrong", "a brand new password", null)).toEqual({
            ok: false,
            code: "wrong-password",
        });
        const r = await changePassword(db, user, PASSWORD, "a brand new password", null);
        expect(r.ok).toBe(true);
        if (r.ok && "token" in r) expect(sessionUser(db, r.token)?.id).toBe(userId);
    });
});
