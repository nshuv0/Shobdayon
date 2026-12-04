import { describe, expect, test } from "bun:test";
import {
    comparisonKey,
    findInvalidChars,
    findSuspicious,
    hasBengaliChar,
    isNfc,
} from "../../src/text/unicode";

const noNl = { allowNewline: false };

describe("isNfc", () => {
    test("YA with nukta: precomposed U+09DF is not NFC", () => {
        expect(isNfc("\u09DF")).toBe(false);
        expect(isNfc("\u09AF\u09BC")).toBe(true);
    });
    test("DDA with nukta", () => {
        expect(isNfc("\u09DC")).toBe(false);
        expect(isNfc("\u09A1\u09BC")).toBe(true);
    });
    test("DDHA with nukta", () => {
        expect(isNfc("\u09DD")).toBe(false);
        expect(isNfc("\u09A2\u09BC")).toBe(true);
    });
    test("KA + O vowel sign", () => {
        expect(isNfc("\u0995\u09C7\u09BE")).toBe(false);
        expect(isNfc("\u0995\u09CB")).toBe(true);
    });
    test("AU vowel sign", () => {
        expect(isNfc("\u09C7\u09D7")).toBe(false);
        expect(isNfc("\u09CC")).toBe(true);
    });
    test("khanda ta is not ta + virama + ZWJ", () => {
        expect("\u09CE".normalize("NFC")).not.toBe("\u09A4\u09CD\u200D".normalize("NFC"));
    });
});

describe("findSuspicious", () => {
    test("ra + ZWJ + ya-phala (rab) has no findings", () => {
        expect(findSuspicious("\u09B0\u200D\u09CD\u09AF\u09BE\u09AC")).toEqual([]);
    });
    test("zero-width space", () => {
        expect(findSuspicious("\u200B")).toEqual([{ index: 0, kind: "zero-width-space" }]);
    });
    test("bom", () => {
        expect(findSuspicious("\uFEFF")).toEqual([{ index: 0, kind: "bom" }]);
    });
    test("soft hyphen", () => {
        expect(findSuspicious("\u00AD")).toEqual([{ index: 0, kind: "soft-hyphen" }]);
    });
    test("joiner not adjacent to Bengali", () => {
        expect(findSuspicious("a\u200Cb")).toEqual([
            { index: 1, kind: "joiner-not-adjacent-bengali" },
        ]);
    });
    test("joiner adjacent only after is fine", () => {
        expect(findSuspicious("a\u200D\u09B0")).toEqual([]);
    });
    test("edge whitespace", () => {
        const kinds = findSuspicious(" \u09AE\u09BE\u09A5\u09BE").map((f) => f.kind);
        expect(kinds).toContain("edge-whitespace");
        const trailing = findSuspicious("\u09AE\u09BE\u09A5\u09BE ").map((f) => f.kind);
        expect(trailing).toContain("edge-whitespace");
    });
    test("repeated spaces", () => {
        const kinds = findSuspicious(
            "\u09AE\u09BE\u09A5\u09BE  \u09AC\u09CD\u09AF\u09A5\u09BE",
        ).map((f) => f.kind);
        expect(kinds).toEqual(["repeated-spaces"]);
    });
    test("paragraph breaks are not repeated spaces; horizontal runs are", () => {
        expect(findSuspicious("a\n\nb")).toEqual([]);
        expect(findSuspicious("a\n\n\nb")).toEqual([]);
        expect(findSuspicious("a  b")).toEqual([{ index: 1, kind: "repeated-spaces" }]);
        expect(findSuspicious("a\n  b")).toEqual([{ index: 2, kind: "repeated-spaces" }]);
        expect(findSuspicious("a\u00A0\u00A0b")).toEqual([{ index: 1, kind: "repeated-spaces" }]);
    });
});

describe("findInvalidChars", () => {
    test("clean Bengali", () => {
        expect(findInvalidChars("\u09AE\u09BE\u09A5\u09BE", noNl)).toEqual([]);
    });
    test("replacement char", () => {
        expect(findInvalidChars("a\uFFFDb", noNl)).toEqual([
            { index: 1, codePoint: 0xfffd, kind: "replacement-char" },
        ]);
    });
    test("lone surrogate", () => {
        expect(findInvalidChars("\uD800", noNl)).toEqual([
            { index: 0, codePoint: 0xd800, kind: "lone-surrogate" },
        ]);
    });
    test("valid astral pair is fine and index counts UTF-16 units", () => {
        expect(findInvalidChars("\u{1F600}\u0007", noNl)).toEqual([
            { index: 2, codePoint: 7, kind: "control" },
        ]);
    });
    test("control chars: C0, DEL, C1", () => {
        for (const c of ["\u0007", "\u007F", "\u0085", "\u0000"]) {
            expect(findInvalidChars(c, noNl)[0]?.kind).toBe("control");
        }
    });
    test("newline depends on allowNewline", () => {
        expect(findInvalidChars("\n", noNl)[0]?.kind).toBe("control");
        expect(findInvalidChars("\n", { allowNewline: true })).toEqual([]);
    });
    test("tab is always control", () => {
        expect(findInvalidChars("\t", noNl)[0]?.kind).toBe("control");
        expect(findInvalidChars("\t", { allowNewline: true })[0]?.kind).toBe("control");
    });
});

describe("hasBengaliChar", () => {
    test("detects Bengali block", () => {
        expect(hasBengaliChar("head")).toBe(false);
        expect(hasBengaliChar("\u09AE\u09BE\u09A5\u09BE")).toBe(true);
    });
});

describe("comparisonKey", () => {
    test("ignores ZWNJ", () => {
        expect(comparisonKey("\u09B0\u200C\u09CD\u09AF")).toBe(comparisonKey("\u09B0\u09CD\u09AF"));
    });
    test("normalises to NFC", () => {
        expect(comparisonKey("\u09DF")).toBe(comparisonKey("\u09AF\u09BC"));
    });
    test("removes ZWJ and ZWSP, collapses and trims whitespace", () => {
        expect(comparisonKey(" a\u200D\u200Bb \t c ")).toBe("ab c");
    });
});
