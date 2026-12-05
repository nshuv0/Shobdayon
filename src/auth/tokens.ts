import type { Database } from "bun:sqlite";
import { hashToken, randomToken } from "./sessions";

export type TokenPurpose = "verify" | "reset";

/** How long a link in an email stays valid. */
export const TOKEN_LIFETIME_MS: Readonly<Record<TokenPurpose, number>> = {
    verify: 24 * 3_600_000,
    reset: 3_600_000,
};

/** A single-use token for an email link; returns the raw token (only its hash is stored). */
export function createEmailToken(
    db: Database,
    userId: number,
    purpose: TokenPurpose,
    now = new Date(),
): string {
    const token = randomToken();
    db.query(
        "INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)",
    ).run(
        hashToken(token),
        userId,
        purpose,
        new Date(now.getTime() + TOKEN_LIFETIME_MS[purpose]).toISOString(),
    );
    return token;
}

/** Uses a token: returns its user ID and marks it used, or null if unknown, used, expired or for another purpose. */
export function useEmailToken(
    db: Database,
    token: string,
    purpose: TokenPurpose,
    now = new Date(),
): number | null {
    const row = db
        .query<{ user_id: number }, [string, string, string]>(
            `UPDATE email_tokens SET used_at = ?3
             WHERE token_hash = ?1 AND purpose = ?2 AND used_at IS NULL AND expires_at > ?3
             RETURNING user_id`,
        )
        .get(hashToken(token), purpose, now.toISOString());
    return row?.user_id ?? null;
}

/** The token's user ID without using it up (to check a form before consuming the link). */
export function peekEmailToken(
    db: Database,
    token: string,
    purpose: TokenPurpose,
    now = new Date(),
): number | null {
    const row = db
        .query<{ user_id: number }, [string, string, string]>(
            `SELECT user_id FROM email_tokens
             WHERE token_hash = ?1 AND purpose = ?2 AND used_at IS NULL AND expires_at > ?3`,
        )
        .get(hashToken(token), purpose, now.toISOString());
    return row?.user_id ?? null;
}
