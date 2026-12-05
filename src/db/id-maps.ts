import type { Database } from "bun:sqlite";
import type { IdMap } from "../import/id-map";
import type { SourceId } from "../import/types";

/** The import memory of one source (empty if it never ran). */
export function loadIdMap(db: Database, source: SourceId): IdMap {
    const map: IdMap = { source, records: {}, items: {} };
    const records = db.query<{ record_key: string; entry_id: string }, [string]>(
        "SELECT record_key, entry_id FROM import_records WHERE source = ?",
    );
    for (const r of records.all(source)) map.records[r.record_key] = r.entry_id;
    const items = db.query<{ item_key: string; item_id: string; hash: string }, [string]>(
        "SELECT item_key, item_id, hash FROM import_items WHERE source = ?",
    );
    for (const r of items.all(source)) map.items[r.item_key] = { id: r.item_id, hash: r.hash };
    return map;
}

/** Replaces the source's import memory. Call inside the import's transaction. */
export function saveIdMap(db: Database, map: IdMap): void {
    db.query("DELETE FROM import_records WHERE source = ?").run(map.source);
    db.query("DELETE FROM import_items WHERE source = ?").run(map.source);
    const record = db.query(
        "INSERT INTO import_records (source, record_key, entry_id) VALUES (?, ?, ?)",
    );
    for (const [key, entryId] of Object.entries(map.records)) record.run(map.source, key, entryId);
    const item = db.query(
        "INSERT INTO import_items (source, item_key, item_id, hash) VALUES (?, ?, ?, ?)",
    );
    for (const [key, v] of Object.entries(map.items)) item.run(map.source, key, v.id, v.hash);
}
