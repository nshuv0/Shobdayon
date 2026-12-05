import type { Database } from "bun:sqlite";
import type { Source } from "../schema/source";

type SourceRow = {
    id: string;
    name: string;
    url: string | null;
    publisher: string | null;
    license_name: string;
    license_spdx: string | null;
    license_url: string | null;
    attribution_required: number;
    attribution_text: string | null;
    share_alike: number;
    commercial_use: string;
    redistribution: string;
    category: string;
    accessed_at: string | null;
    importer_name: string | null;
    importer_version: string | null;
    notes: string | null;
};

/**
 * Copies the registry (`data/sources/sources.json`, the reviewed master) into the database.
 * Upsert only: a source that citations may still point to is never deleted here.
 */
export function syncSources(db: Database, sources: readonly Source[]): void {
    const upsert = db.query(
        `INSERT INTO sources (id, name, url, publisher, license_name, license_spdx, license_url,
            attribution_required, attribution_text, share_alike, commercial_use, redistribution,
            category, accessed_at, importer_name, importer_version, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
            name = excluded.name, url = excluded.url, publisher = excluded.publisher,
            license_name = excluded.license_name, license_spdx = excluded.license_spdx,
            license_url = excluded.license_url,
            attribution_required = excluded.attribution_required,
            attribution_text = excluded.attribution_text, share_alike = excluded.share_alike,
            commercial_use = excluded.commercial_use, redistribution = excluded.redistribution,
            category = excluded.category, accessed_at = excluded.accessed_at,
            importer_name = excluded.importer_name, importer_version = excluded.importer_version,
            notes = excluded.notes`,
    );
    db.transaction(() => {
        for (const s of sources) {
            upsert.run(
                s.id,
                s.name,
                s.url,
                s.publisher,
                s.license.name,
                s.license.spdx,
                s.license.url,
                s.attribution_required ? 1 : 0,
                s.attribution_text,
                s.share_alike ? 1 : 0,
                s.commercial_use,
                s.redistribution,
                s.category,
                s.accessed_at,
                s.importer?.name ?? null,
                s.importer?.version ?? null,
                s.notes,
            );
        }
    })();
}

/** Every source, sorted by ID. */
export function readSources(db: Database): Source[] {
    return db
        .query<SourceRow, []>("SELECT * FROM sources ORDER BY id")
        .all()
        .map((r) => ({
            id: r.id,
            name: r.name,
            url: r.url,
            publisher: r.publisher,
            license: { name: r.license_name, spdx: r.license_spdx, url: r.license_url },
            attribution_required: r.attribution_required === 1,
            attribution_text: r.attribution_text,
            share_alike: r.share_alike === 1,
            commercial_use: r.commercial_use as Source["commercial_use"],
            redistribution: r.redistribution as Source["redistribution"],
            category: r.category as Source["category"],
            accessed_at: r.accessed_at,
            importer:
                r.importer_name === null || r.importer_version === null
                    ? null
                    : { name: r.importer_name, version: r.importer_version },
            notes: r.notes,
        }));
}
