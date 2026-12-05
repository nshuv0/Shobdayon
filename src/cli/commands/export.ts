import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { readAllEntries } from "../../db/entries";
import { readSources } from "../../db/sources";
import { canonicalizeEntry } from "../../store/canonical";
import { EXPORT_ENTRIES, EXPORT_SOURCES } from "../../store/exports";
import { DatasetIOError } from "../../validation/validate";
import { openExisting } from "./db";

/**
 * Writes the public download: every entry as one canonical JSON line (sorted by ID) and the
 * source registry. Files are written beside their final name and renamed, so a reader never
 * sees a half-written dump. Exit: 0 ok, 2 IO.
 */
export async function runExport(opts: { db: string; out: string }): Promise<number> {
    try {
        const db = openExisting(opts.db);
        try {
            mkdirSync(opts.out, { recursive: true });
            const entries = readAllEntries(db);
            const entriesPath = join(opts.out, EXPORT_ENTRIES);
            const writer = Bun.file(`${entriesPath}.tmp`).writer();
            for (const entry of entries) {
                writer.write(`${JSON.stringify(JSON.parse(canonicalizeEntry(entry)))}\n`);
            }
            await writer.end();
            renameSync(`${entriesPath}.tmp`, entriesPath);

            const sourcesPath = join(opts.out, EXPORT_SOURCES);
            await Bun.write(`${sourcesPath}.tmp`, `${JSON.stringify(readSources(db), null, 2)}\n`);
            renameSync(`${sourcesPath}.tmp`, sourcesPath);
            process.stdout.write(`Exported ${entries.length} entries to ${opts.out}\n`);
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
