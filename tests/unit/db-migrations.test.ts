import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as api from "drizzle-kit/api";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { DatabaseVersionError, openDatabase } from "../../src/db/open";
import * as schema from "../../src/db/schema";

const MIGRATIONS_DIR = join(import.meta.dir, "..", "..", "drizzle");
const dirs: string[] = [];
afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "shobdayon-mig-"));
    dirs.push(dir);
    return dir;
}

/** The baseline's statements, which are exactly the pre-Drizzle schema (version 4). */
function baselineStatements(): string[] {
    const file = readdirSync(MIGRATIONS_DIR).find((f) => f.startsWith("0000_"));
    if (file === undefined) throw new Error("no baseline migration");
    return readFileSync(join(MIGRATIONS_DIR, file), "utf8")
        .split("--> statement-breakpoint")
        .map((s) => s.trim())
        .filter((s) => s !== "");
}

/** Every migration's statements, in order: the schema a new database ends up with. */
function allStatements(): string[] {
    return readdirSync(MIGRATIONS_DIR)
        .filter((f) => /^\d{4}_.*\.sql$/u.test(f))
        .sort()
        .flatMap((f) =>
            readFileSync(join(MIGRATIONS_DIR, f), "utf8")
                .split("--> statement-breakpoint")
                .map((x) => x.trim())
                .filter((x) => x !== ""),
        );
}

function migrationCount(): number {
    return readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_.*\.sql$/u.test(f)).length;
}

/** The dump of the tables that existed before; tables added since must still be empty. */
function onlyOldTables(after: Record<string, string>, before: Record<string, string>) {
    for (const [name, rows] of Object.entries(after)) {
        if (!(name in before)) expect([name, rows]).toEqual([name, "[]"]);
    }
    return Object.fromEntries(Object.entries(after).filter(([name]) => name in before));
}

/** A database as the code before Drizzle left it: version 4, no migrations table, some rows. */
function makeLegacyDb(path: string): void {
    const client = new Database(path, { create: true });
    for (const s of baselineStatements()) client.run(s);
    client.run("PRAGMA user_version = 4");
    const db = drizzle(client);
    db.insert(schema.sources)
        .values({
            id: "test-book",
            name: "Test",
            license_name: "CC0",
            attribution_required: 0,
            share_alike: 0,
            commercial_use: "yes",
            redistribution: "yes",
            category: "open",
        })
        .run();
    db.insert(schema.entries)
        .values({
            id: "bn:000001",
            lemma: "ক",
            language: "bn",
            search_key: "ক",
            review_status: "draft",
        })
        .run();
    db.insert(schema.senses)
        .values({ id: "bn:000001:s1", entry_id: "bn:000001", position: 0, part_of_speech: "noun" })
        .run();
    db.insert(schema.sense_glosses)
        .values({ sense_id: "bn:000001:s1", position: 0, text: "letter" })
        .run();
    db.insert(schema.search_terms).values({ entry_id: "bn:000001", term: "letter" }).run();
    client.close();
}

/** Every row of every ordinary table, as text, for before/after comparison. */
function dumpAll(client: Database): Record<string, string> {
    const tables = client
        .query<{ name: string }, []>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_en%' AND name <> '__drizzle_migrations' ORDER BY name",
        )
        .all();
    const out: Record<string, string> = {};
    for (const { name } of tables) {
        const order = name === "search_index_version" ? "1" : "1, 2";
        out[name] = JSON.stringify(client.query(`SELECT * FROM "${name}" ORDER BY ${order}`).all());
    }
    return out;
}

// #region The TypeScript schema describes the real tables

type Column = { name: string; type: string; notnull: boolean; default: string | null; pk: number };
type TableShape = {
    columns: Column[];
    foreignKeys: string[];
    indexes: string[];
    checks: string[];
};

describe("schema.ts", () => {
    test("describes the same tables as the migrations", async () => {
        const fromBaseline = new Database(":memory:");
        for (const s of allStatements()) fromBaseline.run(s);

        const fromSchema = new Database(":memory:");
        const empty = await api.generateSQLiteDrizzleJson({});
        const current = await api.generateSQLiteDrizzleJson(schema);
        for (const s of await api.generateSQLiteMigration(empty, current)) fromSchema.exec(s);

        const a = shapes(fromBaseline);
        const b = shapes(fromSchema);
        expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
        for (const table of Object.keys(a)) expect([table, b[table]]).toEqual([table, a[table]]);
        expect(Object.keys(a)).toHaveLength(32);
    });

    test("has no change waiting to be generated (run `bun run db:generate`)", async () => {
        const dir = join(MIGRATIONS_DIR, "meta");
        const last = readdirSync(dir)
            .filter((f) => f.endsWith("_snapshot.json"))
            .sort()
            .pop();
        if (last === undefined) throw new Error("no snapshot");
        const snapshot = JSON.parse(readFileSync(join(dir, last), "utf8"));
        const current = await api.generateSQLiteDrizzleJson(schema);
        expect(await api.generateSQLiteMigration(snapshot, current)).toEqual([]);
    });
});

function shapes(client: Database): Record<string, TableShape> {
    const tables = client
        .query<{ name: string; sql: string }, []>(
            "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'search_en%' AND name <> '__drizzle_migrations' ORDER BY name",
        )
        .all();
    const out: Record<string, TableShape> = {};
    for (const { name, sql } of tables) {
        const columns = client
            .query<
                {
                    name: string;
                    type: string;
                    notnull: number;
                    dflt_value: string | null;
                    pk: number;
                },
                []
            >(`PRAGMA table_info("${name}")`)
            .all()
            .map((c) => ({
                name: c.name,
                type: c.type.toLowerCase(),
                // Primary key columns are never null in practice; the old SQL left it implicit.
                notnull: c.notnull === 1 || c.pk > 0,
                default: c.dflt_value,
                pk: c.pk,
            }));
        const foreignKeys = client
            .query<{ table: string; from: string; to: string; on_delete: string }, []>(
                `PRAGMA foreign_key_list("${name}")`,
            )
            .all()
            .map((f) => `${f.from} -> ${f.table}.${f.to} ${f.on_delete}`)
            .sort();
        const indexes = client
            .query<{ name: string; unique: number; partial: number }, []>(
                `PRAGMA index_list("${name}")`,
            )
            .all()
            .filter(
                (i) =>
                    !(
                        i.name.startsWith("sqlite_autoindex") &&
                        isPrimaryKeyIndex(columns, client, i.name)
                    ),
            )
            .map((i) => {
                const cols = client
                    .query<{ name: string }, []>(`PRAGMA index_info("${i.name}")`)
                    .all()
                    .map((c) => c.name)
                    .join(",");
                const where = i.partial === 1 ? ` where ${indexWhere(client, i.name)}` : "";
                return `${i.unique === 1 ? "unique " : ""}(${cols})${where}`;
            })
            .sort();
        out[name] = { columns, foreignKeys, indexes, checks: checksOf(sql) };
    }
    return out;
}

/** The index SQLite makes for a PRIMARY KEY on a rowid table; the key itself is in `columns`. */
function isPrimaryKeyIndex(columns: Column[], client: Database, index: string): boolean {
    const cols = client
        .query<{ name: string }, []>(`PRAGMA index_info("${index}")`)
        .all()
        .map((c) => c.name);
    const pk = columns
        .filter((c) => c.pk > 0)
        .sort((x, y) => x.pk - y.pk)
        .map((c) => c.name);
    return cols.join(",") === pk.join(",");
}

function indexWhere(client: Database, index: string): string {
    const row = client
        .query<{ sql: string }, [string]>("SELECT sql FROM sqlite_master WHERE name = ?")
        .get(index);
    return normalize((row?.sql ?? "").replace(/^[\s\S]*?\bWHERE\b/i, ""));
}

/** Every CHECK expression of a CREATE TABLE statement, normalised. */
function checksOf(sql: string): string[] {
    const out: string[] = [];
    const re = /\bCHECK\s*\(/gi;
    for (let m = re.exec(sql); m !== null; m = re.exec(sql)) {
        let depth = 1;
        let i = re.lastIndex;
        const start = i;
        for (; i < sql.length && depth > 0; i++) {
            if (sql[i] === "(") depth++;
            else if (sql[i] === ")") depth--;
        }
        out.push(normalize(sql.slice(start, i - 1)));
    }
    return out.sort();
}

/** Drops quoting, table prefixes, spaces and case, so both spellings of an expression match. */
function normalize(expr: string): string {
    return expr
        .replace(/[`"]/g, "")
        .replace(/\b[a-z_]+\./gi, "")
        .replace(/[\s()]/g, "")
        .toLowerCase();
}

// #endregion

describe("opening a database", () => {
    test("a new database gets every migration, search triggers included", async () => {
        const dir = await tempDir();
        const db = openDatabase(join(dir, "new.db"));
        const names = db.$client
            .query<{ name: string }, []>(
                "SELECT name FROM sqlite_master WHERE name LIKE 'search_%' ORDER BY name",
            )
            .all()
            .map((r) => r.name);
        expect(names).toContain("search_en");
        expect(names).toContain("search_terms_insert");
        expect(names).toContain("search_terms_delete");
        const strict = db.$client
            .query<{ strict: number }, []>(
                "SELECT strict FROM pragma_table_list WHERE name = 'entries'",
            )
            .get();
        expect(strict?.strict).toBe(1);
        expect(readdirSync(dir).filter((f) => f.includes(".backup-"))).toEqual([]);
        db.$client.close();
    });

    test("takes over a version 4 database without changing its data", async () => {
        const dir = await tempDir();
        const path = join(dir, "old.db");
        makeLegacyDb(path);
        const before = new Database(path, { readonly: true });
        const dumpBefore = dumpAll(before);
        before.close();

        const db = openDatabase(path);
        expect(onlyOldTables(dumpAll(db.$client), dumpBefore)).toEqual(dumpBefore);
        const recorded = db.$client
            .query<{ n: number }, []>("SELECT count(*) AS n FROM __drizzle_migrations")
            .get();
        expect(recorded?.n).toBe(migrationCount());
        // English search still finds the existing term through the existing index.
        const hit = db.$client
            .query<{ entry_id: string }, []>(
                "SELECT entry_id FROM search_terms WHERE id IN (SELECT rowid FROM search_en WHERE search_en MATCH 'letter')",
            )
            .all();
        expect(hit).toEqual([{ entry_id: "bn:000001" }]);
        db.$client.close();
        // A copy was made before anything changed.
        const backups = readdirSync(dir).filter((f) => f.startsWith("old.db.backup-"));
        expect(backups).toHaveLength(1);
        const copy = new Database(join(dir, backups[0] ?? ""), { readonly: true });
        expect(dumpAll(copy)).toEqual(dumpBefore);
        copy.close();
    });

    test("takes over a database that already has orphaned rows, leaving them alone", async () => {
        const dir = await tempDir();
        const path = join(dir, "old.db");
        makeLegacyDb(path);
        const legacy = new Database(path);
        legacy.run("PRAGMA foreign_keys = OFF");
        drizzle(legacy)
            .insert(schema.email_tokens)
            .values({ token_hash: "t", user_id: 99, purpose: "verify", expires_at: "x" })
            .run();
        legacy.close();
        const db = openDatabase(path);
        const n = db.$client
            .query<{ n: number }, []>("SELECT count(*) AS n FROM email_tokens")
            .get();
        expect(n?.n).toBe(1);
        db.$client.close();
    });

    test("opening again does nothing", async () => {
        const dir = await tempDir();
        const path = join(dir, "old.db");
        makeLegacyDb(path);
        openDatabase(path).$client.close();
        const again = openDatabase(path);
        const n = again.$client
            .query<{ n: number }, []>("SELECT count(*) AS n FROM __drizzle_migrations")
            .get();
        expect(n?.n).toBe(migrationCount());
        again.$client.close();
        expect(readdirSync(dir).filter((f) => f.includes(".backup-"))).toHaveLength(1);
    });

    test("refuses a database from an older schema than version 4", async () => {
        const dir = await tempDir();
        const path = join(dir, "v2.db");
        const client = new Database(path, { create: true });
        client.run("CREATE TABLE users (id INTEGER PRIMARY KEY)");
        client.run("PRAGMA user_version = 2");
        client.close();
        expect(() => openDatabase(path)).toThrow(DatabaseVersionError);
    });

    test("read-only open refuses a database that has not been migrated", async () => {
        const dir = await tempDir();
        const path = join(dir, "old.db");
        makeLegacyDb(path);
        expect(() => openDatabase(path, { readonly: true })).toThrow(DatabaseVersionError);
        openDatabase(path).$client.close();
        openDatabase(path, { readonly: true }).$client.close();
    });
});

describe("migrations that rebuild a table", () => {
    /** A copy of drizzle/ with one more migration appended. */
    async function withMigration(sql: string[]): Promise<string> {
        const dir = await tempDir();
        cpSync(MIGRATIONS_DIR, dir, { recursive: true });
        const journalPath = join(dir, "meta", "_journal.json");
        const journal = JSON.parse(readFileSync(journalPath, "utf8"));
        const last = journal.entries[journal.entries.length - 1];
        journal.entries.push({
            idx: journal.entries.length,
            version: last.version,
            when: last.when + 1000,
            tag: "0001_test",
            breakpoints: true,
        });
        writeFileSync(journalPath, JSON.stringify(journal));
        writeFileSync(join(dir, "0001_test.sql"), sql.join("\n--> statement-breakpoint\n"));
        return dir;
    }

    test("keep the rows of the tables that point at the rebuilt one", async () => {
        const dir = await tempDir();
        const path = join(dir, "old.db");
        makeLegacyDb(path);
        const migrations = await withMigration([
            "CREATE TABLE `__new_entries` (`id` text PRIMARY KEY NOT NULL, `lemma` text NOT NULL, `language` text NOT NULL, `homograph` integer, `search_key` text NOT NULL, `review_status` text NOT NULL, `reviewed_by` text, `reviewed_at` text, `review_note` text, `editorial_note` text, `extensions` text);",
            "INSERT INTO `__new_entries` SELECT * FROM `entries`;",
            "DROP TABLE `entries`;",
            "ALTER TABLE `__new_entries` RENAME TO `entries`;",
        ]);
        const db = openDatabase(path, { migrationsDir: migrations });
        const counts = db.$client
            .query<{ senses: number; glosses: number; terms: number; entries: number }, []>(
                "SELECT (SELECT count(*) FROM senses) AS senses, (SELECT count(*) FROM sense_glosses) AS glosses, (SELECT count(*) FROM search_terms) AS terms, (SELECT count(*) FROM entries) AS entries",
            )
            .get();
        expect(counts).toEqual({ senses: 1, glosses: 1, terms: 1, entries: 1 });
        // Foreign keys are back on for normal use.
        expect(db.$client.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get()).toEqual(
            {
                foreign_keys: 1,
            },
        );
        db.$client.close();
    });

    test("are refused when they rebuild search_terms", async () => {
        const dir = await tempDir();
        const path = join(dir, "old.db");
        makeLegacyDb(path);
        const migrations = await withMigration([
            "CREATE TABLE `__new_search_terms` (`id` integer PRIMARY KEY NOT NULL, `entry_id` text NOT NULL, `term` text NOT NULL);",
            "DROP TABLE `search_terms`;",
            "ALTER TABLE `__new_search_terms` RENAME TO `search_terms`;",
        ]);
        expect(() => openDatabase(path, { migrationsDir: migrations })).toThrow(
            DatabaseVersionError,
        );
        const check = new Database(path, { readonly: true });
        const terms = check
            .query<{ n: number }, []>("SELECT count(*) AS n FROM search_terms")
            .get();
        expect(terms?.n).toBe(1);
        check.close();
    });

    test("committed migrations never rebuild search_terms", () => {
        for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"))) {
            expect(readFileSync(join(MIGRATIONS_DIR, file), "utf8")).not.toContain(
                "__new_search_terms",
            );
        }
    });
});
