import { type JsonIssue, scanJson } from "./json-scan";

export type DecodeResult =
    | { ok: true; value: unknown; hadBom: boolean }
    | { ok: false; issues: JsonIssue[] };

/**
 * Decodes strict UTF-8 (optional BOM) and parses JSON. Fails on anything parsing would lose
 * silently (duplicate keys, inexact numbers; see {@link scanJson}), so `format` never drops data.
 */
export function decodeEntry(bytes: Uint8Array): DecodeResult {
    let text: string;
    try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
        return { ok: false, issues: [{ path: "", message: "File is not valid UTF-8" }] };
    }
    const hadBom = text.startsWith("\uFEFF");
    if (hadBom) {
        text = text.slice(1);
    }
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch (err) {
        return {
            ok: false,
            issues: [{ path: "", message: err instanceof Error ? err.message : "Invalid JSON" }],
        };
    }
    const issues = scanJson(text);
    return issues.length > 0 ? { ok: false, issues } : { ok: true, value, hadBom };
}
