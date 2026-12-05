import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { writeEntry } from "../../src/db/entries";
import { openDatabase } from "../../src/db/open";
import { syncSources } from "../../src/db/sources";
import type { LexicalEntry } from "../../src/schema/entry";
import type { Source } from "../../src/schema/source";
import { defaultSources } from "./factory";

/** Directories created by makeDataset; callers remove them with {@link cleanupDatasets}. */
const created: string[] = [];

/**
 * A fresh temp data dir: `files` (paths relative to it), the registry (the shobdayon record plus
 * `sources`, unless `files` overrides `sources/sources.json`) and `shobdayon.db` holding
 * `entries`. The database always gets the default and extra sources, so citations resolve.
 */
export async function makeDataset(
    files: Record<string, string | Uint8Array> = {},
    entries: readonly LexicalEntry[] = [],
    sources: readonly Source[] = [],
): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "shobdayon-"));
    created.push(dir);
    const registry = [...defaultSources().values(), ...sources];
    const all: Record<string, string | Uint8Array> = {
        "sources/sources.json": `${JSON.stringify(registry, null, 2)}\n`,
        ...files,
    };
    for (const [rel, content] of Object.entries(all)) {
        const abs = join(dir, rel);
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, content);
    }
    const db = openDatabase(dbPath(dir));
    syncSources(db, registry);
    db.transaction(() => {
        for (const e of entries) writeEntry(db, e);
    });
    db.$client.close();
    return dir;
}

/** The database of a {@link makeDataset} dir. */
export function dbPath(dir: string): string {
    return join(dir, "shobdayon.db");
}

export async function cleanupDatasets(): Promise<void> {
    const { rm } = await import("node:fs/promises");
    await Promise.all(created.splice(0).map((d) => rm(d, { recursive: true, force: true })));
}
