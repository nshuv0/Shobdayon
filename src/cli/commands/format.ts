import { join } from "node:path";
import type { LexicalEntry } from "../../schema/entry";
import { canonicalizeEntry } from "../../store/canonical";
import { isDirectory } from "../../store/fs";
import { pathToEntryId } from "../../store/paths";
import { decodeEntry, listEntryFiles } from "../../store/read";
import { createSchemaValidators, defaultSchemaSource } from "../../validation/schema-validator";
import { DatasetIOError } from "../../validation/validate";

/**
 * Rewrites entry files in canonical form. Never touches files that fail to decode, fail the
 * schema or sit at a non-entry path; those are listed as skipped. Exit: 0 ok, 1 skipped or
 * (`--check`) would change, 2 IO failure.
 */
export async function runFormat(opts: { check: boolean; data: string }): Promise<number> {
    try {
        const entriesDir = join(opts.data, "entries");
        if (!isDirectory(opts.data)) {
            throw new DatasetIOError(`Data directory not found: ${opts.data}`);
        }
        if (!isDirectory(entriesDir)) {
            throw new DatasetIOError(`Entries directory not found: ${entriesDir}`);
        }
        let validators: ReturnType<typeof createSchemaValidators>;
        try {
            validators = createSchemaValidators(defaultSchemaSource());
        } catch (cause) {
            throw new DatasetIOError("Cannot load JSON schemas (run `shobdayon schema build`).", {
                cause,
            });
        }

        let changed = 0;
        const skipped: string[] = [];
        for (const { file, regular } of await listEntryFiles(opts.data)) {
            if (!regular) {
                skipped.push(file);
                continue;
            }
            const abs = join(opts.data, file);
            const bytes = new Uint8Array(await Bun.file(abs).arrayBuffer());
            const decoded = decodeEntry(bytes);
            if (
                pathToEntryId(file) === null ||
                !decoded.ok ||
                validators.entry(decoded.value).length > 0
            ) {
                skipped.push(file);
                continue;
            }
            const canonical = new TextEncoder().encode(
                canonicalizeEntry(decoded.value as LexicalEntry),
            );
            if (sameBytes(bytes, canonical)) continue;
            changed++;
            if (opts.check) {
                process.stdout.write(`${file}\n`);
            } else {
                await Bun.write(abs, canonical);
                process.stdout.write(`formatted ${file}\n`);
            }
        }

        for (const file of skipped) {
            process.stderr.write(`skipped (invalid, not modified): ${file}\n`);
        }
        if (skipped.length > 0) return 1;
        return opts.check && changed > 0 ? 1 : 0;
    } catch (e) {
        if (e instanceof DatasetIOError) {
            process.stderr.write(`${e.message}\n`);
            return 2;
        }
        if (e instanceof Error && "code" in e) {
            process.stderr.write(`I/O error: ${e.message}\n`);
            return 2;
        }
        throw e;
    }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i]);
}
