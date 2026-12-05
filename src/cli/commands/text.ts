import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyImport, exportTexts, type ImportPlan, LANGS, planImport } from "../../text/i18n";
import { openExisting } from "./db";

/**
 * Makes the database's interface text match `<dir>/bn.json` and `<dir>/en.json` (the files win).
 * Both files are checked before anything is written. Exit: 0 ok, 1 bad file, 2 IO.
 */
export function runTextImport(opts: { db: string; dir: string }): number {
    const files: { lang: (typeof LANGS)[number]; json: unknown }[] = [];
    for (const lang of LANGS) {
        const path = join(opts.dir, `${lang}.json`);
        try {
            files.push({ lang, json: JSON.parse(readFileSync(path, "utf8")) });
        } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            process.stderr.write(`${lang}.json: ${message}\n`);
            return e instanceof SyntaxError ? 1 : 2;
        }
    }
    const db = openExisting(opts.db);
    try {
        const plans: ImportPlan[] = [];
        let bad = false;
        for (const { lang, json } of files) {
            const planned = planImport(db, lang, json);
            if (planned.ok) plans.push(planned.plan);
            else {
                bad = true;
                for (const e of planned.errors) {
                    process.stderr.write(`${lang}.json ${e.path || "/"}: ${e.problem}\n`);
                }
            }
        }
        if (bad) return 1;
        const warnings = new Set<string>();
        db.transaction(() => {
            for (const plan of plans) {
                for (const key of applyImport(db, null, plan, null).placeholderWarnings) {
                    warnings.add(key);
                }
            }
        });
        for (const p of plans) {
            process.stdout.write(
                `${p.lang}: ${p.added.length} added, ${p.changed.length} changed, ${p.removed.length} removed\n`,
            );
        }
        for (const key of [...warnings].sort()) {
            process.stdout.write(`warning: ${key} has different {placeholders} in bn and en\n`);
        }
        process.stdout.write("Restart the website to show the new text.\n");
        return 0;
    } finally {
        db.$client.close();
    }
}

/** Writes `<dir>/bn.json` and `<dir>/en.json` from the database. Exit: 0 ok, 2 IO. */
export function runTextExport(opts: { db: string; dir: string }): number {
    const db = openExisting(opts.db);
    try {
        mkdirSync(opts.dir, { recursive: true });
        for (const lang of LANGS) {
            const path = join(opts.dir, `${lang}.json`);
            writeFileSync(`${path}.tmp`, exportTexts(db, lang));
            renameSync(`${path}.tmp`, path);
        }
        process.stdout.write(`Exported interface text to ${opts.dir}\n`);
        return 0;
    } finally {
        db.$client.close();
    }
}
