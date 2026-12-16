import { join } from "node:path";
import type { User } from "../../../src/auth/users";
import { mediaAccess } from "../../../src/media/access";
import { DATA_DIR, db } from "./db";

/** Where `/media/<kind>/…` files live, what they are, and the types served. */
const KINDS = {
    images: {
        kind: "image",
        types: {
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".png": "image/png",
            ".webp": "image/webp",
        },
    },
    audio: { kind: "audio", types: { ".opus": "audio/ogg", ".ogg": "audio/ogg" } },
} as const;

// Segments start with a letter or digit, so `..` and hidden files never match.
const SAFE_PATH = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/u;

/** Whether the middleware should hand this path to {@link serveMedia}. */
export function isMediaPath(pathname: string): boolean {
    return pathname.startsWith("/media/");
}

/**
 * Serves `/media/images/<file>` and `/media/audio/<file>`: a file a published word uses to anyone,
 * a pending upload to its uploader and reviewers, nothing else. It runs in the middleware because
 * the site's trailing-slash rule would not match a path ending in a file name.
 */
export async function serveMedia(
    pathname: string,
    request: Request,
    user: User | null,
): Promise<Response> {
    const [, , dir = "", ...rest] = pathname.split("/");
    const file = decode(rest.join("/"));
    const group = dir === "images" || dir === "audio" ? KINDS[dir] : null;
    const ext = /\.[a-z0-9]+$/u.exec(file)?.[0] ?? "";
    const type = group === null ? undefined : (group.types as Record<string, string>)[ext];
    if (group === null || type === undefined || !SAFE_PATH.test(file)) return notFound();

    const access = mediaAccess(db(), user, group.kind, file);
    if (access === null) return notFound();
    const bytes = Bun.file(join(DATA_DIR, dir, file));
    if (!(await bytes.exists())) return notFound();

    const headers = new Headers({
        "content-type": type,
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "accept-ranges": "bytes",
        // Names are hashes of the content, so a public file never changes.
        "cache-control":
            access === "public" ? "public, max-age=31536000, immutable" : "private, no-store",
    });
    const range = /^bytes=(\d*)-(\d*)$/u.exec(request.headers.get("range") ?? "");
    if (range === null) {
        headers.set("content-length", String(bytes.size));
        return new Response(bytes, { headers });
    }
    // Browsers need ranges to play and seek audio.
    const [, from = "", to = ""] = range;
    const start = from === "" ? Math.max(0, bytes.size - Number(to)) : Number(from);
    const end = from === "" || to === "" ? bytes.size - 1 : Math.min(Number(to), bytes.size - 1);
    if (start > end || start >= bytes.size) {
        headers.set("content-range", `bytes */${bytes.size}`);
        return new Response(null, { status: 416, headers });
    }
    headers.set("content-range", `bytes ${start}-${end}/${bytes.size}`);
    headers.set("content-length", String(end - start + 1));
    return new Response(bytes.slice(start, end + 1), { status: 206, headers });
}

function decode(path: string): string {
    try {
        return decodeURIComponent(path);
    } catch {
        return "";
    }
}

function notFound(): Response {
    return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
}
