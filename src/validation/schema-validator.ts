import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { buildSchemaFiles, IS_COMPILED_BINARY, SCHEMA_DIR_PATH } from "../schema/generate";

export type SchemaIssue = { path: string; message: string };

export type SchemaFiles = {
    "lexical-entry.schema.json": string;
    "source.schema.json": string;
};

export type SchemaValidators = {
    entry: (data: unknown) => SchemaIssue[];
    registry: (data: unknown) => SchemaIssue[];
};

/**
 * Where the validator loads its schemas from. A compiled binary always uses the schemas
 * generated in memory (its `SCHEMA_DIR_PATH` may point at an unrelated `/schema`). From
 * source: the repo `schema/` directory, falling back to the in-memory schemas.
 */
export function defaultSchemaSource(compiled: boolean = IS_COMPILED_BINARY): string | SchemaFiles {
    if (compiled) return buildSchemaFiles();
    return existsSync(SCHEMA_DIR_PATH) ? SCHEMA_DIR_PATH : buildSchemaFiles();
}

/** `source` is a schema directory, or the schema file contents themselves. */
export function createSchemaValidators(
    source: string | SchemaFiles = SCHEMA_DIR_PATH,
): SchemaValidators {
    const ajv = new Ajv2020({ strict: true, allErrors: true });
    addFormats(ajv);
    const load = (name: keyof SchemaFiles): object =>
        JSON.parse(
            typeof source === "string" ? readFileSync(join(source, name), "utf8") : source[name],
        );
    const compile = (name: keyof SchemaFiles) => {
        const validate = ajv.compile(load(name));
        return (data: unknown): SchemaIssue[] => {
            if (validate(data)) return [];
            return (validate.errors ?? []).map((e) => {
                const prop = Reflect.get(
                    e.params,
                    e.keyword === "required" ? "missingProperty" : "additionalProperty",
                );
                const base = e.message ?? "invalid";
                const withProp = e.keyword === "required" || e.keyword === "additionalProperties";
                return {
                    path: e.instancePath,
                    message: withProp ? `${base}: ${String(prop)}` : base,
                };
            });
        };
    };
    return { entry: compile("lexical-entry.schema.json"), registry: compile("source.schema.json") };
}
