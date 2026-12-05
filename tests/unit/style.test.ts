import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
// Invisible or encoding-sensitive characters must be written as \uXXXX escapes (CLAUDE.md).
const FORBIDDEN = /[\u200B-\u200D\uFEFF\u09DC\u09DD\u09DF]/u;

function sourceFiles(): string[] {
    return [...new Bun.Glob("{src,tests,web/src}/**/*.{ts,astro}").scanSync({ cwd: ROOT })].sort();
}

describe("source style", () => {
    test("no literal invisible or precomposed-nukta characters in .ts files", () => {
        const offenders = sourceFiles().filter((f) =>
            FORBIDDEN.test(readFileSync(join(ROOT, f), "utf8")),
        );
        expect(offenders).toEqual([]);
    });

    test(".ts files are NFC", () => {
        const offenders = sourceFiles().filter((f) => {
            const text = readFileSync(join(ROOT, f), "utf8");
            return text !== text.normalize("NFC");
        });
        expect(offenders).toEqual([]);
    });
});
