import { eq, lte } from "drizzle-orm";
import type { Db } from "../db/open";
import { sessions } from "../db/schema";
import { getUser, isUsable, type User } from "./users";

/** Session lifetime; using a session that is more than a day old extends it. */
export const SESSION_DAYS = 30;

const DAY_MS = 86_400_000;

/**
 * Starts a session and returns the raw token for the cookie (only its hash is stored). Also
 * deletes everyone's expired sessions, so they do not pile up.
 */
export function createSession(db: Db, userId: number, now = new Date()): string {
    db.delete(sessions).where(lte(sessions.expires_at, now.toISOString())).run();
    const token = randomToken();
    db.insert(sessions)
        .values({
            id_hash: hashToken(token),
            user_id: userId,
            created_at: now.toISOString(),
            last_seen_at: now.toISOString(),
            expires_at: expiry(now),
        })
        .run();
    return token;
}

/** The signed-in user; null if the session is unknown or expired or its account may not sign in. */
export function sessionUser(db: Db, token: string, now = new Date()): User | null {
    const id = hashToken(token);
    const row = db
        .select({
            user_id: sessions.user_id,
            last_seen_at: sessions.last_seen_at,
            expires_at: sessions.expires_at,
        })
        .from(sessions)
        .where(eq(sessions.id_hash, id))
        .get();
    if (row === undefined) return null;
    if (row.expires_at <= now.toISOString()) {
        db.delete(sessions).where(eq(sessions.id_hash, id)).run();
        return null;
    }
    const user = getUser(db, row.user_id);
    if (user === null || user.emailVerifiedAt === null || !isUsable(user, now)) return null;
    if (now.getTime() - Date.parse(row.last_seen_at) > DAY_MS) {
        db.update(sessions)
            .set({ last_seen_at: now.toISOString(), expires_at: expiry(now) })
            .where(eq(sessions.id_hash, id))
            .run();
    }
    return user;
}

export function deleteSession(db: Db, token: string): void {
    db.delete(sessions)
        .where(eq(sessions.id_hash, hashToken(token)))
        .run();
}

/** Signs a person out everywhere. */
export function deleteUserSessions(db: Db, userId: number): void {
    db.delete(sessions).where(eq(sessions.user_id, userId)).run();
}

/** 32 random bytes, base64url. */
export function randomToken(): string {
    return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

/** SHA-256 hex: what is stored for session and email tokens. */
export function hashToken(token: string): string {
    return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

function expiry(now: Date): string {
    return new Date(now.getTime() + SESSION_DAYS * DAY_MS).toISOString();
}
