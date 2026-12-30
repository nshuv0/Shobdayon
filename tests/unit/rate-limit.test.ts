import { describe, expect, test } from "bun:test";
import { login } from "../../src/auth/flows";
import { openDatabase } from "../../src/db/open";
import { RateLimiter, visitorKey } from "../../src/limits/rate-limit";
import {
    isTooLarge,
    MAX_REQUEST_BYTES,
    type RequestInfo,
    RequestLimits,
} from "../../src/limits/request-limits";

const MINUTE = 60_000;

const page = (over: Partial<RequestInfo> = {}): RequestInfo => ({
    method: "GET",
    search: false,
    userId: null,
    reviewer: false,
    ip: "203.0.113.7",
    ...over,
});

/** How many of `count` requests at one moment are served. */
function served(limits: RequestLimits, count: number, request: RequestInfo, now = 1000): number {
    let ok = 0;
    for (let i = 0; i < count; i++) if (limits.check(request, now) === "ok") ok++;
    return ok;
}

describe("visitorKey", () => {
    test("an IPv4 address is its own visitor", () => {
        expect(visitorKey("203.0.113.7")).toBe("203.0.113.7");
        expect(visitorKey("203.0.113.8")).not.toBe(visitorKey("203.0.113.7"));
    });

    test("IPv4 written as IPv6 is the IPv4 address, not one shared block", () => {
        expect(visitorKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
        expect(visitorKey("::FFFF:203.0.113.7")).toBe("203.0.113.7");
    });

    test("addresses in one IPv6 /64 are one visitor, however they are written", () => {
        const key = visitorKey("2001:db8:1:2:3:4:5:6");
        expect(visitorKey("2001:db8:1:2::1")).toBe(key);
        expect(visitorKey("2001:0DB8:0001:0002:ffff:ffff:ffff:ffff")).toBe(key);
        expect(visitorKey("2001:db8:1:3::1")).not.toBe(key);
    });

    test("a :: in the first half stands for the right number of zeros", () => {
        expect(visitorKey("2001:db8::1")).toBe(visitorKey("2001:db8:0:0:9:9:9:9"));
        expect(visitorKey("2001:db8::5:6:7:8:9")).toBe(visitorKey("2001:db8:0:5::"));
        expect(visitorKey("fe80::1%en0")).toBe(visitorKey("fe80::2"));
    });

    test("visitors with no known address share one key", () => {
        expect(visitorKey(null)).toBe("?");
    });
});

describe("RateLimiter", () => {
    test("forgets finished windows, so memory does not grow", () => {
        const limiter = new RateLimiter(1, MINUTE);
        for (let i = 0; i < 50; i++) limiter.hit(`ip:${i}`, 1000);
        expect(limiter.size).toBe(50);
        limiter.hit("ip:new", 1000 + MINUTE);
        expect(limiter.size).toBe(1);
    });
});

test("isTooLarge goes by the announced size", () => {
    expect(isTooLarge(null)).toBe(false);
    expect(isTooLarge(String(MAX_REQUEST_BYTES))).toBe(false);
    expect(isTooLarge(String(MAX_REQUEST_BYTES + 1))).toBe(true);
});

describe("RequestLimits", () => {
    test("serves 600 requests a minute, then refuses until the next minute", () => {
        const limits = new RequestLimits();
        expect(served(limits, 700, page())).toBe(600);
        expect(limits.check(page(), 1000 + MINUTE)).toBe("ok");
    });

    test("serves 300 searches a minute, and pages still open after that", () => {
        const limits = new RequestLimits();
        expect(served(limits, 350, page({ search: true }))).toBe(300);
        expect(limits.check(page(), 1000)).toBe("ok");
    });

    test("serves 30 form posts a minute, and pages still open after that", () => {
        const limits = new RequestLimits();
        expect(served(limits, 40, page({ method: "POST" }))).toBe(30);
        expect(limits.check(page(), 1000)).toBe("ok");
    });

    test("reviewers may post 120 times a minute, because checking a word is one post", () => {
        const limits = new RequestLimits();
        const post = page({ method: "POST", userId: 1, reviewer: true });
        expect(served(limits, 150, post)).toBe(120);
        expect(served(limits, 150, { ...post, userId: 2, reviewer: false })).toBe(30);
    });

    test("one visitor over the limit does not affect another", () => {
        const limits = new RequestLimits();
        served(limits, 700, page());
        expect(limits.check(page({ ip: "203.0.113.8" }), 1000)).toBe("ok");
    });

    test("signed-in people are counted by account, not by the address they share", () => {
        const limits = new RequestLimits();
        served(limits, 700, page());
        expect(limits.check(page({ userId: 1 }), 1000)).toBe("ok");
        expect(served(limits, 700, page({ userId: 2 }))).toBe(600);
        expect(limits.check(page({ userId: 2, ip: "198.51.100.1" }), 1000)).toBe("refused-again");
    });

    test("changing address inside an IPv6 /64 does not help", () => {
        const limits = new RequestLimits();
        let ok = 0;
        for (let i = 0; i < 700; i++) {
            const ip = `2001:db8:1:2::${i.toString(16)}`;
            if (limits.check(page({ ip }), 1000) === "ok") ok++;
        }
        expect(ok).toBe(600);
    });

    test("only a visitor's first refusal in a minute is marked for the log", () => {
        const limits = new RequestLimits();
        served(limits, 600, page());
        expect(limits.check(page(), 1000)).toBe("refused");
        expect(limits.check(page(), 1000)).toBe("refused-again");
        expect(limits.check(page({ method: "POST" }), 1000)).toBe("refused-again");
    });
});

describe("sign-in", () => {
    test("changing address inside an IPv6 /64 does not give more attempts", async () => {
        const db = openDatabase(":memory:");
        const limiter = new RateLimiter(2, MINUTE);
        const attempt = (ip: string) => login(db, "nobody", "wrong password!", ip, limiter);
        await attempt("2001:db8:1:2::1");
        await attempt("2001:db8:1:2::2");
        expect(await attempt("2001:db8:1:2::3")).toEqual({ ok: false, code: "rate" });
    });
});
