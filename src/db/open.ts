import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { MIGRATIONS } from "./migrations";

/** The database is missing, too old for read-only use, or newer than this code knows. */
export class DatabaseVersionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "DatabaseVersionError";
    }
}

/** `$SHOBDAYON_DB`, else `<dataDir>/shobdayon.db`. */
export function defaultDbPath(dataDir: string): string {
    return process.env["SHOBDAYON_DB"] ?? join(dataDir, "shobdayon.db");
}

/**
 * Opens (creating if needed) the database and applies pending migrations. Read-only mode never
 * migrates: it fails unless the schema is exactly the one this code expects.
 */
export function openDatabase(path: string, opts: { readonly?: boolean } = {}): Database {
    if (opts.readonly === true) {
        const db = new Database(path, { readonly: true, strict: true });
        const version = userVersion(db);
        if (version !== MIGRATIONS.length) {
            db.close();
            throw new DatabaseVersionError(
                `${path} has schema version ${version}; expected ${MIGRATIONS.length} (run any shobdayon command that writes, such as \`shobdayon validate\`).`,
            );
        }
        db.run("PRAGMA foreign_keys = ON");
        return db;
    }
    mkdirSync(dirname(path), { recursive: true });
    const db = new Database(path, { create: true, strict: true });
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA foreign_keys = ON");
    migrate(db, path);
    return db;
}

function migrate(db: Database, path: string): void {
    const version = userVersion(db);
    if (version > MIGRATIONS.length) {
        db.close();
        throw new DatabaseVersionError(
            `${path} has schema version ${version}, newer than this code (${MIGRATIONS.length}).`,
        );
    }
    for (let i = version; i < MIGRATIONS.length; i++) {
        const sql = MIGRATIONS[i];
        if (sql === undefined) break;
        db.transaction(() => {
            db.exec(sql);
            db.run(`PRAGMA user_version = ${i + 1}`);
        })();
    }
}

function userVersion(db: Database): number {
    const row = db.query<{ user_version: number }, []>("PRAGMA user_version").get();
    return row?.user_version ?? 0;
}
