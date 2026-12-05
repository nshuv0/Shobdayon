/**
 * Fixed-window attempt counter, in memory (one server). Keys are an action plus an IP or an
 * account, for example `login:ip:1.2.3.4`.
 */
export class RateLimiter {
    readonly #limit: number;
    readonly #windowMs: number;
    readonly #hits = new Map<string, { start: number; count: number }>();

    constructor(limit: number, windowMs: number) {
        this.#limit = limit;
        this.#windowMs = windowMs;
    }

    /** Counts an attempt; false once the key is over its limit for the current window. */
    hit(key: string, now = Date.now()): boolean {
        const entry = this.#hits.get(key);
        if (entry === undefined || now - entry.start >= this.#windowMs) {
            this.#hits.set(key, { start: now, count: 1 });
            this.#sweep(now);
            return true;
        }
        entry.count++;
        return entry.count <= this.#limit;
    }

    /** Drops finished windows so memory stays bounded. */
    #sweep(now: number): void {
        if (this.#hits.size < 10_000) return;
        for (const [key, e] of this.#hits) {
            if (now - e.start >= this.#windowMs) this.#hits.delete(key);
        }
    }
}
