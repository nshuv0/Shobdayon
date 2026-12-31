import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
    chmod,
    cp,
    mkdir,
    mkdtemp,
    readdir,
    readFile,
    rm,
    symlink,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { count, sql } from "drizzle-orm";
import { runLoad } from "../../src/cli/commands/load";
import { runSchema } from "../../src/cli/commands/schema";
import { main } from "../../src/cli/main";
import { entryCount, readEntry, writeEntry } from "../../src/db/entries";
import { openDatabase } from "../../src/db/open";
import { localizations, users } from "../../src/db/schema";
import type { LexicalEntry } from "../../src/schema/entry";
import { buildSchemaFiles } from "../../src/schema/generate";
import { cleanupDatasets, dbPath, makeDataset } from "../helpers/dataset";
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

const MEDIA = {
    "audio/000/bn-000003-p1.opus": new Uint8Array([1]),
    "images/000/bn-000003-i1.webp": new Uint8Array([1]),
};

function fixtures(): LexicalEntry[] {
    return ["matha.json", "bhalo.json", "with-media.json"].map(loadFixture);
}

/** The fixtures plus their media: a dataset that validates clean. */
function validDataset(): Promise<string> {
    return makeDataset(MEDIA, fixtures());
}

describe("validate", () => {
    test("valid dataset exits 0", async () => {
        const dir = await validDataset();
        const r = await run(["validate", "--data", dir]);
        expect(r.code).toBe(0);
        expect(r.out).toContain("3 entries");
        expect(r.err).toBe("");
    });

    test("with error exits 1", async () => {
        const dir = await makeDataset({}, fixtures()); // media files missing
        const r = await run(["validate", "--data", dir]);
        expect(r.code).toBe(1);
        expect(r.out).toContain("audio-missing");
    });

    test("warning exits 0, strict exits 1", async () => {
        const entry = makeEntry((e) => {
            first(e.senses).labels.push("not-a-real-label");
        });
        const dir = await makeDataset({}, [entry]);
        const lax = await run(["validate", "--data", dir]);
        expect(lax.code).toBe(0);
        expect(lax.out).toContain("unknown-label");
        const strict = await run(["validate", "--strict", "--data", dir]);
        expect(strict.code).toBe(1);
        expect(strict.out).toContain("unknown-label");
    });

    test("--db picks the database", async () => {
        const dir = await validDataset();
        const other = await makeDataset();
        const r = await run(["validate", "--data", dir, "--db", dbPath(other)]);
        expect(r.code).toBe(0);
        expect(r.out).toContain("0 entries");
    });

    test("--format json is parseable", async () => {
        const dir = await validDataset();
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

    test("missing database exits 2 without creating one", async () => {
        const dir = await makeDataset();
        await rm(dbPath(dir));
        const r = await run(["validate", "--data", dir]);
        expect(r.code).toBe(2);
        expect(r.err).toContain("Database not found");
        expect(r.out).toBe("");
        expect(await Bun.file(dbPath(dir)).exists()).toBe(false);
    });

    test("real process exit code", async () => {
        const dir = await validDataset();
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
        expect(bad.stderr.toString()).toContain("Database not found");
    });
});

describe("internal errors", () => {
    test("an unexpected exception prints Internal error and exits 2", async () => {
        const dir = await validDataset();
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

describe("export and load", () => {
    test("load checks relations across all lines before writing any entries", async () => {
        const target = await makeDataset();
        const file = join(target, "dangling.jsonl");
        const entry = makeEntry();
        first(entry.senses).relations.push({
            type: "related",
            target: { entry: "bn:000099" },
            sources: [{ source: "shobdayon" }],
        });
        await writeFile(
            file,
            [loadFixture("bhalo.json"), entry].map((e) => JSON.stringify(e)).join("\n"),
        );
        const result = await run(["load", file, "--data", target]);
        expect(result.code).toBe(1);
        expect(result.err).toContain("relation-target");
        const db = openDatabase(dbPath(target));
        expect(entryCount(db)).toBe(0);
        db.$client.close();
    });

    test("export then load into an empty database gives the same export", async () => {
        const dir = await validDataset();
        const out1 = join(dir, "exports");
        const e1 = await run(["export", "--data", dir]);
        expect(e1.code).toBe(0);
        expect(e1.out).toContain("Exported 3 entries");
        const jsonl = await readFile(join(out1, "shobdayon-entries.jsonl"), "utf8");
        expect(jsonl.split("\n").filter((l) => l !== "")).toHaveLength(3);
        // The fixtures have notes for editors, which are not public.
        expect(jsonl).not.toContain("editorial_note");
        const sources = JSON.parse(await readFile(join(out1, "sources.json"), "utf8"));
        expect(sources.map((s: { id: string }) => s.id)).toEqual(["shobdayon"]);

        const target = await makeDataset(MEDIA);
        const l = await run(["load", join(out1, "shobdayon-entries.jsonl"), "--data", target]);
        expect(l.code).toBe(0);
        expect(l.out).toContain("Loaded 3 entries");
        const out2 = join(target, "out");
        expect((await run(["export", "--data", target, "--output", out2])).code).toBe(0);
        expect(await readFile(join(out2, "shobdayon-entries.jsonl"), "utf8")).toBe(jsonl);
        expect((await run(["validate", "--data", target])).code).toBe(0);
    });

    test("load refuses to replace a word added while reading the dump", async () => {
        const data = await makeDataset();
        const file = join(data, "dump.jsonl");
        await writeFile(file, `${JSON.stringify(makeEntry())}\n`);
        const db = openDatabase(dbPath(data));
        try {
            const loading = capture(() => runLoad(file, { db: dbPath(data), data }));
            const concurrent = makeEntry((e) => {
                e.lemma = "সংরক্ষিত";
            });
            writeEntry(db, concurrent);
            expect((await loading).code).toBe(1);
            expect(readEntry(db, concurrent.id)?.lemma).toBe(concurrent.lemma);
        } finally {
            db.$client.close();
        }
    });

    test("load refuses a database that already has entries", async () => {
        const dir = await validDataset();
        await run(["export", "--data", dir]);
        const r = await run([
            "load",
            join(dir, "exports", "shobdayon-entries.jsonl"),
            "--data",
            dir,
        ]);
        expect(r.code).toBe(1);
        expect(r.err).toContain("already has entries");
    });

    test("a bad line loads nothing and names the line", async () => {
        const dir = await validDataset();
        await run(["export", "--data", dir]);
        const good = await readFile(join(dir, "exports", "shobdayon-entries.jsonl"), "utf8");
        const lines = good.split("\n");
        const bad = [lines[0], "{ nope", lines[1]?.replace('"language":"bn"', '"language":"en"')];
        const target = await makeDataset();
        const file = join(target, "bad.jsonl");
        await writeFile(file, `${bad.join("\n")}\n`);
        const r = await run(["load", file, "--data", target]);
        expect(r.code).toBe(1);
        expect(r.err).toContain("line 2: json-parse");
        expect(r.err).toContain("line 3: schema /language");
        const db = openDatabase(dbPath(target));
        expect(entryCount(db)).toBe(0);
        db.$client.close();
    });

    test("export of a missing database exits 2; load without a file exits 2", async () => {
        const dir = await makeDataset();
        await rm(dbPath(dir));
        expect((await run(["export", "--data", dir])).code).toBe(2);
        expect((await run(["load", "--data", dir])).code).toBe(2);
        expect((await run(["load", join(dir, "none.jsonl"), "--data", dir])).code).toBe(2);
    });
});

describe("backup", () => {
    test("writes beside the data by default, or to --output, and rejects bad arguments", async () => {
        const dir = await validDataset();
        const made = await run(["backup", "--data", dir]);
        expect(made.err).toBe("");
        expect(made.code).toBe(0);
        expect(made.out).toContain("2 new upload(s)");
        const files = await readdir(join(dir, "backups"));
        expect(files.filter((f) => f.endsWith(".db.gz"))).toHaveLength(1);

        const other = join(dir, "elsewhere");
        expect((await run(["backup", "--data", dir, "--output", other])).code).toBe(0);
        expect((await readdir(other)).sort().slice(0, 2)).toEqual(["audio", "images"]);
        expect((await run(["backup", "now", "--data", dir])).code).toBe(2);
    });

    test("a missing database exits 2 and creates nothing", async () => {
        const dir = await makeDataset();
        await rm(dbPath(dir));
        const failed = await run(["backup", "--data", dir]);
        expect(failed.code).toBe(2);
        expect(failed.err).toContain("Database not found");
        expect(await readdir(dir)).not.toContain("backups");
        expect(await readdir(dir)).not.toContain("shobdayon.db");
    });
});

describe("media prune", () => {
    test("reports with --dry-run, runs without it, and rejects bad arguments", async () => {
        const dir = await validDataset();
        const dry = await run(["media", "prune", "--data", dir, "--dry-run"]);
        expect(dry.code).toBe(0);
        expect(dry.out).toContain("Would remove 0 unused upload(s).");
        const real = await run(["media", "prune", "--data", dir, "--days", "30"]);
        expect(real.code).toBe(0);
        expect(real.out).toContain("Removed 0 unused upload(s).");
        expect((await run(["media", "--data", dir])).code).toBe(2);
        expect((await run(["media", "prune", "--data", dir, "--days", "0"])).code).toBe(2);
        expect((await run(["media", "prune", "--data", join(dir, "nope")])).code).toBe(2);
    });
});

describe("logs", () => {
    const line = (row: Record<string, unknown>): string => `${JSON.stringify(row)}\n`;

    test("summarises the last day, or --days", async () => {
        const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
        const request = {
            event: "http.request",
            method: "GET",
            route: "/word/[id]",
            level: "info",
        };
        const dir = await makeDataset({
            "logs/shobdayon-2026-01-01.jsonl":
                line({ ...request, time: at(1), status: 200, durationMs: 12 }) +
                line({ ...request, time: at(1), status: 500, durationMs: 3, error: "TypeError" }) +
                line({ ...request, time: at(50), status: 200, durationMs: 9 }),
        });
        const day = await run(["logs", "--data", dir]);
        expect(day.code).toBe(0);
        expect(day.out).toContain("Requests: 2");
        expect(day.out).toContain("GET /word/[id]");
        expect(day.out).toContain("TypeError");
        expect((await run(["logs", "--data", dir, "--days", "7"])).out).toContain("Requests: 3");
    });

    test("rejects bad arguments and a folder without logs", async () => {
        const dir = await makeDataset();
        expect((await run(["logs", "--data", dir, "--days", "0"])).code).toBe(2);
        expect((await run(["logs", "extra", "--data", dir])).code).toBe(2);
        const none = await run(["logs", "--data", dir]);
        expect(none.code).toBe(2);
        expect(none.err).toContain("No logs in");
    });
});

describe("user", () => {
    async function withPassword<T>(fn: () => Promise<T>): Promise<T> {
        process.env["SHOBDAYON_PASSWORD"] = "correct horse battery";
        try {
            return await fn();
        } finally {
            delete process.env["SHOBDAYON_PASSWORD"];
        }
    }

    test("create makes a verified account with the role; role changes it", async () => {
        const dir = await makeDataset();
        const created = await withPassword(() =>
            run([
                "user",
                "create",
                "root",
                "root@example.org",
                "--role",
                "superadmin",
                "--data",
                dir,
            ]),
        );
        expect(created.code).toBe(0);
        expect(created.out).toContain("Created root (superadmin)");
        await withPassword(() => run(["user", "create", "helper", "h@example.org", "--data", dir]));
        expect((await run(["user", "role", "helper", "maintainer", "--data", dir])).code).toBe(0);
        const db = openDatabase(dbPath(dir));
        const rows = db
            .select({
                username: users.username,
                role: users.role,
                verified: sql<number>`${users.email_verified_at} IS NOT NULL`,
            })
            .from(users)
            .orderBy(users.id)
            .all();
        db.$client.close();
        expect(rows).toEqual([
            { username: "root", role: "superadmin", verified: 1 },
            { username: "helper", role: "maintainer", verified: 1 },
        ]);
    });

    test("refusals: the last super admin, a taken name, an unknown user or role", async () => {
        const dir = await makeDataset();
        await withPassword(() =>
            run([
                "user",
                "create",
                "root",
                "root@example.org",
                "--role",
                "superadmin",
                "--data",
                dir,
            ]),
        );
        const last = await run(["user", "role", "root", "admin", "--data", dir]);
        expect(last.code).toBe(1);
        expect(last.err).toContain("last-superadmin");
        const taken = await withPassword(() =>
            run(["user", "create", "ROOT", "other@example.org", "--data", dir]),
        );
        expect(taken.code).toBe(1);
        expect(taken.err).toContain("username.taken");
        expect((await run(["user", "role", "ghost", "admin", "--data", dir])).code).toBe(1);
        expect((await run(["user", "role", "root", "king", "--data", dir])).code).toBe(2);
        expect((await run(["user", "frobnicate", "--data", dir])).code).toBe(2);
    });

    test("rekey moves accounts to the current key, and stops when a key is missing", async () => {
        const dir = await makeDataset();
        const k1 = `k1:${randomBytes(32).toString("base64")}`;
        const k2 = `k2:${randomBytes(32).toString("base64")}`;
        const rekey = () => run(["user", "rekey", "--data", dir]);
        const before = process.env["SHOBDAYON_DATA_KEYS"];
        try {
            process.env["SHOBDAYON_DATA_KEYS"] = k1;
            await withPassword(() =>
                run(["user", "create", "root", "r@example.org", "--data", dir]),
            );
            process.env["SHOBDAYON_DATA_KEYS"] = k2;
            const missing = await rekey();
            expect(missing.code).toBe(2);
            expect(missing.err).toContain('key "k1"');
            const role = await run(["user", "role", "root", "admin", "--data", dir]);
            expect(role.code).toBe(2);
            process.env["SHOBDAYON_DATA_KEYS"] = `${k2},${k1}`;
            const moved = await rekey();
            expect(moved.code).toBe(0);
            // Creating an account from the command line logs one entry with details.
            expect(moved.out).toContain(
                'Key "k2" is in use. Re-encrypted: accounts 1, audit log 1.',
            );
            process.env["SHOBDAYON_DATA_KEYS"] = k2;
            expect((await rekey()).out).toContain("accounts 0, audit log 0");
        } finally {
            if (before === undefined) delete process.env["SHOBDAYON_DATA_KEYS"];
            else process.env["SHOBDAYON_DATA_KEYS"] = before;
        }
        expect((await run(["user", "rekey", "--data", join(dir, "nope")])).code).toBe(2);
    });
});

describe("text import and export", () => {
    test("import then export gives the same files", async () => {
        const dir = await makeDataset({}, []);
        const db = dbPath(dir);
        openDatabase(db).$client.close();
        const input = join(dir, "locales-in");
        await mkdir(input);
        const bn = '{\n    "login": {\n        "title": "প্রবেশ"\n    }\n}\n';
        const en = '{\n    "login": {\n        "title": "Sign in"\n    }\n}\n';
        await writeFile(join(input, "bn.json"), bn);
        await writeFile(join(input, "en.json"), en);
        const imported = await run(["text", "import", input, "--db", db]);
        expect(imported.code).toBe(0);
        expect(imported.out).toContain("Restart the website");
        const output = join(dir, "locales-out");
        expect((await run(["text", "export", output, "--db", db])).code).toBe(0);
        expect(await readFile(join(output, "bn.json"), "utf8")).toBe(bn);
        expect(await readFile(join(output, "en.json"), "utf8")).toBe(en);
    });

    test("a bad file exits 1 and changes nothing", async () => {
        const dir = await makeDataset({}, []);
        const db = dbPath(dir);
        openDatabase(db).$client.close();
        const input = join(dir, "locales-in");
        await mkdir(input);
        await writeFile(join(input, "bn.json"), '{"a": "ক"}');
        await writeFile(join(input, "en.json"), '{"a": 5}');
        const r = await run(["text", "import", input, "--db", db]);
        expect(r.code).toBe(1);
        expect(r.err).toContain("en.json /a: not-text");
        const check = openDatabase(db);
        expect(check.select({ n: count() }).from(localizations).get()).toEqual({ n: 0 });
        check.$client.close();
    });
});
