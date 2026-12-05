import { readLines } from "./fetch";

/** Collapses whitespace (including newlines and tabs) to single spaces and trims; "" if empty. */
export function clean(s: unknown): string {
    return typeof s === "string" ? s.replace(/\s+/gu, " ").trim() : "";
}

/** `clean`, but null instead of "". */
export function cleanOrNull(s: unknown): string | null {
    const out = clean(s);
    return out === "" ? null : out;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function asArray(v: unknown): unknown[] {
    return Array.isArray(v) ? v : [];
}

/** Lines of a UTF-8 file, streamed. */
export function fileLines(path: string): AsyncGenerator<string> {
    return readLines(Bun.file(path).stream());
}

/** Keeps the first occurrence of each key. */
export function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
    const seen = new Set<string>();
    return items.filter((item) => {
        const k = key(item);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}
