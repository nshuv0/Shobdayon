import { type LexicalEntry, LexicalEntrySchema } from "../schema/entry";

type JsonSchemaNode = {
    properties?: Record<string, JsonSchemaNode>;
    items?: JsonSchemaNode;
    anyOf?: JsonSchemaNode[];
    additionalProperties?: unknown;
};

/** Canonical serialisation: schema key order, NFC (outside extensions), 2-space indent, LF, trailing newline. */
export function canonicalizeEntry(entry: LexicalEntry): string {
    // `extensions` values are preserved as JSON values (parse/stringify round-trip), not raw bytes.
    const out = walk(LexicalEntrySchema as unknown as JsonSchemaNode, entry);
    return `${JSON.stringify(out, null, 2)}\n`;
}

function walk(schema: JsonSchemaNode | undefined, value: unknown): unknown {
    if (typeof value === "string") {
        return value.normalize("NFC");
    }
    if (schema === undefined || value === null || typeof value !== "object") {
        return value;
    }
    if (schema.anyOf !== undefined) {
        return walk(pickBranch(schema.anyOf, value), value);
    }
    if (Array.isArray(value)) {
        return value.map((v) => walk(schema.items, v));
    }
    // Free-form objects (`extensions`) are original source text: emit untouched.
    if (schema.additionalProperties === true || schema.properties === undefined) {
        return value;
    }
    const out: Record<string, unknown> = {};
    for (const [key, sub] of Object.entries(schema.properties)) {
        if (key in value) {
            out[key] = walk(sub, (value as Record<string, unknown>)[key]);
        }
    }
    return out;
}

function pickBranch(branches: JsonSchemaNode[], value: unknown): JsonSchemaNode | undefined {
    if (isRecord(value)) {
        const keys = Object.keys(value);
        return branches.find((b) => {
            const props = b.properties;
            return props !== undefined && keys.every((k) => k in props);
        });
    }
    if (Array.isArray(value)) {
        return branches.find((b) => b.items !== undefined);
    }
    return undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
