import type { SourceId } from "./types";

/**
 * Per-source memory of what an import created, so re-runs reuse IDs and can tell whether a
 * human changed an item since. Stored in the database (`src/db/id-maps.ts`).
 */
export type IdMap = {
    source: SourceId;
    /** Source record key → entry ID. */
    records: Record<string, string>;
    /** `<record key>|<item key>` → the item's ID and the hash of the item as last written. */
    items: Record<string, { id: string; hash: string }>;
};

export function emptyIdMap(source: SourceId): IdMap {
    return { source, records: {}, items: {} };
}
