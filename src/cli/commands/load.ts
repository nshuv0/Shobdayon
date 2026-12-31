import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { entryCount, writeEntry } from "../../db/entries";
import { entry_versions, import_records } from "../../db/schema";
import { countUses, indexReady } from "../../db/search-index";
import { syncSources } from "../../db/sources";
import { fileLines } from "../../import/util";
import type { LexicalEntry } from "../../schema/entry";
import type { Source } from "../../schema/source";
import { EXPORT_SOURCES } from "../../store/exports";
import { isFile } from "../../store/fs";
import { decodeEntry } from "../../store/read";
import { checkDataset, toIndexEntry } from "../../validation/dataset-rules";
import {
    createSchemaValidators,
    defaultSchemaSource,
    type SchemaValidators,
} from "../../validation/schema-validator";
import { checkEntryValue, DatasetIOError, type EntryDeps } from "../../validation/validate";
import { loadRegistry, openOrCreate } from "./db";

const MAX_REPORTED = 30;

/**
 * Loads a JSONL dump (as written by `export`) into an empty database, all or nothing. Only
 * errors stop it; run `validate` afterwards for warnings. Media files are not part of a dump,
 * so their presence is not checked here. Exit: 0 ok, 1 refused or invalid lines, 2 IO.
 */
export async function runLoad(file: string, opts: { db: string; data: string }): Promise<number> {
    try {
        if (!isFile(file)) throw new DatasetIOError(`Dump not found: ${file}`);
        const validators = createSchemaValidators(defaultSchemaSource());
        const sources = loadRegistry(opts.data, validators);
        // A download's own registry also lists sources added in the admin portal.
        for (const s of dumpSources(file, validators)) {
            if (!sources.has(s.id)) sources.set(s.id, s);
        }
        const deps: EntryDeps = { validators, sources, mediaExists: () => true };

        const db = openOrCreate(opts.db);
        try {
            if (entryCount(db) > 0) {
                process.stderr.write(
                    `${opts.db} already has entries; load only fills an empty database.\n`,
                );
                return 1;
            }
            const entries: LexicalEntry[] = [];
            const seen = new Set<string>();
            const errors: string[] = [];
            let n = 0;
            for await (const line of fileLines(file)) {
                n++;
                if (line.trim() === "") continue;
                const label = `line ${n}`;
                const decoded = decodeEntry(new TextEncoder().encode(line));
                if (!decoded.ok) {
                    for (const i of decoded.issues) {
                        errors.push(`${label}: json-parse ${i.path} ${i.message}`);
                    }
                    continue;
                }
                const checked = checkEntryValue(label, decoded.value, deps);
                for (const f of checked.findings) {
                    if (f.severity === "error") {
                        errors.push(`${label}: ${f.code} ${f.path} ${f.message}`);
                    }
                }
                if (checked.index === null) continue;
                // Schema-valid, so the cast is safe.
                const entry = decoded.value as LexicalEntry;
                if (seen.has(entry.id)) errors.push(`${label}: duplicate-id ${entry.id}`);
                seen.add(entry.id);
                entries.push(entry);
            }
            if (errors.length === 0) {
                for (const f of checkDataset(entries.map((e) => toIndexEntry(e.id, e)))) {
                    if (f.severity === "error")
                        errors.push(`${f.file} ${f.code} ${f.path}: ${f.message}`);
                }
            }
            if (errors.length > 0) {
                const more =
                    errors.length > MAX_REPORTED ? `\n… ${errors.length - MAX_REPORTED} more` : "";
                process.stderr.write(
                    `Nothing was loaded:\n${errors.slice(0, MAX_REPORTED).join("\n")}${more}\n`,
                );
                return 1;
            }
            const loaded = db.transaction(
                () => {
                    if (
                        entryCount(db) ||
                        db
                            .select({ id: entry_versions.entry_id })
                            .from(entry_versions)
                            .limit(1)
                            .get() ||
                        db
                            .select({ id: import_records.entry_id })
                            .from(import_records)
                            .limit(1)
                            .get()
                    )
                        return false;
                    syncSources(db, [...sources.values()]);
                    for (const entry of entries) writeEntry(db, entry);
                    if (indexReady(db)) countUses(db);
                    return true;
                },
                { behavior: "immediate" },
            );
            if (!loaded) {
                process.stderr.write(
                    "Load requires a database without entries, history or import records.\n",
                );
                return 1;
            }
            process.stdout.write(`Loaded ${entries.length} entries into ${opts.db}\n`);
            return 0;
        } finally {
            db.$client.close();
        }
    } catch (e) {
        if (e instanceof DatasetIOError || (e instanceof Error && "code" in e)) {
            process.stderr.write(`${e.message}\n`);
            return 2;
        }
        throw e;
    }
}

/** The `sources.json` written beside a dump by `export`, if there is a valid one. */
function dumpSources(file: string, validators: SchemaValidators): Source[] {
    const path = join(dirname(file), EXPORT_SOURCES);
    if (!isFile(path)) return [];
    const decoded = decodeEntry(new Uint8Array(readFileSync(path)));
    if (!decoded.ok || validators.registry(decoded.value).length > 0) {
        throw new DatasetIOError(`Source registry beside the dump is invalid: ${path}`);
    }
    return decoded.value as Source[];
}
