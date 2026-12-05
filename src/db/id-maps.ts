import { eq } from "drizzle-orm";
import type { IdMap } from "../import/id-map";
import type { SourceId } from "../import/types";
import type { Db } from "./open";
import { import_items, import_records } from "./schema";

// SQLite allows 32766 values per statement; rows are written in chunks well under that.
const CHUNK = 5000;

/** The import memory of one source (empty if it never ran). */
export function loadIdMap(db: Db, source: SourceId): IdMap {
    const map: IdMap = { source, records: {}, items: {} };
    const records = db
        .select({ key: import_records.record_key, entry: import_records.entry_id })
        .from(import_records)
        .where(eq(import_records.source, source))
        .all();
    for (const r of records) map.records[r.key] = r.entry;
    const items = db
        .select({ key: import_items.item_key, id: import_items.item_id, hash: import_items.hash })
        .from(import_items)
        .where(eq(import_items.source, source))
        .all();
    for (const r of items) map.items[r.key] = { id: r.id, hash: r.hash };
    return map;
}

/** Replaces the source's import memory. Call inside the import's transaction. */
export function saveIdMap(db: Db, map: IdMap): void {
    db.delete(import_records).where(eq(import_records.source, map.source)).run();
    db.delete(import_items).where(eq(import_items.source, map.source)).run();
    const records = Object.entries(map.records).map(([record_key, entry_id]) => ({
        source: map.source,
        record_key,
        entry_id,
    }));
    for (let i = 0; i < records.length; i += CHUNK) {
        db.insert(import_records)
            .values(records.slice(i, i + CHUNK))
            .run();
    }
    const items = Object.entries(map.items).map(([item_key, v]) => ({
        source: map.source,
        item_key,
        item_id: v.id,
        hash: v.hash,
    }));
    for (let i = 0; i < items.length; i += CHUNK) {
        db.insert(import_items)
            .values(items.slice(i, i + CHUNK))
            .run();
    }
}
