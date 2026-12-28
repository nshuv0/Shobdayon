import { asc, eq, gt, sql } from "drizzle-orm";
import { deletions, latinKeys, normalizedForm } from "../search/rules";
import type { Db } from "./open";
import { entries, forms, search_index_version, search_keys } from "./schema";

// Increment for changes to generated keys. Rebuild once on deployment, not on each lookup.
const VERSION = 2;

/** Derived only from public headwords. Cascading deletes remove replaced keys. */
export function lookupKeys(entry_id: string, key: string): (typeof search_keys.$inferInsert)[] {
    const rows: (typeof search_keys.$inferInsert)[] = deletions(key).map((k) => ({
        entry_id,
        kind: "deletion",
        key: k,
    }));
    for (const [i, k] of latinKeys(key).entries()) {
        rows.push({ entry_id, kind: i === 0 ? "latin" : "alias", key: k });
    }
    return rows;
}

/** A failed or unfinished rebuild must never serve obsolete candidates. */
export function indexReady(db: Db): boolean {
    return (
        db
            .select()
            .from(search_index_version)
            .where(eq(search_index_version.version, VERSION))
            .get() !== undefined
    );
}

/** Rebuild an older index atomically, using bounded batches even on large imports. */
export function ensureSearchIndex(db: Db): void {
    if (indexReady(db)) return;
    db.transaction(
        (tx) => {
            // Another process may have finished while we were waiting for the write lock.
            if (indexReady(tx)) return;
            tx.delete(search_keys).run();
            const insert = tx
                .insert(search_keys)
                .values({
                    entry_id: sql.placeholder("id"),
                    kind: sql.placeholder("kind"),
                    key: sql.placeholder("key"),
                })
                .prepare();
            let last = "";
            for (;;) {
                const batch = tx
                    .select({ id: entries.id, key: entries.search_key })
                    .from(entries)
                    .where(gt(entries.id, last))
                    .orderBy(asc(entries.id))
                    .limit(1000)
                    .all();
                if (!batch.length) break;
                for (const { id, key } of batch) {
                    for (const row of lookupKeys(id, key))
                        insert.run({ id, kind: row.kind, key: row.key });
                    last = id;
                }
            }
            last = "";
            for (;;) {
                const batch = tx
                    .select({ id: forms.id, text: forms.text, normalized: forms.normalized })
                    .from(forms)
                    .where(gt(forms.id, last))
                    .orderBy(asc(forms.id))
                    .limit(1000)
                    .all();
                if (!batch.length) break;
                for (const f of batch) {
                    const normalized = normalizedForm(f.text);
                    if (normalized !== f.normalized)
                        tx.update(forms).set({ normalized }).where(eq(forms.id, f.id)).run();
                    last = f.id;
                }
            }
            tx.delete(search_index_version).run();
            tx.insert(search_index_version).values({ version: VERSION }).run();
        },
        { behavior: "immediate" },
    );
}
