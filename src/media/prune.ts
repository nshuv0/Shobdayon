import { rmSync } from "node:fs";
import { join } from "node:path";
import { and, eq, lt, sql } from "drizzle-orm";
import type { Db } from "../db/open";
import { entry_versions, images, media_files, pronunciations, proposals } from "../db/schema";
import type { MediaKind } from "./store";

/** An upload nothing uses any more. */
export type Pruned = { kind: MediaKind; file: string };

const DIRS: Readonly<Record<MediaKind, string>> = { image: "images", audio: "audio" };
const DAY = 24 * 60 * 60 * 1000;

/**
 * Deletes uploaded files older than `days` days that no word, saved version or proposal names,
 * and their ledger rows. A dry run only reports. Files that are not in the ledger (imported or
 * placed by hand) are never touched.
 */
export function pruneMedia(
    db: Db,
    dataDir: string,
    now: Date,
    days: number,
    dryRun: boolean,
): { removed: Pruned[] } {
    const cutoff = new Date(now.getTime() - days * DAY).toISOString();
    const candidates = db
        .select({ kind: media_files.kind, file: media_files.file })
        .from(media_files)
        .where(lt(media_files.created_at, cutoff))
        .groupBy(media_files.kind, media_files.file)
        .all()
        // A file uploaded again recently is still wanted.
        .filter((c) => !uploadedSince(db, c.kind, c.file, cutoff));

    const removed: Pruned[] = [];
    for (const c of candidates) {
        const kind: MediaKind = c.kind === "audio" ? "audio" : "image";
        if (inUse(db, kind, c.file)) continue;
        removed.push({ kind, file: c.file });
        if (dryRun) continue;
        rmSync(join(dataDir, DIRS[kind], c.file), { force: true });
        db.delete(media_files)
            .where(and(eq(media_files.kind, kind), eq(media_files.file, c.file)))
            .run();
    }
    return { removed };
}

function uploadedSince(db: Db, kind: string, file: string, cutoff: string): boolean {
    return db
        .select({ at: media_files.created_at })
        .from(media_files)
        .where(and(eq(media_files.kind, kind), eq(media_files.file, file)))
        .all()
        .some((r) => r.at >= cutoff);
}

/** Named by a live word, any saved version, or a proposal in any state (they are the record). */
function inUse(db: Db, kind: MediaKind, file: string): boolean {
    const [table, column] =
        kind === "image" ? [images, images.file] : [pronunciations, pronunciations.audio_file];
    if (db.select({ f: column }).from(table).where(eq(column, file)).limit(1).get() !== undefined) {
        return true;
    }
    const mentions = (json: typeof entry_versions.json | typeof proposals.json) =>
        sql`instr(${json}, ${file}) > 0`;
    return (
        db
            .select({ id: entry_versions.entry_id })
            .from(entry_versions)
            .where(mentions(entry_versions.json))
            .limit(1)
            .get() !== undefined ||
        db
            .select({ id: proposals.id })
            .from(proposals)
            .where(mentions(proposals.json))
            .limit(1)
            .get() !== undefined
    );
}
