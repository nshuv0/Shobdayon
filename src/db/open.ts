import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { findRoot } from "../config/settings";

/** The database. A Drizzle transaction is also a `Db`, so functions nest inside each other. */
export type Db = BunSQLiteDatabase;

/** What `openDatabase` returns: the `Db` plus the underlying connection, to close it. */
export type Connection = Db & { $client: Database };

type Migration = ReturnType<typeof readMigrationFiles>[number];

/** The database is missing, too old for read-only use, or newer than this code knows. */
export class DatabaseVersionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DatabaseVersionError";
    }
}

/** `<dataDir>/shobdayon.db`. */
export function defaultDbPath(dataDir: string): string {
    return join(dataDir, "shobdayon.db");
}

// Databases made before Drizzle counted their migrations with `PRAGMA user_version`; the last
// such schema is 4, and it is exactly what the baseline migration builds.
const LEGACY_VERSION = 4;
const MIGRATIONS_TABLE = "__drizzle_migrations";

/**
 * Opens (creating if needed) the database and applies pending migrations from `drizzle/`.
 * Read-only mode never migrates: it fails unless every migration is applied. A database from
 * before Drizzle (schema version 4) is taken over without touching its data; a copy of any
 * existing database is made first (`<file>.backup-<time>`).
 */
export function openDatabase(
    path: string,
    opts: { readonly?: boolean; migrationsDir?: string } = {},
): Connection {
    const dir = opts.migrationsDir ?? migrationsDir();
    const migrations = readMigrationFiles({ migrationsFolder: dir });
    const newest = migrations[migrations.length - 1];
    if (newest === undefined)
        throw new DatabaseVersionError("There are no migrations in drizzle/.");

    if (opts.readonly === true) {
        const client = new Database(path, { readonly: true, strict: true });
        if (lastApplied(client) !== newest.folderMillis) {
            client.close();
            throw new DatabaseVersionError(
                `${path} is not at the newest schema (run any shobdayon command that writes, such as \`shobdayon validate\`).`,
            );
        }
        client.run("PRAGMA foreign_keys = ON");
        return drizzle(client);
    }

    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const client = new Database(path, { create: true, strict: true });
    try {
        client.run("PRAGMA journal_mode = WAL");
        const db = drizzle(client);
        const applied = lastApplied(client);
        if (applied !== null && applied > newest.folderMillis) {
            throw new DatabaseVersionError(`${path} was migrated by newer code than this.`);
        }
        const legacy = isLegacy(client);
        if (applied !== newest.folderMillis || legacy) {
            const existing = legacy || applied !== null;
            if (existing && path !== ":memory:") backUp(client, path);
            if (legacy) markBaselineApplied(client, migrations, path);
            runPending(db, client, migrations, dir);
        }
        client.run("PRAGMA foreign_keys = ON");
        return db;
    } catch (error) {
        client.close();
        throw error;
    }
}

// #region Migrating

/**
 * `drizzle/` next to `src/` when running from the repository (any working directory); otherwise
 * found from the working directory, as in the website's build.
 */
function migrationsDir(): string {
    const here =
        typeof import.meta.dir === "string" ? join(import.meta.dir, "..", "..", "drizzle") : "";
    return here !== "" && existsSync(here) ? here : join(findRoot(), "drizzle");
}

/**
 * Runs the migrator with foreign keys off: a migration that rebuilds a table drops the old one, and
 * with them on that would delete every child row through ON DELETE CASCADE. `PRAGMA foreign_keys`
 * does nothing inside a transaction, so it has to be set here, before the migrator starts one.
 */
function runPending(db: Db, client: Database, migrations: Migration[], dir: string): void {
    const last = lastApplied(client);
    for (const m of migrations) {
        if (last !== null && m.folderMillis <= last) continue;
        // Rebuilding the search table would drop the triggers that keep English search working.
        if (m.sql.some((s) => /__new_search_terms/.test(s))) {
            throw new DatabaseVersionError(
                `A migration rebuilds search_terms, which would lose its search triggers: ${m.hash}`,
            );
        }
    }
    // Rows that already point at missing rows are not this migration's doing; only new ones fail.
    const before = new Set(orphanRows(client));
    client.run("PRAGMA foreign_keys = OFF");
    try {
        migrate(db, { migrationsFolder: dir });
        const added = orphanRows(client).filter((o) => !before.has(o));
        if (added.length > 0) {
            throw new DatabaseVersionError(
                `Migrating left ${added.length} row(s) pointing at missing rows; restore the backup copy next to the database.`,
            );
        }
    } finally {
        client.run("PRAGMA foreign_keys = ON");
    }
}

/** `PRAGMA foreign_key_check` as strings: child table, row, parent table, which key. */
function orphanRows(client: Database): string[] {
    return client
        .query<{ table: string; rowid: number | null; parent: string; fkid: number }, []>(
            "PRAGMA foreign_key_check",
        )
        .all()
        .map((r) => `${r.table}|${r.rowid}|${r.parent}|${r.fkid}`);
}

/** A database from before Drizzle: schema version 4 and no migrations table. */
function isLegacy(client: Database): boolean {
    if (hasMigrationsTable(client)) return false;
    const version = userVersion(client);
    if (version === 0) return false;
    if (version !== LEGACY_VERSION) {
        throw new DatabaseVersionError(
            `The database has schema version ${version}; open it with the previous release first to bring it to ${LEGACY_VERSION}.`,
        );
    }
    return true;
}

/** Records the baseline migration as done: the tables already exist exactly as it makes them. */
function markBaselineApplied(client: Database, migrations: Migration[], path: string): void {
    const baseline = migrations[0];
    if (baseline === undefined)
        throw new DatabaseVersionError(`No baseline migration for ${path}.`);
    client.transaction(() => {
        client.run(
            `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`,
        );
        client.run(`INSERT INTO ${MIGRATIONS_TABLE} (hash, created_at) VALUES (?, ?)`, [
            baseline.hash,
            baseline.folderMillis,
        ]);
    })();
}

/** A consistent copy next to the database, made before anything in it changes. */
function backUp(client: Database, path: string): void {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    let target = `${path}.backup-${stamp}`;
    for (let n = 2; existsSync(target); n++) target = `${path}.backup-${stamp}-${n}`;
    client.run("VACUUM INTO ?", [target]);
}

function hasMigrationsTable(client: Database): boolean {
    return (
        client
            .query<{ n: number }, [string]>(
                "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?",
            )
            .get(MIGRATIONS_TABLE)?.n === 1
    );
}

/** The time of the newest applied migration, or null when none was. */
function lastApplied(client: Database): number | null {
    if (!hasMigrationsTable(client)) return null;
    const row = client
        .query<{ created_at: number | null }, []>(
            `SELECT max(created_at) AS created_at FROM ${MIGRATIONS_TABLE}`,
        )
        .get();
    return row?.created_at == null ? null : Number(row.created_at);
}

function userVersion(client: Database): number {
    return (
        client.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0
    );
}

// #endregion
