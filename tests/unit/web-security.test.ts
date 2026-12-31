import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { READY_SCRIPT, ROOT_SCRIPT, safeNext, secure } from "../../web/src/lib/security";

describe("safeNext", () => {
    test("keeps a path on this site", () => {
        for (const path of ["/", "/word/bn-000001/edit/?view=full#sec", "/?q=%E0%A6%9C"]) {
            expect(safeNext(path)).toBe(path);
        }
    });

    test("never leads to another site", () => {
        for (const value of [
            "https://evil.example/",
            "//evil.example/",
            "/\\evil.example/",
            "/\t/evil.example/",
            "\\/evil.example/",
            "javascript:alert(1)",
            "word/",
            "",
            null,
            undefined,
        ]) {
            expect(safeNext(value)).toBe("/");
        }
    });
});

describe("secure", () => {
    const policy = (r: Response) => r.headers.get("content-security-policy") ?? "";

    test("a page gets the policy and the other headers", () => {
        const { headers } = secure(new Response("x", { headers: { "content-type": "text/html" } }));
        expect(headers.get("x-content-type-options")).toBe("nosniff");
        expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
        const csp = headers.get("content-security-policy");
        expect(csp).toContain("frame-ancestors 'none'");
        expect(csp).toContain("object-src 'none'");
        // The build writes small fonts into the CSS.
        expect(csp).toContain("font-src 'self' data:");
    });

    test("scripts run only from this site, plus the layout's two by hash", () => {
        const scripts = policy(secure(new Response("x")))
            .split("; ")
            .find((d) => d.startsWith("script-src "));
        const hash = (s: string) =>
            `'sha256-${new Bun.CryptoHasher("sha256").update(s).digest("base64")}'`;
        expect(scripts).toBe(`script-src 'self' ${hash(ROOT_SCRIPT)} ${hash(READY_SCRIPT)}`);
    });

    test("a policy the response already has stays", () => {
        const media = new Response("x", { headers: { "content-security-policy": "sandbox" } });
        expect(policy(secure(media))).toBe("sandbox");
    });

    test("no page has an inline script the policy would block", () => {
        for (const path of new Bun.Glob("web/src/**/*.astro").scanSync()) {
            const source = readFileSync(path, "utf8");
            const inline = source.match(
                /<script is:inline(?! set:html=\{(?:ROOT|READY)_SCRIPT\})/gu,
            );
            expect([path, inline]).toEqual([path, null]);
            expect([path, source.match(/\son[a-z]+=["{]/gu)]).toEqual([path, null]);
        }
    });
});
