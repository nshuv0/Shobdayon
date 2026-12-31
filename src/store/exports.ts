import { readFileSync } from "node:fs";
import { join } from "node:path";
import { creditRevision } from "../auth/credits";
import type { Db } from "../db/open";

/** File names of the public download written by `shobdayon export` (also served by the site). */
export const EXPORT_ENTRIES = "shobdayon-entries.jsonl";
export const EXPORT_SOURCES = "sources.json";

export const EXPORT_REVISION = ".credit-revision";

/** Exports from before the first account redaction have no revision file. */
export function creditsCurrent(db: Db, dir: string): boolean {
    const revision = creditRevision(db);
    try {
        return readFileSync(join(dir, EXPORT_REVISION), "utf8") === revision;
    } catch (error) {
        return (
            revision === "0" && error instanceof Error && "code" in error && error.code === "ENOENT"
        );
    }
}
