import { createBackup } from "../../backup/backup";
import { isFile } from "../../store/fs";
import { DatasetIOError } from "../../validation/validate";

/** Backs up the database and uploads into `out` (see `createBackup`). Exit: 0 ok, 2 IO. */
export async function runBackup(opts: { db: string; data: string; out: string }): Promise<number> {
    try {
        // Not `openExisting`: that would migrate the database before it is copied.
        if (!isFile(opts.db)) throw new DatasetIOError(`Database not found: ${opts.db}`);
        const made = await createBackup({ ...opts, now: new Date() });
        process.stdout.write(
            `Backed up to ${made.file} (${(made.bytes / 1e6).toFixed(1)} MB), ` +
                `${made.uploads} new upload(s), removed ${made.removed.length} old backup(s).\n`,
        );
        return 0;
    } catch (e) {
        if (e instanceof Error) {
            process.stderr.write(`Backup failed: ${e.message}\n`);
            return 2;
        }
        throw e;
    }
}
