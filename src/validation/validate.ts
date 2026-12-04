import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { LexicalEntry } from "../schema/entry";
import type { Source } from "../schema/source";
import { SHOBDAYON_SOURCE_ID } from "../schema/vocab";
import { canonicalizeEntry } from "../store/canonical";
import { isDirectory, isFile } from "../store/fs";
import { pathToEntryId } from "../store/paths";
import { decodeEntry, type EntryFile, listEntryFiles } from "../store/read";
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

/** What {@link checkEntryFile} needs besides the file itself; no filesystem access. */
export type EntryFileDeps = Omit<EntryContext, "file"> & {
    validators: Pick<SchemaValidators, "entry">;
};

/** The data dir, registry or schema files are missing or unreadable (CLI exit code 2). */
export class DatasetIOError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = "DatasetIOError";
    }
}

const REGISTRY_FILE = "sources/sources.json";

/** Validates the registry and every entry file under `dataDir`. */
export async function validateDataset(
    dataDir: string,
    opts: { strict: boolean; schemaDir?: string },
): Promise<ValidationReport> {
    if (!isDirectory(dataDir)) throw new DatasetIOError(`Data directory not found: ${dataDir}`);
    const entriesDir = join(dataDir, "entries");
    if (!isDirectory(entriesDir)) {
        throw new DatasetIOError(`Entries directory not found: ${entriesDir}`);
    }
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
    const deps: EntryFileDeps = {
        validators,
        sources,
        mediaExists: (kind, rel) =>
            existsSync(join(dataDir, kind === "audio" ? "audio" : "images", rel)),
    };

    const index: IndexedEntry[] = [];
    let files: EntryFile[];
    try {
        files = await listEntryFiles(dataDir);
    } catch (err) {
        throw new DatasetIOError(`Cannot list ${entriesDir}: ${describe(err)}`, { cause: err });
    }
    for (const { file, regular } of files) {
        if (!regular) {
            addAt(
                "file-path-mismatch",
                file,
                "",
                "Not a regular file (symlink or special file); entry files must be regular files.",
            );
            continue;
        }
        try {
            const bytes = new Uint8Array(await Bun.file(join(dataDir, file)).arrayBuffer());
            const checked = checkEntryFile(file, bytes, deps);
            findings.push(...checked.findings);
            if (checked.index !== null) index.push(checked.index);
        } catch (err) {
            throw new DatasetIOError(`Failed while processing ${file}: ${describe(err)}`, {
                cause: err,
            });
        }
    }

    findings.push(...checkDataset(index));
    return {
        findings: opts.strict ? applyStrict(findings) : findings,
        entryCount: index.length,
        strict: opts.strict,
    };
}

/**
 * Validates one entry file without filesystem access (media checks go through
 * `deps.mediaExists`): path shape, decoding, schema, per-entry rules and canonical format.
 * Returns its findings and, for a schema-valid entry, its index entry.
 *
 * A backend validates a submission the same way, then runs
 * `checkDataset([...existingIndex, submission.index])` with the submission last, so
 * cross-entry findings such as `duplicate-id` land on the submission. `file` is only a label;
 * pass `entryIdToPath(id)` to also get the path check.
 */
export function checkEntryFile(
    file: string,
    bytes: Uint8Array,
    deps: EntryFileDeps,
): { findings: Finding[]; index: IndexedEntry | null } {
    const findings: Finding[] = [];
    const add = (code: FindingCode, path: string, message: string, entryId?: string): void => {
        const finding: Finding = { code, severity: FINDING_SEVERITY[code], file, path, message };
        if (entryId !== undefined) finding.entry_id = entryId;
        findings.push(finding);
    };

    if (!file.endsWith(".json")) {
        add(
            "file-path-mismatch",
            "",
            "Stray file under entries/; only bn-<digits>.json entry files are allowed.",
        );
        return { findings, index: null };
    }
    const decoded = decodeEntry(bytes);
    if (!decoded.ok) {
        for (const issue of decoded.issues) add("json-parse", issue.path, issue.message);
        return { findings, index: null };
    }
    const issues = deps.validators.entry(decoded.value);
    if (issues.length > 0) {
        for (const issue of issues) add("schema", issue.path, issue.message);
        return { findings, index: null };
    }

    // Schema-valid, so the cast is safe.
    const entry = decoded.value as LexicalEntry;
    const expectedId = pathToEntryId(file);
    if (expectedId !== entry.id) {
        add(
            "file-path-mismatch",
            "/id",
            expectedId === null
                ? `File path is not a canonical entry path (entry ID is ${entry.id}).`
                : `File path implies ID ${expectedId}, but the entry's ID is ${entry.id}.`,
            entry.id,
        );
    }
    findings.push(
        ...checkEntry(entry, { file, sources: deps.sources, mediaExists: deps.mediaExists }),
    );
    if (decoded.hadBom || new TextDecoder("utf-8").decode(bytes) !== canonicalizeEntry(entry)) {
        add(
            "not-canonical-format",
            "",
            decoded.hadBom
                ? "File starts with a byte order mark and differs from canonical format."
                : "File differs from canonical format (run `shobdayon format`).",
            entry.id,
        );
    }
    return { findings, index: toIndexEntry(file, entry) };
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
