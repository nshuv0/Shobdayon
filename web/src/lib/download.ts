import { join } from "node:path";
import { EXPORTS_DIR } from "./db";

/** Streams a file written by `shobdayon export`, or a 404 if it has not been exported yet. */
export async function exportedFile(name: string, type: string): Promise<Response> {
    const file = Bun.file(join(EXPORTS_DIR, name));
    if (!(await file.exists())) {
        return new Response("Not available yet: run `shobdayon export` on the server.\n", {
            status: 404,
            headers: { "content-type": "text/plain; charset=utf-8" },
        });
    }
    return new Response(file.stream(), {
        headers: {
            "content-type": type,
            "content-length": String(file.size),
            "content-disposition": `attachment; filename="${name}"`,
        },
    });
}
