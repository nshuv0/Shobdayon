/**
 * Fixed-window attempt counter, in memory (one server). Keys are an action plus an IP or an
 * account, for example `login:ip:1.2.3.4`.
 */
export class RateLimiter {
    readonly #limit: number;
    readonly #windowMs: number;
    readonly #hits = new Map<string, { start: number; count: number }>();
    #swept = 0;

    constructor(limit: number, windowMs: number) {
        this.#limit = limit;
        this.#windowMs = windowMs;
    }

    /** Keys held in memory. */
    get size(): number {
        return this.#hits.size;
    }

    /**
     * Counts an attempt; false once the key is over the limit for the current window. `limit`
     * replaces the counter's own, always the same one for a key.
     */
    hit(key: string, now = Date.now(), limit = this.#limit): boolean {
        const entry = this.#hits.get(key);
        if (entry === undefined || now - entry.start >= this.#windowMs) {
            this.#hits.set(key, { start: now, count: 1 });
            this.#sweep(now);
            return true;
        }
        entry.count++;
        return entry.count <= limit;
    }

    /** Drops finished windows, once per window: a flood of new keys must not make each one slow. */
    #sweep(now: number): void {
        if (now - this.#swept < this.#windowMs) return;
        this.#swept = now;
        for (const [key, e] of this.#hits) {
            if (now - e.start >= this.#windowMs) this.#hits.delete(key);
        }
    }
}

/**
 * What an address counts as. IPv6 counts by /64, the block one connection gets, because its owner
 * can change address inside it freely.
 */
export function visitorKey(ip: string | null): string {
    if (ip === null) return "?";
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/iu.exec(ip)?.[1];
    if (mapped !== undefined) return mapped;
    if (!ip.includes(":")) return ip;
    const [head = "", tail] = ip.replace(/%.*$/u, "").split("::");
    const left = head.split(":").filter((g) => g !== "");
    const right = (tail ?? "").split(":").filter((g) => g !== "");
    const zeros = Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0");
    const block = [...left, ...zeros, ...right].slice(0, 4);
    return `${block.map((g) => g.toLowerCase().replace(/^0+(?=.)/u, "")).join(":")}::/64`;
}
