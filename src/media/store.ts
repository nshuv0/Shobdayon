import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { and, count, eq, gte } from "drizzle-orm";
import type { Db } from "../db/open";
import { media_files } from "../db/schema";
import { inspectAudio } from "./audio";
import { inspectImage } from "./image";
import { type MediaProblem, UPLOADS_PER_DAY } from "./limits";

export type MediaKind = "image" | "audio";

/** Where each kind lives under the data directory. */
const DIRS: Readonly<Record<MediaKind, string>> = { image: "images", audio: "audio" };

/**
 * Checks an upload by its content, strips its metadata and stores it as
 * `<ab>/<32 hex of its SHA-256><ext>` under `data/images/` or `data/audio/`, noting it for the
 * uploader. Returns the name entries use (relative to that directory). The same bytes always get
 * the same name, so a repeat upload adds only a ledger row.
 */
export function storeUpload(
    db: Db,
    dataDir: string,
    userId: number,
    kind: MediaKind,
    bytes: Uint8Array,
    now = new Date(),
): { ok: true; file: string } | { ok: false; problem: MediaProblem } {
    const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const recent =
        db
            .select({ n: count() })
            .from(media_files)
            .where(and(eq(media_files.user_id, userId), gte(media_files.created_at, since)))
            .get()?.n ?? 0;
    if (recent >= UPLOADS_PER_DAY) return { ok: false, problem: "daily-limit" };

    const checked = kind === "image" ? inspectImage(bytes) : inspectAudio(bytes);
    if (!checked.ok) return checked;

    const hash = new Bun.CryptoHasher("sha256").update(checked.bytes).digest("hex");
    const file = `${hash.slice(0, 2)}/${hash.slice(0, 32)}${checked.ext}`;
    const path = join(dataDir, DIRS[kind], file);
    if (!existsSync(path)) {
        mkdirSync(dirname(path), { recursive: true });
        const temp = `${path}.${process.pid}.tmp`;
        writeFileSync(temp, checked.bytes);
        renameSync(temp, path);
    }
    db.insert(media_files)
        .values({
            kind,
            file,
            user_id: userId,
            size: checked.bytes.length,
            created_at: now.toISOString(),
        })
        .onConflictDoNothing()
        .run();
    return { ok: true, file };
}

/** Whether `userId` uploaded this file (so a saved word may use it). */
export function isUploadedBy(db: Db, userId: number, kind: MediaKind, file: string): boolean {
    return (
        db
            .select({ n: count() })
            .from(media_files)
            .where(
                and(
                    eq(media_files.kind, kind),
                    eq(media_files.file, file),
                    eq(media_files.user_id, userId),
                ),
            )
            .get()?.n === 1
    );
}
