import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dbPathOf, findRoot, loadSettings, SettingsError } from "../../src/config/settings";

const dirs: string[] = [];

function root(files: Record<string, string> = {}): string {
    const dir = mkdtempSync(join(tmpdir(), "shobdayon-settings-"));
    dirs.push(dir);
    mkdirSync(join(dir, "config"));
    for (const [name, text] of Object.entries(files))
        writeFileSync(join(dir, "config", name), text);
    return dir;
}

afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("loadSettings", () => {
    test("no files gives the defaults, with paths under the root", () => {
        const dir = root();
        const s = loadSettings({ root: dir, env: "Development" });
        expect(s).toEqual({
            data: { dir: join(dir, "data"), db: null },
            site: { domain: null },
            mail: { smtpUrl: null, from: "Shobdayon <no-reply@localhost>" },
        });
        expect(dbPathOf(s)).toBe(join(dir, "data", "shobdayon.db"));
    });

    test("the environment file overrides the base file key by key", () => {
        const dir = root({
            "settings.json": JSON.stringify({
                mail: { from: "A <a@x.org>" },
                site: { domain: "a" },
            }),
            "settings.Production.json": JSON.stringify({
                site: { domain: "dict.example.org" },
                data: { db: "/srv/db.sqlite" },
            }),
        });
        const s = loadSettings({ root: dir, env: "Production" });
        expect(s.site.domain).toBe("dict.example.org");
        expect(s.mail).toEqual({ smtpUrl: null, from: "A <a@x.org>" });
        expect(dbPathOf(s)).toBe("/srv/db.sqlite");
        expect(loadSettings({ root: dir, env: "Development" }).site.domain).toBe("a");
    });

    test("an unknown key names the file and the path", () => {
        const dir = root({ "settings.json": JSON.stringify({ mail: { smptUrl: "smtp://x" } }) });
        expect(() => loadSettings({ root: dir, env: "Development" })).toThrow(SettingsError);
        expect(() => loadSettings({ root: dir, env: "Development" })).toThrow(
            /settings\.json.*\/mail\/smptUrl/,
        );
    });

    test("a wrong type is refused", () => {
        const dir = root({ "settings.Development.json": JSON.stringify({ site: { domain: 5 } }) });
        expect(() => loadSettings({ root: dir, env: "Development" })).toThrow(
            /settings\.Development\.json.*\/site\/domain/,
        );
    });

    test("invalid JSON names the file", () => {
        const dir = root({ "settings.json": "{ nope" });
        expect(() => loadSettings({ root: dir, env: "Development" })).toThrow(/settings\.json/);
    });
});

describe("findRoot", () => {
    test("walks up to the shobdayon package", () => {
        const dir = root();
        writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "shobdayon" }));
        mkdirSync(join(dir, "web", "dist"), { recursive: true });
        expect(findRoot(join(dir, "web", "dist"))).toBe(dir);
    });
});
