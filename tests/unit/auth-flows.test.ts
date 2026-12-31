import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { listAudit } from "../../src/auth/audit";
import {
    ACCOUNT_ATTEMPTS,
    changePassword,
    login,
    requestReset,
    requestVerification,
    resetPassword,
    sendVerification,
    startRegistration,
    verifyEmail,
} from "../../src/auth/flows";
import { createSession, sessionUser } from "../../src/auth/sessions";
import { createEmailToken, peekEmailToken } from "../../src/auth/tokens";
import { getUser } from "../../src/auth/users";
import { type Connection, openDatabase } from "../../src/db/open";
import { audit_log, sessions, users } from "../../src/db/schema";
import { RateLimiter } from "../../src/limits/rate-limit";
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

async function registered(
    verified = true,
): Promise<{ db: Connection; userId: number; sent: MailMessage[] }> {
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
    if (verified) verifyEmail(db, tokenFrom(sent[0], "/verify/"));
    return { db, userId: r.user.id, sent };
}

describe("registration", () => {
    test("sends a verification link that verifies once", async () => {
        const { db, userId, sent } = await registered(false);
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

    test("a failed sign-in keeps the IP and the typed name encrypted", async () => {
        const db = openDatabase(":memory:");
        const limiter = new RateLimiter(10, 900_000);
        await login(db, "someone@example.org", "wrong password!", "203.0.113.7", limiter);
        const raw = db.select().from(audit_log).get();
        expect(raw?.ip).toMatch(/^enc:dev:/u);
        expect(raw?.details).toMatch(/^"enc:dev:/u);
        expect(listAudit(db, { limit: 1, offset: 0 }).entries[0]).toMatchObject({
            ip: "203.0.113.7",
            details: { login: "someone@example.org" },
        });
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

    test("one address cannot lock an account for everyone else", async () => {
        const { db } = await registered();
        const limiter = new RateLimiter(3, 900_000);
        for (let i = 0; i < 4; i++) await login(db, "nayef", "bad password", "3.3.3.3", limiter);
        expect((await login(db, "nayef", PASSWORD, "4.4.4.4", limiter)).ok).toBe(true);
    });

    test("guesses from many addresses stop, alike for known and unknown names", async () => {
        const { db } = await registered();
        const limiter = new RateLimiter(3, 900_000);
        for (const name of ["nayef", "nobody"]) {
            // At once, to keep the test short; attempts are counted in the order made.
            const tries = Array.from({ length: ACCOUNT_ATTEMPTS + 1 }, (_, i) =>
                login(db, name, "bad password", `10.0.0.${i}`, limiter),
            );
            const codes = (await Promise.all(tries)).map((r) => (r.ok ? "ok" : r.code));
            expect(codes.indexOf("rate")).toBe(ACCOUNT_ATTEMPTS);
        }
    }, 60_000);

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

    test("the answer does not wait for the mail server, which would show who has an account", async () => {
        const { db } = await registered(false);
        const started: string[] = [];
        const stuck = (m: MailMessage) => {
            started.push(m.to);
            return new Promise<void>(() => {});
        };
        const answered = (work: Promise<void>) =>
            Promise.race([work.then(() => "answered"), Bun.sleep(1000).then(() => "waiting")]);
        const limiter = new RateLimiter(10, 900_000);
        const email = "n@example.org";
        expect(await answered(requestReset(db, stuck, TEXT, email, BASE, null, limiter))).toBe(
            "answered",
        );
        expect(
            await answered(requestVerification(db, stuck, TEXT, email, BASE, null, limiter)),
        ).toBe("answered");
        expect(started).toEqual([email, email]);
    });

    test("only one concurrent reset can complete, and verification tokens survive", async () => {
        const { db, userId } = await registered();
        const a = createEmailToken(db, userId, "reset"),
            b = createEmailToken(db, userId, "reset");
        const verify = createEmailToken(db, userId, "verify");
        const results = await Promise.all([
            resetPassword(db, a, "another long password", null),
            resetPassword(db, b, "a different password", null),
        ]);
        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expect(results).toContainEqual({ ok: false, code: "token" });
        expect(peekEmailToken(db, verify, "verify")).toBe(userId);
        expect(peekEmailToken(db, a, "reset")).toBeNull();
        expect(peekEmailToken(db, b, "reset")).toBeNull();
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
        const pending = createEmailToken(db, userId, "reset");
        const r = await changePassword(db, user, PASSWORD, "a brand new password", null);
        expect(peekEmailToken(db, pending, "reset")).toBeNull();
        expect(r.ok).toBe(true);
        if (r.ok && "token" in r) expect(sessionUser(db, r.token)?.id).toBe(userId);
    });
});

test("a failed email leaves registration recoverable and reset responses private", async () => {
    const db = openDatabase(":memory:");
    const failed = async (message: MailMessage) => {
        throw new Error(message.text);
    };
    try {
        const input = { username: "nayef", email: "n@example.org", password: PASSWORD };
        const result = await startRegistration(db, failed, TEXT, input, BASE, null);
        if (!result.ok) throw new Error("registration failed");
        expect(result.verificationSent).toBe(false);
        const { mailer, sent } = fakeMailer();
        expect(await sendVerification(db, mailer, TEXT, result.user, BASE)).toBe(true);
        expect(verifyEmail(db, tokenFrom(sent[0], "/verify/"))).toBe(true);
        const limiter = new RateLimiter(10, 900_000);
        for (const email of [input.email, "nobody@example.org"]) {
            expect(
                await requestReset(db, failed, TEXT, email, BASE, null, limiter),
            ).toBeUndefined();
        }
    } finally {
        db.$client.close();
    }
});

test("verification gates both sign-in names and legacy sessions, even after a reset", async () => {
    const { db, userId, sent } = await registered(false);
    const limiter = new RateLimiter(10, 900000);
    const legacy = createSession(db, userId);
    const other = createSession(db, userId);
    expect(sessionUser(db, legacy)).toBeNull();
    expect(db.select().from(sessions).all()).toHaveLength(2);
    expect(await login(db, "nayef", "wrong password", null, limiter)).toEqual({
        ok: false,
        code: "invalid",
    });
    for (const name of ["nayef", "n@example.org"]) {
        expect(await login(db, name, PASSWORD, null, limiter)).toEqual({
            ok: false,
            code: "unverified",
        });
    }
    expect(getUser(db, userId)?.lastLoginAt).toBeNull();
    const reset = fakeMailer();
    await requestReset(db, reset.mailer, TEXT, "n@example.org", BASE, null, limiter);
    const next = "new password for test";
    expect(await resetPassword(db, tokenFrom(reset.sent[0], "/reset/"), next, null)).toEqual({
        ok: true,
    });
    expect(await login(db, "nayef", next, null, limiter)).toEqual({
        ok: false,
        code: "unverified",
    });
    const old = createSession(db, userId);
    expect(verifyEmail(db, tokenFrom(sent[0], "/verify/"))).toBe(true);
    for (const cookie of [legacy, other, old]) expect(sessionUser(db, cookie)).toBeNull();
    expect((await login(db, "nayef", next, null, limiter)).ok).toBe(true);
    db.$client.close();
});

test("public resend limits requests and skips unknown and verified addresses", async () => {
    const { db } = await registered(false);
    const { sent, mailer } = fakeMailer();
    const limiter = new RateLimiter(1, 900000);
    const request = (email: string, ip: string) =>
        requestVerification(db, mailer, TEXT, email, BASE, ip, limiter);
    await request("unknown@example.org", "1");
    await request("n@example.org", "1");
    expect(sent).toHaveLength(0);
    await request("N@example.org", "2");
    await request("n@example.org", "3");
    expect(sent).toHaveLength(1);
    expect(verifyEmail(db, tokenFrom(sent[0], "/verify/"))).toBe(true);
    await requestVerification(
        db,
        mailer,
        TEXT,
        "n@example.org",
        BASE,
        null,
        new RateLimiter(10, 900000),
    );
    expect(sent).toHaveLength(1);
    db.$client.close();
});
