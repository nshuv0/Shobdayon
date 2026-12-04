import { afterEach, describe, expect, test } from "bun:test";
import {
    chmod,
    cp,
    lstat,
    mkdir,
    mkdtemp,
    readFile,
    rm,
    symlink,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSchema } from "../../src/cli/commands/schema";
import { main } from "../../src/cli/main";
import { buildSchemaFiles } from "../../src/schema/generate";
import { canonicalizeEntry } from "../../src/store/canonical";
import { cleanupDatasets, entryFile, makeDataset } from "../helpers/dataset";
import { first, loadFixture, makeEntry } from "../helpers/factory";

afterEach(cleanupDatasets);

type Run = { code: number; out: string; err: string };

async function run(argv: string[]): Promise<Run> {
    return capture(() => main(argv));
}

async function capture(fn: () => Promise<number>): Promise<Run> {
    const out: string[] = [];
    const err: string[] = [];
    const realOut = process.stdout.write.bind(process.stdout);
    const realErr = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((chunk: string | Uint8Array) => {
        out.push(String(chunk));
        return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
        err.push(String(chunk));
        return true;
    }) as typeof process.stderr.write;
    try {
        const code = await fn();
        return { code, out: out.join(""), err: err.join("") };
    } finally {
        process.stdout.write = realOut;
        process.stderr.write = realErr;
    }
}

function fixtureFiles(): Record<string, string | Uint8Array> {
    const files: Record<string, string | Uint8Array> = {};
    for (const name of ["matha.json", "bhalo.json", "with-media.json"]) {
        const [path, text] = entryFile(loadFixture(name));
        files[path] = text;
    }
    files["audio/000/bn-000003-p1.opus"] = new Uint8Array([1]);
    files["images/000/bn-000003-i1.webp"] = new Uint8Array([1]);
    return files;
}

/** A schema-valid entry whose bytes are not canonical (compact JSON). */
function nonCanonical(): [string, string] {
    const entry = makeEntry();
    const [path] = entryFile(entry);
    return [path, JSON.stringify(entry)];
}

describe("validate", () => {
    test("valid dataset exits 0", async () => {
        const dir = await makeDataset(fixtureFiles());
        const r = await run(["validate", "--data", dir]);
        expect(r.code).toBe(0);
        expect(r.out).toContain("3 entries");
        expect(r.err).toBe("");
    });

    test("with error exits 1", async () => {
        const [path] = entryFile(makeEntry());
        const dir = await makeDataset({ [path]: "{ not json" });
        const r = await run(["validate", "--data", dir]);
        expect(r.code).toBe(1);
        expect(r.out).toContain("json-parse");
    });

    test("warning exits 0, strict exits 1", async () => {
        const [path, text] = nonCanonical();
        const dir = await makeDataset({ [path]: text });
        const lax = await run(["validate", "--data", dir]);
        expect(lax.code).toBe(0);
        expect(lax.out).toContain("not-canonical-format");
        const strict = await run(["validate", "--strict", "--data", dir]);
        expect(strict.code).toBe(1);
        expect(strict.out).toContain("not-canonical-format");
    });

    test("--format json is parseable", async () => {
        const dir = await makeDataset(fixtureFiles());
        const r = await run(["validate", "--format", "json", "--data", dir]);
        expect(r.code).toBe(0);
        const parsed: { findings: unknown } = JSON.parse(r.out);
        expect(Array.isArray(parsed.findings)).toBe(true);
    });

    test("invalid --format exits 2", async () => {
        const r = await run(["validate", "--format", "xml"]);
        expect(r.code).toBe(2);
        expect(r.err).toContain("--format");
    });

    test("missing data dir exits 2", async () => {
        const r = await run(["validate", "--data", join(tmpdir(), "shobdayon-does-not-exist")]);
        expect(r.code).toBe(2);
        expect(r.err).toContain("Data directory not found");
        expect(r.out).toBe("");
    });

    test("real process exit code", async () => {
        const dir = await makeDataset(fixtureFiles());
        const ok = Bun.spawnSync(["bun", "src/cli/main.ts", "validate", "--data", dir]);
        expect(ok.exitCode).toBe(0);
        expect(ok.stdout.toString()).toContain("3 entries");
        const bad = Bun.spawnSync([
            "bun",
            "src/cli/main.ts",
            "validate",
            "--data",
            `${dir}-missing`,
        ]);
        expect(bad.exitCode).toBe(2);
        expect(bad.stderr.toString()).toContain("Data directory not found");
    });
});

describe("internal errors", () => {
    test("an unexpected exception prints Internal error and exits 2", async () => {
        const dir = await makeDataset(fixtureFiles());
        const err: string[] = [];
        const realOut = process.stdout.write.bind(process.stdout);
        const realErr = process.stderr.write.bind(process.stderr);
        // Injected failure: writing the report throws a plain Error.
        process.stdout.write = (() => {
            throw new Error("injected stdout failure");
        }) as typeof process.stdout.write;
        process.stderr.write = ((chunk: string | Uint8Array) => {
            err.push(String(chunk));
            return true;
        }) as typeof process.stderr.write;
        let code: number;
        try {
            code = await main(["validate", "--data", dir]);
        } finally {
            process.stdout.write = realOut;
            process.stderr.write = realErr;
        }
        expect(code).toBe(2);
        expect(err.join("")).toBe("Internal error: injected stdout failure\n");
    });
});

describe("usage", () => {
    test("unknown command exits 2", async () => {
        const r = await run(["frobnicate"]);
        expect(r.code).toBe(2);
        expect(r.err).toContain("Usage");
    });

    test("unknown flag exits 2", async () => {
        const r = await run(["validate", "--bogus"]);
        expect(r.code).toBe(2);
        expect(r.err).toContain("Usage");
    });

    test("no command exits 2", async () => {
        const r = await run([]);
        expect(r.code).toBe(2);
        expect(r.err).toContain("Usage");
    });

    test("--help exits 0 with usage on stdout", async () => {
        const r = await run(["--help"]);
        expect(r.code).toBe(0);
        expect(r.out).toContain("Usage");
    });

    test("unknown schema subcommand exits 2", async () => {
        const r = await run(["schema", "nope"]);
        expect(r.code).toBe(2);
        expect(r.err).toContain("Usage");
    });
});

const isRoot = process.getuid?.() === 0;

describe("schema build/check in a temp dir", () => {
    const tmp = async () => mkdtemp(join(tmpdir(), "shobdayon-schema-"));
    const [nameA, nameB] = Object.keys(buildSchemaFiles());
    const sch = (sub: "build" | "check", dir: string) => capture(async () => runSchema(sub, dir));

    test("build writes both files, check passes", async () => {
        const dir = await tmp();
        expect((await sch("build", dir)).code).toBe(0);
        for (const [name, content] of Object.entries(buildSchemaFiles())) {
            expect(await readFile(join(dir, name), "utf8")).toBe(content);
        }
        expect((await sch("check", dir)).code).toBe(0);
        await rm(dir, { recursive: true });
    });

    test("check reports a deleted file", async () => {
        const dir = await tmp();
        await sch("build", dir);
        await rm(join(dir, String(nameA)));
        const r = await sch("check", dir);
        expect(r.code).toBe(1);
        expect(r.out).toContain(String(nameA));
        expect(r.out).not.toContain(String(nameB));
        await rm(dir, { recursive: true });
    });

    test("check reports an edited file", async () => {
        const dir = await tmp();
        await sch("build", dir);
        await writeFile(join(dir, String(nameB)), "{}\n");
        const r = await sch("check", dir);
        expect(r.code).toBe(1);
        expect(r.out).toContain(String(nameB));
        expect(r.out).not.toContain(String(nameA));
        await rm(dir, { recursive: true });
    });

    test.skipIf(isRoot)("build into unwritable dir exits 2", async () => {
        const dir = await tmp();
        await chmod(dir, 0o500);
        const r = await sch("build", dir);
        await chmod(dir, 0o700);
        await rm(dir, { recursive: true });
        expect(r.code).toBe(2);
        expect(r.err).toContain("EACCES");
    });

    test("missing schema dir exits 2", async () => {
        const r = await sch("check", join(tmpdir(), "shobdayon-no-schema-dir"));
        expect(r.code).toBe(2);
        expect(r.err).toContain("Schema directory not found");
    });
});

describe("schema", () => {
    // Never run `schema build` against the repo: it would hide stale schema files from CI's
    // `schema check`. The CLI dispatch is exercised on a temp copy of src/ instead, where
    // SCHEMA_DIR_PATH resolves to the copy's own schema/ directory.
    test("main dispatches build and check (temp copy of src/)", async () => {
        const repo = join(import.meta.dir, "..", "..");
        const root = await mkdtemp(join(tmpdir(), "shobdayon-cli-copy-"));
        try {
            await cp(join(repo, "src"), join(root, "src"), { recursive: true });
            await symlink(join(repo, "node_modules"), join(root, "node_modules"));
            await mkdir(join(root, "schema"));
            const cli = (sub: string) =>
                Bun.spawnSync(["bun", join(root, "src/cli/main.ts"), "schema", sub], { cwd: root });
            const stale = cli("check");
            expect(stale.exitCode).toBe(1);
            expect(stale.stdout.toString()).toContain("Schema files out of date");
            const build = cli("build");
            expect(build.exitCode).toBe(0);
            expect(build.stdout.toString()).toContain("wrote lexical-entry.schema.json");
            for (const [name, content] of Object.entries(buildSchemaFiles())) {
                expect(await readFile(join(root, "schema", name), "utf8")).toBe(content);
            }
            expect(cli("check").exitCode).toBe(0);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    test("check passes on repo", async () => {
        const r = await run(["schema", "check"]);
        expect(r.code).toBe(0);
        expect(r.err).toBe("");
    });
});

describe("format", () => {
    test("--check reports non-canonical file, then format rewrites it", async () => {
        const [path, text] = nonCanonical();
        const dir = await makeDataset({ [path]: text });

        const check = await run(["format", "--check", "--data", dir]);
        expect(check.code).toBe(1);
        expect(check.out).toContain(path);
        expect(await readFile(join(dir, path), "utf8")).toBe(text);

        const fmt = await run(["format", "--data", dir]);
        expect(fmt.code).toBe(0);
        expect(await readFile(join(dir, path), "utf8")).toBe(canonicalizeEntry(makeEntry()));

        const again = await run(["format", "--check", "--data", dir]);
        expect(again.code).toBe(0);
    });

    test("preserves extensions byte for byte", async () => {
        const entry = makeEntry((e) => {
            e.extensions = { shobdayon: { raw: "য়" } };
        });
        const [path] = entryFile(entry);
        const dir = await makeDataset({ [path]: JSON.stringify(entry) });
        const r = await run(["format", "--data", dir]);
        expect(r.code).toBe(0);
        const bytes = await readFile(join(dir, path));
        expect(bytes.includes(Buffer.from("য়", "utf8"))).toBe(true);
        expect(bytes.toString("utf8")).toBe(canonicalizeEntry(entry));
    });

    test("skips invalid file without touching it", async () => {
        const [path, text] = nonCanonical();
        const bad = new TextEncoder().encode('{"id": 1}');
        const dir = await makeDataset({
            [path]: text,
            "entries/zz/stray.json": bad,
            "entries/zz/broken.json": "{ nope",
        });
        const r = await run(["format", "--data", dir]);
        expect(r.code).toBe(1);
        expect(r.err).toContain("entries/zz/stray.json");
        expect(r.err).toContain("entries/zz/broken.json");
        expect(
            new Uint8Array(await Bun.file(join(dir, "entries/zz/stray.json")).arrayBuffer()),
        ).toEqual(bad);
        expect(await readFile(join(dir, "entries/zz/broken.json"), "utf8")).toBe("{ nope");
        // The valid file was still formatted.
        expect(await readFile(join(dir, path), "utf8")).toBe(canonicalizeEntry(makeEntry()));
    });

    test("never touches a file with a duplicate key or an inexact number", async () => {
        const [dupPath, dupText] = entryFile(
            makeEntry((e) => {
                first(e.senses).definition_en = "head";
            }),
        );
        const dup = dupText.replace(
            '"definition_en": "head",',
            '"definition_en": "head",\n      "definition_en": null,',
        );
        const numEntry = makeEntry((e) => {
            e.id = "bn:000002";
            e.senses = [];
            e.extensions = { shobdayon: { n: 0 } };
        });
        const [numPath, numText] = entryFile(numEntry);
        const num = numText.replace('"n": 0', '"n": 1e400');
        expect(dup).not.toBe(dupText);
        expect(num).not.toBe(numText);
        const dir = await makeDataset({ [dupPath]: dup, [numPath]: num });
        const r = await run(["format", "--data", dir]);
        expect(r.code).toBe(1);
        expect(r.err).toContain(dupPath);
        expect(r.err).toContain(numPath);
        expect(await readFile(join(dir, dupPath), "utf8")).toBe(dup);
        expect(await readFile(join(dir, numPath), "utf8")).toBe(num);
    });

    test("leaves a symlinked entry alone", async () => {
        const [path, text] = nonCanonical();
        const dir = await makeDataset({ "outside/target.json": text });
        await mkdir(join(dir, "entries/000"), { recursive: true });
        await symlink(join(dir, "outside/target.json"), join(dir, path));
        const r = await run(["format", "--data", dir]);
        expect(r.code).toBe(1);
        expect(r.err).toContain(path);
        expect((await lstat(join(dir, path))).isSymbolicLink()).toBe(true);
        expect(await readFile(join(dir, "outside/target.json"), "utf8")).toBe(text);
    });

    test("skips stray non-entry file even if it holds valid entry JSON", async () => {
        const stray = JSON.stringify(makeEntry());
        const dir = await makeDataset({ "entries/zz/notes.txt": stray });
        const r = await run(["format", "--data", dir]);
        expect(r.code).toBe(1);
        expect(r.err).toContain("entries/zz/notes.txt");
        expect(await readFile(join(dir, "entries/zz/notes.txt"), "utf8")).toBe(stray);
    });

    test.skipIf(isRoot)("unreadable entry exits 2", async () => {
        const [path, text] = nonCanonical();
        const dir = await makeDataset({ [path]: text });
        await chmod(join(dir, path), 0o000);
        const r = await run(["format", "--data", dir]);
        expect(r.code).toBe(2);
        expect(r.err).toContain("I/O error");
        expect(r.err).not.toContain("    at ");
    });

    test.skipIf(isRoot)("read-only non-canonical file exits 2", async () => {
        const [path, text] = nonCanonical();
        const dir = await makeDataset({ [path]: text });
        await chmod(join(dir, path), 0o444);
        const r = await run(["format", "--data", dir]);
        expect(r.code).toBe(2);
        expect(r.err).toContain("I/O error");
        expect(await readFile(join(dir, path), "utf8")).toBe(text);
    });

    test("missing data dir exits 2", async () => {
        const dir = await mkdtemp(join(tmpdir(), "shobdayon-fmt-"));
        await rm(dir, { recursive: true });
        const r = await run(["format", "--data", dir]);
        expect(r.code).toBe(2);
        expect(r.err).toContain("Data directory not found");
    });
});

describe("repo data", () => {
    test("validates strictly", async () => {
        const r = await run(["validate", "--strict"]);
        expect(r.code).toBe(0);
        expect(r.out).toContain("0 entries");
    });
});
