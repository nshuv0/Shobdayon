import { hasErrors, renderJson, renderText } from "../../validation/report";
import { DatasetIOError, validateDatabase } from "../../validation/validate";
import { openExisting } from "./db";

export async function runValidate(opts: {
    strict: boolean;
    format: "text" | "json";
    data: string;
    db: string;
}): Promise<number> {
    try {
        const db = openExisting(opts.db);
        try {
            const report = validateDatabase(db, { strict: opts.strict, dataDir: opts.data });
            process.stdout.write(opts.format === "json" ? renderJson(report) : renderText(report));
            return hasErrors(report) ? 1 : 0;
        } finally {
            db.$client.close();
        }
    } catch (e) {
        if (e instanceof DatasetIOError) {
            process.stderr.write(`${e.message}\n`);
            return 2;
        }
        throw e;
    }
}
