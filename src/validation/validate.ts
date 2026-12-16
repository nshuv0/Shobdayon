import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readAllEntries } from "../db/entries";
import type { Db } from "../db/open";
import { readSources, syncSources } from "../db/sources";
import { knownLabels } from "../lists/terms";
import type { LexicalEntry } from "../schema/entry";
import type { Source } from "../schema/source";
import { SHOBDAYON_SOURCE_ID } from "../schema/vocab";
import { isDirectory, isFile } from "../store/fs";
import { decodeEntry } from "../store/read";
import { checkDataset, type IndexedEntry, toIndexEntry } from "./dataset-rules";
import { checkEntry, type EntryContext } from "./entry-rules";
import { applyStrict } from "./report";
import {
    createSchemaValidators,
    defaultSchemaSource,
    type SchemaValidators,
} from "./schema-validator";
import { FINDING_SEVERITY, type Finding, type FindingCode, type ValidationReport } from "./types";

export type { ValidationReport } from "./types";

/** What {@link checkEntryValue} needs besides the entry itself; no filesystem access. */
export type EntryDeps = Omit<EntryContext, "file"> & {
    validators: Pick<SchemaValidators, "entry">;
};

/** The data dir, registry, database or schema files are missing or unreadable (CLI exit 2). */
export class DatasetIOError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = "DatasetIOError";
    }
}

const REGISTRY_FILE = "sources/sources.json";

/**
 * Validates the registry file and every entry in the database. A valid registry is synced into
 * the database first. `dataDir` holds the registry and the media files.
 */
export function validateDatabase(
    db: Db,
    opts: { strict: boolean; dataDir: string; schemaDir?: string },
): ValidationReport {
    const dataDir = opts.dataDir;
    if (!isDirectory(dataDir)) throw new DatasetIOError(`Data directory not found: ${dataDir}`);
    const registryPath = join(dataDir, REGISTRY_FILE);
    if (!isFile(registryPath)) {
        throw new DatasetIOError(`Source registry not found: ${registryPath}`);
    }

    let validators: SchemaValidators;
    try {
        validators = createSchemaValidators(opts.schemaDir ?? defaultSchemaSource());
    } catch (err) {
        throw new DatasetIOError(`Cannot load schema files: ${describe(err)}`);
    }

    const findings: Finding[] = [];
    const addAt = (code: FindingCode, file: string, path: string, message: string): void => {
        findings.push({ code, severity: FINDING_SEVERITY[code], file, path, message });
    };

    const sources = loadRegistry(registryPath, validators.registry, addAt);
    if (findings.length === 0) {
        syncSources(db, [...sources.values()]);
        // Sources added in the admin portal live only in the database.
        for (const s of readSources(db)) if (!sources.has(s.id)) sources.set(s.id, s);
    }
    const deps: EntryDeps = {
        validators,
        sources,
        labels: knownLabels(db),
        mediaExists: (kind, rel) =>
            existsSync(join(dataDir, kind === "audio" ? "audio" : "images", rel)),
    };

    let entries: LexicalEntry[];
    try {
        entries = readAllEntries(db);
    } catch (err) {
        throw new DatasetIOError(`Cannot read entries from the database: ${describe(err)}`, {
            cause: err,
        });
    }
    const index: IndexedEntry[] = [];
    for (const entry of entries) {
        const checked = checkEntryValue(entry.id, entry, deps);
        findings.push(...checked.findings);
        if (checked.index !== null) index.push(checked.index);
    }

    findings.push(...checkDataset(index));
    return {
        findings: opts.strict ? applyStrict(findings) : findings,
        entryCount: entries.length,
        strict: opts.strict,
    };
}

/**
 * Validates one entry value without filesystem access (media checks go through
 * `deps.mediaExists`): schema, then the per-entry rules. Returns its findings and, for a
 * schema-valid entry, its index entry. `label` names the entry in findings (its ID, or a line).
 *
 * A backend validates a submission the same way, then runs
 * `checkDataset([...existingIndex, submission.index])` with the submission last, so
 * cross-entry findings such as `duplicate-id` land on the submission.
 */
export function checkEntryValue(
    label: string,
    value: unknown,
    deps: EntryDeps,
): { findings: Finding[]; index: IndexedEntry | null } {
    const findings: Finding[] = [];
    const issues = deps.validators.entry(value);
    if (issues.length > 0) {
        for (const issue of issues) {
            findings.push({
                code: "schema",
                severity: FINDING_SEVERITY.schema,
                file: label,
                path: issue.path,
                message: issue.message,
            });
        }
        return { findings, index: null };
    }
    // Schema-valid, so the cast is safe.
    const entry = value as LexicalEntry;
    findings.push(
        ...checkEntry(entry, {
            file: label,
            sources: deps.sources,
            mediaExists: deps.mediaExists,
            ...(deps.labels === undefined ? {} : { labels: deps.labels }),
        }),
    );
    return { findings, index: toIndexEntry(label, entry) };
}

function loadRegistry(
    registryPath: string,
    check: (data: unknown) => { path: string; message: string }[],
    add: (code: FindingCode, file: string, path: string, message: string) => void,
): Map<string, Source> {
    const sources = new Map<string, Source>();
    let bytes: Uint8Array;
    try {
        bytes = new Uint8Array(readFileSync(registryPath));
    } catch (err) {
        throw new DatasetIOError(`Cannot read source registry ${registryPath}: ${describe(err)}`, {
            cause: err,
        });
    }
    const decoded = decodeEntry(bytes);
    if (!decoded.ok) {
        for (const issue of decoded.issues) {
            add("json-parse", REGISTRY_FILE, issue.path, issue.message);
        }
        return sources;
    }
    const issues = check(decoded.value);
    for (const issue of issues) add("schema", REGISTRY_FILE, issue.path, issue.message);
    if (issues.length > 0) return sources;

    // Schema-valid, so the registry is an array of Source.
    for (const [i, source] of (decoded.value as Source[]).entries()) {
        if (sources.has(source.id)) {
            add(
                "duplicate-id",
                REGISTRY_FILE,
                `/${i}/id`,
                `Source ID "${source.id}" is duplicated.`,
            );
        } else {
            sources.set(source.id, source);
        }
    }
    if (!sources.has(SHOBDAYON_SOURCE_ID)) {
        add(
            "schema",
            REGISTRY_FILE,
            "",
            `Registry must contain the "${SHOBDAYON_SOURCE_ID}" source.`,
        );
    }
    return sources;
}

function describe(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}
