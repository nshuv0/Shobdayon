import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
    createSession,
    deleteSession,
    deleteUserSessions,
    sessionUser,
} from "../../src/auth/sessions";
import { createEmailToken, useEmailToken } from "../../src/auth/tokens";
import { markVerified, registerUser } from "../../src/auth/users";
import { type Connection, openDatabase } from "../../src/db/open";
import { email_tokens, sessions, users } from "../../src/db/schema";
import { RateLimiter } from "../../src/limits/rate-limit";

const T0 = new Date("2026-01-01T00:00:00Z");
const at = (days: number) => new Date(T0.getTime() + days * 86_400_000);

async function setup(): Promise<{ db: Connection; userId: number }> {
    const db = openDatabase(":memory:");
    const r = await registerUser(db, {
        username: "nayef",
        email: "n@example.org",
        password: "correct horse battery",
    });
    if (!r.ok) throw new Error("register failed");
    markVerified(db, r.user.id, T0);
    return { db, userId: r.user.id };
}

describe("sessions", () => {
    test("only the hash is stored, and the token finds the user", async () => {
        const { db, userId } = await setup();
        const token = createSession(db, userId, T0);
        const row = db.select({ id_hash: sessions.id_hash }).from(sessions).get();
        expect(row?.id_hash).not.toBe(token);
        expect(row?.id_hash).toMatch(/^[0-9a-f]{64}$/u);
        expect(sessionUser(db, token, at(1))?.id).toBe(userId);
        expect(sessionUser(db, "not-a-token", at(1))).toBeNull();
    });

    test("expires after 30 days unless used; use extends it", async () => {
        const { db, userId } = await setup();
        const idle = createSession(db, userId, T0);
        expect(sessionUser(db, idle, at(31))).toBeNull();
        const used = createSession(db, userId, T0);
        expect(sessionUser(db, used, at(20))?.id).toBe(userId);
        expect(sessionUser(db, used, at(45))?.id).toBe(userId);
        expect(sessionUser(db, used, at(76))).toBeNull();
    });

    test("a suspended user has no session user; sign-out deletes sessions", async () => {
        const { db, userId } = await setup();
        const a = createSession(db, userId, T0);
        const b = createSession(db, userId, T0);
        db.update(users)
            .set({ status: "suspended", suspended_until: at(5).toISOString() })
            .where(eq(users.id, userId))
            .run();
        expect(sessionUser(db, a, at(1))).toBeNull();
        expect(sessionUser(db, a, at(6))?.id).toBe(userId);
        deleteSession(db, a);
        expect(sessionUser(db, a, at(6))).toBeNull();
        deleteUserSessions(db, userId);
        expect(sessionUser(db, b, at(6))).toBeNull();
    });
});

describe("email tokens", () => {
    test("work once, for their purpose, before they expire", async () => {
        const { db, userId } = await setup();
        const verify = createEmailToken(db, userId, "verify", T0);
        expect(useEmailToken(db, verify, "reset", T0)).toBeNull();
        expect(useEmailToken(db, verify, "verify", T0)).toBe(userId);
        expect(useEmailToken(db, verify, "verify", T0)).toBeNull();
        const reset = createEmailToken(db, userId, "reset", T0);
        expect(useEmailToken(db, reset, "reset", new Date(T0.getTime() + 3_600_001))).toBeNull();
        const verify2 = createEmailToken(db, userId, "verify", T0);
        expect(useEmailToken(db, verify2, "verify", new Date(T0.getTime() + 23 * 3_600_000))).toBe(
            userId,
        );
    });
});

test("a new session or email link clears out finished ones", async () => {
    const { db, userId } = await setup();
    createSession(db, userId, T0);
    const live = createSession(db, userId, at(20));
    createSession(db, userId, at(31));
    expect(db.select().from(sessions).all()).toHaveLength(2);
    expect(sessionUser(db, live, at(31))?.id).toBe(userId);

    const used = createEmailToken(db, userId, "verify", T0);
    useEmailToken(db, used, "verify", T0);
    createEmailToken(db, userId, "reset", T0);
    const open = createEmailToken(db, userId, "verify", at(0.5));
    createEmailToken(db, userId, "reset", at(0.6));
    expect(db.select().from(email_tokens).all()).toHaveLength(2);
    expect(useEmailToken(db, open, "verify", at(0.7))).toBe(userId);
});

describe("RateLimiter", () => {
    test("allows 10 attempts per window, then refuses until the window ends", () => {
        const limiter = new RateLimiter(10, 15 * 60_000);
        for (let i = 0; i < 10; i++) expect(limiter.hit("login:ip:1", 1000 + i)).toBe(true);
        expect(limiter.hit("login:ip:1", 2000)).toBe(false);
        expect(limiter.hit("login:ip:2", 2000)).toBe(true);
        expect(limiter.hit("login:ip:1", 1000 + 15 * 60_000)).toBe(true);
    });
});
