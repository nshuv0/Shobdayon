import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { creditRevision } from "../../auth/credits";
import { readAllEntries } from "../../db/entries";
import { readSources } from "../../db/sources";
import { canonicalizeEntry } from "../../store/canonical";
import { EXPORT_ENTRIES, EXPORT_REVISION, EXPORT_SOURCES } from "../../store/exports";
import { DatasetIOError } from "../../validation/validate";
import { openExisting } from "./db";

/**
 * Writes the public download: every entry as one canonical JSON line (sorted by ID) and the
 * source registry. Files are written beside their final name and renamed, so a reader never
 * sees a half-written dump. Notes for editors are left out. Exit: 0 ok, 2 IO.
 */
export async function runExport(opts: { db: string; out: string }): Promise<number> {
    try {
        const db = openExisting(opts.db);
        const suffix = `.${randomUUID()}.tmp`;
        const entriesPath = join(opts.out, EXPORT_ENTRIES);
        const sourcesPath = join(opts.out, EXPORT_SOURCES);
        const revisionPath = join(opts.out, EXPORT_REVISION);
        try {
            mkdirSync(opts.out, { recursive: true });
            const { entries, sources, revision } = db.transaction(() => ({
                entries: readAllEntries(db),
                sources: readSources(db),
                revision: creditRevision(db),
            }));
            const writer = Bun.file(entriesPath + suffix).writer();
            for (const { editorial_note: _, ...entry } of entries) {
                writer.write(`${JSON.stringify(JSON.parse(canonicalizeEntry(entry)))}\n`);
            }
            await writer.end();
            writeFileSync(sourcesPath + suffix, `${JSON.stringify(sources, null, 2)}\n`);
            writeFileSync(revisionPath + suffix, revision);
            db.transaction(
                () => {
                    if (creditRevision(db) !== revision)
                        throw new DatasetIOError(
                            "Credits changed during export. Run export again.",
                        );
                    renameSync(sourcesPath + suffix, sourcesPath);
                    renameSync(entriesPath + suffix, entriesPath);
                    renameSync(revisionPath + suffix, revisionPath);
                },
                { behavior: "immediate" },
            );
            process.stdout.write(`Exported ${entries.length} entries to ${opts.out}\n`);
            return 0;
        } finally {
            db.$client.close();
            for (const path of [entriesPath, sourcesPath, revisionPath])
                rmSync(path + suffix, { force: true });
        }
    } catch (e) {
        if (e instanceof DatasetIOError || (e instanceof Error && "code" in e)) {
            process.stderr.write(`${e.message}\n`);
            return 2;
        }
        throw e;
    }
}
