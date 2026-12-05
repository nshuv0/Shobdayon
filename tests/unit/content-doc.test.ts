import { describe, expect, test } from "bun:test";
import { DOC_LIMITS, isBlank, parseDoc, parseDocJson, renderDoc } from "../../src/content/doc";

const para = (text: string, marks: unknown[] = []) => ({
    type: "paragraph",
    content: [{ type: "text", text, marks }],
});

describe("parseDoc", () => {
    test("keeps known blocks and marks and rebuilds them in a fixed shape", () => {
        const doc = parseDoc({
            type: "doc",
            content: [
                {
                    type: "heading",
                    attrs: { level: 2, extra: "x" },
                    content: [{ type: "text", text: "বাংলা" }],
                },
                para("a", [{ type: "italic" }, { type: "bold" }]),
                {
                    type: "orderedList",
                    attrs: { start: 3, type: null },
                    content: [{ type: "listItem", content: [para("one")] }],
                },
            ],
        });
        expect(doc).not.toBeNull();
        const html = renderDoc(doc ?? { type: "doc", content: [] });
        expect(html).toBe(
            '<h2>বাংলা</h2><p><strong><em>a</em></strong></p><ol start="3"><li><p>one</p></li></ol>',
        );
    });

    test("rejects unknown nodes, marks and bad structure", () => {
        const wrap = (content: unknown[]) => ({ type: "doc", content });
        expect(parseDoc(wrap([{ type: "script" }]))).toBeNull();
        expect(parseDoc(wrap([{ type: "codeBlock", content: [] }]))).toBeNull();
        expect(parseDoc(wrap([para("x", [{ type: "strike" }])]))).toBeNull();
        expect(parseDoc(wrap([{ type: "heading", attrs: { level: 1 }, content: [] }]))).toBeNull();
        expect(parseDoc(wrap([{ type: "paragraph", content: [{ type: "image" }] }]))).toBeNull();
        expect(parseDoc({ type: "paragraph" })).toBeNull();
        expect(parseDoc("text")).toBeNull();
        expect(parseDoc(null)).toBeNull();
    });

    test("drops unsafe links but keeps their text", () => {
        const doc = parseDoc({
            type: "doc",
            content: [
                para("bad", [{ type: "link", attrs: { href: "javascript:alert(1)" } }]),
                para("data", [{ type: "link", attrs: { href: "data:text/html,x" } }]),
                para("protocol-relative", [{ type: "link", attrs: { href: "//evil.example" } }]),
                para("ok", [{ type: "link", attrs: { href: "https://example.org/a?b=1&c=2" } }]),
                para("inside", [{ type: "link", attrs: { href: "/browse/" } }]),
            ],
        });
        const html = renderDoc(doc ?? { type: "doc", content: [] });
        expect(html).not.toContain("javascript");
        expect(html).not.toContain("data:");
        expect(html).not.toContain("evil.example");
        expect(html).toContain("<p>bad</p>");
        expect(html).toContain(
            '<a href="https://example.org/a?b=1&amp;c=2" rel="noopener nofollow">ok</a>',
        );
        expect(html).toContain('<a href="/browse/">inside</a>');
    });

    test("escapes text and normalises to NFC without touching joiners", () => {
        const doc = parseDoc({
            type: "doc",
            content: [para('<b onclick="x">&\'</b>'), para("\u09a6\u09c7\u09b8\u09c7\u200d")],
        });
        const html = renderDoc(doc ?? { type: "doc", content: [] });
        expect(html).toContain("&lt;b onclick=&quot;x&quot;&gt;&amp;&#39;&lt;/b&gt;");
        expect(html).toContain("\u200d");
        // The precomposed \u09dc is rewritten as its NFC form, \u09a1\u09bc.
        const precomposed = parseDoc({ type: "doc", content: [para("\u09dc")] });
        expect(JSON.stringify(precomposed)).toContain("\u09a1\u09bc");
    });

    test("limits depth and size", () => {
        let node: unknown = para("deep");
        for (let i = 0; i < DOC_LIMITS.depth + 2; i++) {
            node = { type: "blockquote", content: [node] };
        }
        expect(parseDoc({ type: "doc", content: [node] })).toBeNull();
        expect(
            parseDocJson(`{"type":"doc","content":[],"pad":"${"x".repeat(DOC_LIMITS.chars)}"}`),
        ).toBeNull();
        expect(parseDocJson("not json")).toBeNull();
    });
});

describe("the stored form", () => {
    test("parses back to itself, so a saved page can be read and edited again", () => {
        const first = parseDoc({
            type: "doc",
            content: [
                { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "h" }] },
                para("a", [
                    { type: "link", attrs: { href: "https://example.org" } },
                    { type: "bold" },
                ]),
                {
                    type: "orderedList",
                    attrs: { start: 2 },
                    content: [{ type: "listItem", content: [para("x")] }],
                },
            ],
        });
        expect(first).not.toBeNull();
        expect(parseDoc(JSON.parse(JSON.stringify(first)))).toEqual(first);
    });
});

describe("isBlank", () => {
    test("is true without text, even with empty paragraphs and rules", () => {
        const empty = parseDoc({
            type: "doc",
            content: [{ type: "paragraph" }, { type: "horizontalRule" }, para("  ")],
        });
        expect(empty && isBlank(empty)).toBe(true);
        const full = parseDoc({ type: "doc", content: [para("বাংলা")] });
        expect(full && isBlank(full)).toBe(false);
    });
});
