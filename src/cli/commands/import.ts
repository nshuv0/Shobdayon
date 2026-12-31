import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readAllEntries, writeEntry } from "../../db/entries";
import { loadIdMap, saveIdMap } from "../../db/id-maps";
import { DatabaseVersionError, openDatabase } from "../../db/open";
import { countUses, indexReady } from "../../db/search-index";
import { readSources, syncSources } from "../../db/sources";
import { commitChange, currentVersion, nextEntryId, reservedItemIds } from "../../edit/history";
import { ADAPTERS } from "../../import/adapters";
import { applyImport } from "../../import/apply";
import { FETCH_PLANS } from "../../import/fetch";
import { buildImportReport, renderImportReport } from "../../import/report";
import { type Contribution, isSkipped, type Skipped, type SourceId } from "../../import/types";
import type { LexicalEntry } from "../../schema/entry";
import type { Source } from "../../schema/source";
import { isFile } from "../../store/fs";
import { checkDataset, toIndexEntry } from "../../validation/dataset-rules";
import {
    createSchemaValidators,
    defaultSchemaSource,
    type SchemaValidators,
} from "../../validation/schema-validator";
import { checkEntryValue, DatasetIOError } from "../../validation/validate";
import { loadRegistry, openOrCreate } from "./db";

export type ImportOptions = {
    data: string;
    db: string;
    input?: string;
    dryRun: boolean;
    root: string;
};

/**
 * Imports one source into the database. Refuses to start if existing entries fail the schema,
 * and writes nothing if any imported entry fails validation. Exit: 0 ok, 1 invalid data, 2 IO.
 */
export async function runImport(source: SourceId, opts: ImportOptions): Promise<number> {
    try {
        const validators = createSchemaValidators(defaultSchemaSource());
        const registry = loadRegistry(opts.data, validators);
        const sources = new Map(registry);
        if (!sources.has(source)) {
            process.stderr.write(`Source "${source}" is not in data/sources/sources.json.\n`);
            return 1;
        }
        const input = opts.input ?? join(opts.root, FETCH_PLANS[source].output);
        if (!isFile(input)) {
            throw new DatasetIOError(
                `Input not found: ${input} (run \`shobdayon fetch ${source}\`)`,
            );
        }

        // Never hold a SQLite transaction across an asynchronous read.
        const contributions: Contribution[] = [];
        const skipped: Skipped[] = [];
        for await (const x of ADAPTERS[source].read(input)) {
            if (isSkipped(x)) skipped.push(x);
            else contributions.push(x);
        }

        const db = opts.dryRun
            ? isFile(opts.db)
                ? openDatabase(opts.db, { readonly: true })
                : openDatabase(":memory:")
            : openOrCreate(opts.db);
        try {
            // The merge and its writes share a snapshot. A concurrent WAL commit makes
            // upgrading this read transaction fail instead of replacing someone else's edit.
            const report = db.transaction(() => {
                for (const s of readSources(db)) if (!sources.has(s.id)) sources.set(s.id, s);
                const entries = new Map<string, LexicalEntry>();
                const problems: string[] = [];
                for (const entry of readAllEntries(db)) {
                    if (validators.entry(entry).length > 0)
                        problems.push(`${entry.id}: fails the schema`);
                    entries.set(entry.id, entry);
                }
                if (problems.length > 0) {
                    process.stderr.write(
                        `Existing data is invalid; fix it first (run \`shobdayon validate\`):\n${problems.slice(0, 20).join("\n")}\n`,
                    );
                    return null;
                }
                const result = applyImport(entries, source, contributions, loadIdMap(db, source), {
                    next: nextEntryId(db),
                    items: reservedItemIds(db),
                });
                const errors = validateChanged(result.changed, validators, sources, opts.data);
                if (errors.length === 0 && result.changed.size > 0) {
                    const index = Array.from(new Map([...entries, ...result.changed]), ([id, e]) =>
                        toIndexEntry(id, e),
                    );
                    for (const f of checkDataset(index))
                        if (f.severity === "error")
                            errors.push(`${f.file} ${f.code} ${f.path}: ${f.message}`);
                }
                if (errors.length > 0) {
                    process.stderr.write(
                        `Import produced invalid entries; nothing was written:\n${errors.slice(0, 30).join("\n")}\n`,
                    );
                    return null;
                }

                if (!opts.dryRun) {
                    syncSources(db, [...registry.values()]);
                    const now = new Date();
                    for (const entry of result.changed.values()) {
                        if (!entries.has(entry.id)) writeEntry(db, entry);
                        else {
                            // Even a draft without history may be open in somebody's editor.
                            commitChange(
                                db,
                                {
                                    entryId: entry.id,
                                    baseN: currentVersion(db, entry.id),
                                    entry,
                                    kind: "import",
                                    authorId: null,
                                    reason: `import: ${source}`,
                                },
                                now,
                            );
                        }
                    }
                    saveIdMap(db, result.idMap);
                    if (result.changed.size && indexReady(db)) countUses(db);
                }
                return buildImportReport(source, result, skipped, opts.dryRun);
            });
            if (report === null) return 1;
            const reportDir = join(opts.root, dirname(FETCH_PLANS[source].output));
            mkdirSync(reportDir, { recursive: true });
            writeFileSync(
                join(reportDir, "import-report.json"),
                `${JSON.stringify(report, null, 2)}\n`,
            );
            process.stdout.write(renderImportReport(report));
            return 0;
        } finally {
            db.$client.close();
        }
    } catch (e) {
        const cause = e instanceof Error && e.cause instanceof Error ? e.cause : e;
        if (
            cause instanceof Error &&
            "code" in cause &&
            String(cause.code).startsWith("SQLITE_BUSY")
        ) {
            process.stderr.write(
                "Database changed or busy during import. Nothing was committed. Retry the import.\n",
            );
            return 2;
        }
        if (
            e instanceof DatabaseVersionError ||
            e instanceof DatasetIOError ||
            (e instanceof Error && "code" in e)
        ) {
            process.stderr.write(`${e.message}\n`);
            return 2;
        }
        throw e;
    }
}

function validateChanged(
    changed: ReadonlyMap<string, LexicalEntry>,
    validators: SchemaValidators,
    sources: ReadonlyMap<string, Source>,
    dataDir: string,
): string[] {
    const errors: string[] = [];
    const deps = {
        validators,
        sources,
        mediaExists: (kind: "audio" | "image", rel: string) =>
            isFile(join(dataDir, kind === "audio" ? "audio" : "images", rel)),
    };
    for (const [id, entry] of changed) {
        for (const f of checkEntryValue(id, entry, deps).findings) {
            if (f.severity === "error") errors.push(`${id} ${f.code} ${f.path}: ${f.message}`);
        }
    }
    return errors;
}
