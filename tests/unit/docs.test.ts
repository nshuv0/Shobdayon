import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { PARTS_OF_SPEECH } from "../../src/schema/vocab";
import { FINDING_CODES } from "../../src/validation/types";

const root = join(import.meta.dir, "..", "..");
const read = (rel: string): string => readFileSync(join(root, rel), "utf8");

const REQUIRED_DOCS = [
    "README.md",
    "LICENSE",
    "LICENSE-DATA.md",
    "CONTRIBUTING.md",
    "CODE_OF_CONDUCT.md",
    "SECURITY.md",
    "CHANGELOG.md",
    "docs/architecture.md",
    "docs/deployment.md",
    "docs/development.md",
    "docs/data-model.md",
    "docs/unicode.md",
    "docs/data-sources.md",
    "docs/licensing.md",
    "docs/contribution-guidelines.md",
    "docs/release-process.md",
    ".env.example",
    ".github/workflows/ci.yml",
];

describe("documentation", () => {
    test("every required doc exists", () => {
        for (const rel of REQUIRED_DOCS) {
            const abs = join(root, rel);
            expect(existsSync(abs), rel).toBe(true);
            expect(statSync(abs).size, rel).toBeGreaterThan(0);
        }
    });

    test("data-model documents every POS", () => {
        const text = read("docs/data-model.md");
        for (const pos of PARTS_OF_SPEECH) {
            expect(text, pos).toContain(pos);
        }
    });

    test("guidelines document every finding code", () => {
        const text = read("docs/contribution-guidelines.md");
        for (const code of FINDING_CODES) {
            expect(text, code).toContain(code);
        }
    });

    test("data-sources marks every candidate (not imported) source unverified", () => {
        const matches = read("docs/data-sources.md").match(/Unverified/g) ?? [];
        expect(matches.length).toBe(4);
    });

    test(".env.example explains every environment variable", () => {
        const text = read(".env.example");
        const files = [...new Bun.Glob("src/**/*.ts").scanSync(root), "compose.yaml"];
        const names = files.flatMap(
            (f) => read(f).match(/(?<=["{])(SHOBDAYON|RESEND)_[A-Z_]+(?="|:-)/g) ?? [],
        );
        expect(names.length).toBeGreaterThan(0);
        for (const name of new Set(names)) expect(text, name).toContain(name);
    });

    test("data licence is CC BY-SA 4.0", () => {
        expect(read("LICENSE-DATA.md")).toContain("CC BY-SA 4.0");
        expect(read("docs/licensing.md")).toContain("CC BY-SA 4.0");
    });
});
