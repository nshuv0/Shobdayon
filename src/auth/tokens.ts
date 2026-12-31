import { and, eq, gt, isNotNull, isNull, lte, or, type SQL } from "drizzle-orm";
import type { Db } from "../db/open";
import { email_tokens } from "../db/schema";
import { hashToken, randomToken } from "./sessions";

export type TokenPurpose = "verify" | "reset";

/** How long a link in an email stays valid. */
export const TOKEN_LIFETIME_MS: Readonly<Record<TokenPurpose, number>> = {
    verify: 24 * 3_600_000,
    reset: 3_600_000,
};

/**
 * A single-use token for an email link; returns the raw token (only its hash is stored). Also
 * deletes everyone's used and expired tokens, so they do not pile up.
 */
export function createEmailToken(
    db: Db,
    userId: number,
    purpose: TokenPurpose,
    now = new Date(),
): string {
    db.delete(email_tokens)
        .where(or(isNotNull(email_tokens.used_at), lte(email_tokens.expires_at, now.toISOString())))
        .run();
    const token = randomToken();
    db.insert(email_tokens)
        .values({
            token_hash: hashToken(token),
            user_id: userId,
            purpose,
            expires_at: new Date(now.getTime() + TOKEN_LIFETIME_MS[purpose]).toISOString(),
        })
        .run();
    return token;
}

/** Uses up a token. Its user ID, or null if unknown, used, expired or for another purpose. */
export function useEmailToken(
    db: Db,
    token: string,
    purpose: TokenPurpose,
    now = new Date(),
): number | null {
    const row = db
        .update(email_tokens)
        .set({ used_at: now.toISOString() })
        .where(liveToken(token, purpose, now))
        .returning({ user_id: email_tokens.user_id })
        .get();
    return row?.user_id ?? null;
}

/** The token's user ID without using it up (to check a form before consuming the link). */
export function peekEmailToken(
    db: Db,
    token: string,
    purpose: TokenPurpose,
    now = new Date(),
): number | null {
    const row = db
        .select({ user_id: email_tokens.user_id })
        .from(email_tokens)
        .where(liveToken(token, purpose, now))
        .get();
    return row?.user_id ?? null;
}

/** Matches a token that exists, is for this purpose, is unused and has not expired. */
function liveToken(token: string, purpose: TokenPurpose, now: Date): SQL | undefined {
    return and(
        eq(email_tokens.token_hash, hashToken(token)),
        eq(email_tokens.purpose, purpose),
        isNull(email_tokens.used_at),
        gt(email_tokens.expires_at, now.toISOString()),
    );
}
