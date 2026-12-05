import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readAllEntries, writeEntry } from "../../db/entries";
import { loadIdMap, saveIdMap } from "../../db/id-maps";
import { syncSources } from "../../db/sources";
import { appendVersion, currentVersion } from "../../edit/history";
import { ADAPTERS } from "../../import/adapters";
import { applyImport } from "../../import/apply";
import { FETCH_PLANS } from "../../import/fetch";
import { buildImportReport, renderImportReport } from "../../import/report";
import { type Contribution, isSkipped, type Skipped, type SourceId } from "../../import/types";
import type { LexicalEntry } from "../../schema/entry";
import type { Source } from "../../schema/source";
import { isFile } from "../../store/fs";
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
        const sources = loadRegistry(opts.data, validators);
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

        const db = openOrCreate(opts.db);
        try {
            syncSources(db, [...sources.values()]);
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
                return 1;
            }

            const contributions: Contribution[] = [];
            const skipped: Skipped[] = [];
            for await (const x of ADAPTERS[source].read(input)) {
                if (isSkipped(x)) skipped.push(x);
                else contributions.push(x);
            }

            const result = applyImport(entries, source, contributions, loadIdMap(db, source));
            const errors = validateChanged(result.changed, validators, sources, opts.data);
            if (errors.length > 0) {
                process.stderr.write(
                    `Import produced invalid entries; nothing was written:\n${errors.slice(0, 30).join("\n")}\n`,
                );
                return 1;
            }

            const report = buildImportReport(source, result, skipped, opts.dryRun);
            if (!opts.dryRun) {
                const at = new Date().toISOString();
                db.transaction(() => {
                    for (const entry of result.changed.values()) {
                        writeEntry(db, entry);
                        // Words a person has edited keep a complete history; others get none.
                        const n = currentVersion(db, entry.id);
                        if (n > 0) {
                            appendVersion(db, {
                                entryId: entry.id,
                                n: n + 1,
                                entry,
                                kind: "import",
                                at,
                                authorId: null,
                                reviewerId: null,
                                reason: `import: ${source}`,
                                proposalId: null,
                            });
                        }
                    }
                    saveIdMap(db, result.idMap);
                });
            }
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
        if (e instanceof DatasetIOError || (e instanceof Error && "code" in e)) {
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
