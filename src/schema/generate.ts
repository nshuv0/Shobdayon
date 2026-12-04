import { fileURLToPath } from "node:url";
import { LexicalEntrySchema } from "./entry";
import { SourceRegistrySchema } from "./source";

const DRAFT = "https://json-schema.org/draft/2020-12/schema";

/** True when running as a compiled binary; module-relative paths then point nowhere real. */
export const IS_COMPILED_BINARY = isCompiledModuleUrl(import.meta.url);

/**
 * Absolute schema directory, resolved from this module so it works from any cwd. Only meaningful
 * in a source checkout: in a compiled binary it resolves to `/schema` (see IS_COMPILED_BINARY).
 */
export const SCHEMA_DIR_PATH = fileURLToPath(new URL("../../schema", import.meta.url));

/** The published JSON Schema files, generated from the TypeBox definitions. */
export function buildSchemaFiles(): {
    "lexical-entry.schema.json": string;
    "source.schema.json": string;
} {
    return {
        "lexical-entry.schema.json": render(
            LexicalEntrySchema,
            "Shobdayon lexical entry",
            "One Bengali lexical entry with its senses, forms, pronunciations, etymologies and provenance.",
        ),
        "source.schema.json": render(
            SourceRegistrySchema,
            "Shobdayon source registry",
            "Array of source records (data/sources/sources.json): licence and attribution facts for every cited source.",
        ),
    };
}

/**
 * True for a module URL inside a `bun build --compile` binary: Bun serves embedded modules
 * from a virtual root, `/$bunfs/` on POSIX and `~BUN` on Windows.
 */
export function isCompiledModuleUrl(url: string): boolean {
    return url.includes("/$bunfs/") || url.includes("/%24bunfs/") || url.includes("~BUN");
}

function render(schema: object, title: string, description: string): string {
    // JSON round trip strips TypeBox's non-enumerable "~kind" keys.
    const plain: Record<string, unknown> = JSON.parse(JSON.stringify(schema));
    return `${JSON.stringify({ $schema: DRAFT, title, description, ...plain }, null, 2)}\n`;
}
