import { existsSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { type JsonIssue, scanJson } from "./json-scan";

export type RawFile = { file: string; bytes: Uint8Array };

export type DecodeResult =
    | { ok: true; value: unknown; hadBom: boolean }
    | { ok: false; issues: JsonIssue[] };

/** A path under `<dataDir>/entries` (relative to dataDir); `regular` is false for symlinks etc. */
export type EntryFile = { file: string; regular: boolean };

/**
 * Everything under `<dataDir>/entries` except directories and regular `.gitkeep` files, sorted.
 * Uses lstat: symlinks (also broken ones or ones to directories), FIFOs, sockets and devices are
 * listed with `regular: false` so callers report them instead of skipping them silently.
 */
export async function listEntryFiles(dataDir: string): Promise<EntryFile[]> {
    const root = join(dataDir, "entries");
    const out: EntryFile[] = [];
    // Hand-rolled walk: recursive readdir follows symlinked directories.
    const walk = async (rel: string): Promise<void> => {
        for (const name of await readdir(join(root, rel))) {
            const path = rel === "" ? name : `${rel}/${name}`;
            const stats = await lstat(join(root, path));
            if (stats.isDirectory()) {
                await walk(path);
            } else if (!(stats.isFile() && name === ".gitkeep")) {
                out.push({ file: `entries/${path}`, regular: stats.isFile() });
            }
        }
    };
    try {
        await walk("");
    } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "ENOENT" && !existsSync(root)) {
            return [];
        }
        throw err;
    }
    return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** Streams the regular entry files one at a time, in {@link listEntryFiles} order. */
export async function* readEntryFiles(dataDir: string): AsyncGenerator<RawFile> {
    for (const { file, regular } of await listEntryFiles(dataDir)) {
        if (!regular) continue;
        yield { file, bytes: new Uint8Array(await Bun.file(join(dataDir, file)).arrayBuffer()) };
    }
}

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
