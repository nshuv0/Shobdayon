import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { KeyError, lookupKey, parseKeys, seal, sealedWith, unseal } from "../../src/auth/crypto";

const K1 = randomBytes(32).toString("base64");
const K2 = randomBytes(32).toString("base64");
const one = parseKeys(`k1:${K1}`, "Production");
const two = parseKeys(`k2:${K2},k1:${K1}`, "Production");

describe("sealed values", () => {
    test("round trip, with a new nonce each time", () => {
        const a = seal("users.email", "রহিম@example.org", one);
        expect(a).toMatch(/^enc:k1:[A-Za-z0-9_-]+$/u);
        expect(a).not.toBe(seal("users.email", "রহিম@example.org", one));
        expect(unseal("users.email", a, one)).toBe("রহিম@example.org");
        expect(sealedWith(a)).toBe("k1");
    });

    test("a new current key still reads old values", () => {
        expect(two.current).toBe("k2");
        expect(unseal("users.email", seal("users.email", "a@b.org", one), two)).toBe("a@b.org");
    });

    test("changed, moved, plain, cut and unknown-key values are errors", () => {
        const s = seal("users.email", "a@b.org", two);
        // Change the first character of the data, not the last: its low bits may be padding.
        const at = "enc:k2:".length;
        const changed = s.slice(0, at) + (s[at] === "A" ? "B" : "A") + s.slice(at + 1);
        expect(() => unseal("users.email", changed, two)).toThrow(KeyError);
        expect(() => unseal("audit_log.ip", s, two)).toThrow(KeyError);
        expect(() => unseal("users.email", "a@b.org", two)).toThrow(KeyError);
        expect(() => unseal("users.email", "enc:k2:AAAA", two)).toThrow(KeyError);
        expect(() => unseal("users.email", s, one)).toThrow(/k2/u);
    });

    test("an email address is never mistaken for an encrypted value", () => {
        expect(sealedWith("enc:k1:abc@example.org")).toBeNull();
        expect(sealedWith("a@b.org")).toBeNull();
        expect(sealedWith("")).toBeNull();
    });
});

test("lookup keys are stable, and differ between keys and between columns", () => {
    const key = lookupKey("users.email_key", "a@b.org", one);
    expect(key).toMatch(/^k1:[0-9a-f]{64}$/u);
    expect(lookupKey("users.email_key", "a@b.org", one)).toBe(key);
    expect(lookupKey("users.email_key", "a@b.org", two)).not.toBe(key);
    expect(lookupKey("users.username_key", "a@b.org", one)).not.toBe(key);
});

describe("key settings", () => {
    const bad = ["k1", "k1:short", `K 1:${K1}`, `dev:${K1}`, `k1:${K1},k1:${K2}`, `k1:${K1}x`];

    test("Production needs a key; elsewhere a public development key stands in", () => {
        expect(() => parseKeys(undefined, "Production")).toThrow(/SHOBDAYON_DATA_KEYS/u);
        expect(() => parseKeys("  ", "production")).toThrow(KeyError);
        expect(parseKeys(undefined, "Development").current).toBe("dev");
    });

    test("values made with the development key can be read everywhere", () => {
        const s = seal("users.email", "a@b.org", parseKeys(undefined, "Development"));
        expect(unseal("users.email", s, one)).toBe("a@b.org");
    });

    test("bad settings are refused without showing the key", () => {
        for (const value of bad) {
            let message = "";
            try {
                parseKeys(value, "Production");
            } catch (e) {
                expect(e).toBeInstanceOf(KeyError);
                message = (e as Error).message;
            }
            expect(message).not.toBe("");
            expect(message).not.toContain(K1);
            expect(message).not.toContain(K2);
        }
    });
});
