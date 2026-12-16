import { pruneMedia } from "../../media/prune";
import { DatasetIOError } from "../../validation/validate";
import { openExisting } from "./db";

/**
 * Deletes old uploaded files that nothing uses (see `pruneMedia`); `--dry-run` only lists them.
 * Exit: 0 ok, 2 IO.
 */
export function runMediaPrune(opts: {
    db: string;
    data: string;
    days: number;
    dryRun: boolean;
}): number {
    try {
        const db = openExisting(opts.db);
        try {
            const { removed } = pruneMedia(db, opts.data, new Date(), opts.days, opts.dryRun);
            for (const r of removed) process.stdout.write(`${r.kind}: ${r.file}\n`);
            const verb = opts.dryRun ? "Would remove" : "Removed";
            process.stdout.write(`${verb} ${removed.length} unused upload(s).\n`);
            return 0;
        } finally {
            db.$client.close();
        }
    } catch (e) {
        if (e instanceof DatasetIOError || (e instanceof Error && "code" in e)) {
            process.stderr.write(`${e.message}\n`);
            return 2;
        }
        throw e;
    }
}
