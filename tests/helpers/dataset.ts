import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { LexicalEntry } from "../../src/schema/entry";
import { canonicalizeEntry } from "../../src/store/canonical";
import { entryIdToPath } from "../../src/store/paths";
import { defaultSources } from "./factory";

/** Directories created by makeDataset; callers remove them with {@link cleanupDatasets}. */
const created: string[] = [];

/**
 * Writes `files` (paths relative to the data dir) into a fresh temp dir and returns it.
 * `sources/sources.json` (the shobdayon record) is written unless a key overrides it.
 */
export async function makeDataset(files: Record<string, string | Uint8Array>): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "shobdayon-"));
    created.push(dir);
    const all: Record<string, string | Uint8Array> = {
        "sources/sources.json": `${JSON.stringify([...defaultSources().values()], null, 2)}\n`,
        ...files,
    };
    for (const [rel, content] of Object.entries(all)) {
        const abs = join(dir, rel);
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, content);
    }
    return dir;
}

export async function cleanupDatasets(): Promise<void> {
    const { rm } = await import("node:fs/promises");
    await Promise.all(created.splice(0).map((d) => rm(d, { recursive: true, force: true })));
}

export function entryFile(entry: LexicalEntry): [string, string] {
    return [entryIdToPath(entry.id), canonicalizeEntry(entry)];
}
