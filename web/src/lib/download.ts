import { join } from "node:path";
import { creditsCurrent, EXPORT_ENTRIES } from "../../../src/store/exports";
import { db, EXPORTS_DIR } from "./db";

/** The page and file endpoint must agree when an export is missing or outdated. */
export async function exportAvailable(name: string): Promise<boolean> {
    return (
        (await Bun.file(join(EXPORTS_DIR, name)).exists()) &&
        (name !== EXPORT_ENTRIES || creditsCurrent(db(), EXPORTS_DIR))
    );
}

/** Streams a file written by `shobdayon export`, or a 404 if it has not been exported yet. */
export async function exportedFile(name: string, type: string): Promise<Response> {
    const file = Bun.file(join(EXPORTS_DIR, name));
    if (!(await exportAvailable(name))) {
        return new Response("Not available yet: run `shobdayon export` on the server.\n", {
            status: 404,
            headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        });
    }
    return new Response(file.stream(), {
        headers: {
            "content-type": type,
            "cache-control": "no-store",
            "content-length": String(file.size),
            "content-disposition": `attachment; filename="${name}"`,
        },
    });
}
