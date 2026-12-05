import type { Database } from "bun:sqlite";
import { getUser, isUsable, type User } from "./users";

/** Session lifetime; using a session that is more than a day old extends it. */
export const SESSION_DAYS = 30;

const DAY_MS = 86_400_000;

/** Starts a session and returns the raw token for the cookie (only its hash is stored). */
export function createSession(db: Database, userId: number, now = new Date()): string {
    const token = randomToken();
    db.query(
        "INSERT INTO sessions (id_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    ).run(hashToken(token), userId, now.toISOString(), now.toISOString(), expiry(now));
    return token;
}

/** The signed-in user, or null if the session is unknown, expired, or the account is not usable. */
export function sessionUser(db: Database, token: string, now = new Date()): User | null {
    const id = hashToken(token);
    const row = db
        .query<{ user_id: number; last_seen_at: string; expires_at: string }, [string]>(
            "SELECT user_id, last_seen_at, expires_at FROM sessions WHERE id_hash = ?",
        )
        .get(id);
    if (row === null) return null;
    if (row.expires_at <= now.toISOString()) {
        db.query("DELETE FROM sessions WHERE id_hash = ?").run(id);
        return null;
    }
    const user = getUser(db, row.user_id);
    if (user === null || !isUsable(user, now)) return null;
    if (now.getTime() - Date.parse(row.last_seen_at) > DAY_MS) {
        db.query("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id_hash = ?").run(
            now.toISOString(),
            expiry(now),
            id,
        );
    }
    return user;
}

export function deleteSession(db: Database, token: string): void {
    db.query("DELETE FROM sessions WHERE id_hash = ?").run(hashToken(token));
}

/** Signs a person out everywhere. */
export function deleteUserSessions(db: Database, userId: number): void {
    db.query("DELETE FROM sessions WHERE user_id = ?").run(userId);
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
