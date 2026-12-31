import { RateLimiter, visitorKey } from "./rate-limit";

export type RequestInfo = {
    method: string;
    /** A page that searches the words, which costs the most. */
    search: boolean;
    /** The signed-in account, or null. */
    userId: number | null;
    /** May review changes: checking words is one form post each. */
    reviewer: boolean;
    ip: string | null;
};

/** `refused-again` is every refusal after a visitor's first in a minute: not worth a log line. */
export type LimitResult = "ok" | "refused" | "refused-again";

/** Room for a few files in one save: a picture is at most 5 MB, a recording 2 MB. */
export const MAX_REQUEST_BYTES = 12 * 1024 * 1024;

const MINUTE = 60_000;
/** Generous, because many people can share one address (mobile networks, universities). */
const REQUESTS_PER_MINUTE = 600;
/** The search box asks while someone types, several times a second. */
const SEARCHES_PER_MINUTE = 300;
const POSTS_PER_MINUTE = 30;
const REVIEWER_POSTS_PER_MINUTE = 120;

/** Whether a request says (in `Content-Length`) that it is bigger than the site accepts. */
export function isTooLarge(contentLength: string | null): boolean {
    return Number(contentLength ?? 0) > MAX_REQUEST_BYTES;
}

/** Limits every request by account when signed in, otherwise by IP address. */
export class RequestLimits {
    readonly #all = new RateLimiter(REQUESTS_PER_MINUTE, MINUTE);
    readonly #searches = new RateLimiter(SEARCHES_PER_MINUTE, MINUTE);
    readonly #posts = new RateLimiter(POSTS_PER_MINUTE, MINUTE);
    readonly #reviewerPosts = new RateLimiter(REVIEWER_POSTS_PER_MINUTE, MINUTE);
    readonly #refusals = new RateLimiter(1, MINUTE);

    check(request: RequestInfo, now = Date.now()): LimitResult {
        const key =
            request.userId === null ? `ip:${visitorKey(request.ip)}` : `user:${request.userId}`;
        const posts = request.reviewer ? this.#reviewerPosts : this.#posts;
        const allowed =
            this.#all.hit(key, now) &&
            (!request.search || this.#searches.hit(key, now)) &&
            (request.method !== "POST" || posts.hit(key, now));
        if (allowed) return "ok";
        return this.#refusals.hit(key, now) ? "refused" : "refused-again";
    }
}
