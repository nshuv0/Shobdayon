import { and, count, eq } from "drizzle-orm";
import { can, type Role } from "../auth/permissions";
import type { Db } from "../db/open";
import { images, media_files, pronunciations } from "../db/schema";
import type { MediaKind } from "./store";

/**
 * Who may fetch a file: `"public"` when a published word uses it, `"private"` when it is not
 * published but this person uploaded it or reviews changes (so reviewers can see pending files),
 * otherwise null. Files nobody uploaded and no word uses are not served.
 */
export function mediaAccess(
    db: Db,
    user: { id: number; role: Role } | null,
    kind: MediaKind,
    file: string,
): "public" | "private" | null {
    if (isPublished(db, kind, file)) return "public";
    if (user === null) return null;
    const uploads = db
        .select({ user_id: media_files.user_id })
        .from(media_files)
        .where(and(eq(media_files.kind, kind), eq(media_files.file, file)))
        .all();
    if (uploads.length === 0) return null;
    if (uploads.some((u) => u.user_id === user.id) || can(user.role, "changes.review")) {
        return "private";
    }
    return null;
}

function isPublished(db: Db, kind: MediaKind, file: string): boolean {
    const [table, column] =
        kind === "image" ? [images, images.file] : [pronunciations, pronunciations.audio_file];
    return (db.select({ n: count() }).from(table).where(eq(column, file)).get()?.n ?? 0) > 0;
}
