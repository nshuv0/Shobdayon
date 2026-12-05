import { asc, sql } from "drizzle-orm";
import type { Source } from "../schema/source";
import type { Db } from "./open";
import { sources } from "./schema";

/**
 * Copies the registry (`data/sources/sources.json`, the reviewed master) into the database.
 * Upsert only: a source that citations may still point to is never deleted here.
 */
export function syncSources(db: Db, list: readonly Source[]): void {
    if (list.length === 0) return;
    const rows = list.map((s): typeof sources.$inferInsert => ({
        id: s.id,
        name: s.name,
        url: s.url,
        publisher: s.publisher,
        license_name: s.license.name,
        license_spdx: s.license.spdx,
        license_url: s.license.url,
        attribution_required: s.attribution_required ? 1 : 0,
        attribution_text: s.attribution_text,
        share_alike: s.share_alike ? 1 : 0,
        commercial_use: String(s.commercial_use),
        redistribution: String(s.redistribution),
        category: String(s.category),
        accessed_at: s.accessed_at,
        importer_name: s.importer?.name ?? null,
        importer_version: s.importer?.version ?? null,
        notes: s.notes,
    }));
    db.insert(sources)
        .values(rows)
        .onConflictDoUpdate({
            target: sources.id,
            set: {
                name: sql`excluded.name`,
                url: sql`excluded.url`,
                publisher: sql`excluded.publisher`,
                license_name: sql`excluded.license_name`,
                license_spdx: sql`excluded.license_spdx`,
                license_url: sql`excluded.license_url`,
                attribution_required: sql`excluded.attribution_required`,
                attribution_text: sql`excluded.attribution_text`,
                share_alike: sql`excluded.share_alike`,
                commercial_use: sql`excluded.commercial_use`,
                redistribution: sql`excluded.redistribution`,
                category: sql`excluded.category`,
                accessed_at: sql`excluded.accessed_at`,
                importer_name: sql`excluded.importer_name`,
                importer_version: sql`excluded.importer_version`,
                notes: sql`excluded.notes`,
            },
        })
        .run();
}

/** Every source, sorted by ID. */
export function readSources(db: Db): Source[] {
    return db
        .select()
        .from(sources)
        .orderBy(asc(sources.id))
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
