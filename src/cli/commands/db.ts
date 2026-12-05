import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseVersionError, openDatabase } from "../../db/open";
import type { Source } from "../../schema/source";
import { isFile } from "../../store/fs";
import { decodeEntry } from "../../store/read";
import type { SchemaValidators } from "../../validation/schema-validator";
import { DatasetIOError } from "../../validation/validate";

/** Opens a database that must already exist (validate, export); problems are IO errors. */
export function openExisting(path: string): Database {
    if (!isFile(path)) {
        throw new DatasetIOError(
            `Database not found: ${path} (create it with \`shobdayon load\` or \`shobdayon import\`)`,
        );
    }
    return openOrCreate(path);
}

/** Opens or creates the database and applies migrations; problems are IO errors. */
export function openOrCreate(path: string): Database {
    try {
        return openDatabase(path);
    } catch (e) {
        if (e instanceof DatabaseVersionError) throw new DatasetIOError(e.message);
        if (e instanceof Error) throw new DatasetIOError(`Cannot open ${path}: ${e.message}`);
        throw e;
    }
}

/** The source registry, which must be valid (`validate` reports why it is not). */
export function loadRegistry(dataDir: string, validators: SchemaValidators): Map<string, Source> {
    const path = join(dataDir, "sources", "sources.json");
    if (!isFile(path)) throw new DatasetIOError(`Source registry not found: ${path}`);
    const decoded = decodeEntry(new Uint8Array(readFileSync(path)));
    if (!decoded.ok || validators.registry(decoded.value).length > 0) {
        throw new DatasetIOError(
            `Source registry is invalid: ${path} (run \`shobdayon validate\`)`,
        );
    }
    return new Map((decoded.value as Source[]).map((s) => [s.id, s]));
}
