import type { LexicalEntry } from "../schema/entry";
import { escapePointerSegment } from "../text/json-pointer";

export type TextField = { path: string; value: string; multiline: boolean };

const MULTILINE_KEYS = new Set(["editorial_note", "note"]);

/**
 * Yields every string value of an entry with its JSON pointer. Skips `/$schema`
 * and everything under `/extensions` (original source text).
 */
export function* walkTextFields(entry: LexicalEntry): Generator<TextField> {
    for (const [k, v] of Object.entries(entry)) {
        if (k === "$schema" || k === "extensions") continue;
        yield* walk(v, `/${escapePointerSegment(k)}`, k);
    }
}

function* walk(value: unknown, path: string, key: string): Generator<TextField> {
    if (typeof value === "string") {
        yield { path, value, multiline: MULTILINE_KEYS.has(key) };
    } else if (Array.isArray(value)) {
        for (const [i, item] of value.entries()) {
            yield* walk(item, `${path}/${i}`, key);
        }
    } else if (typeof value === "object" && value !== null) {
        for (const [k, v] of Object.entries(value)) {
            yield* walk(v, `${path}/${escapePointerSegment(k)}`, k);
        }
    }
}
