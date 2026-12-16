import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { logAudit } from "../auth/audit";
import { can } from "../auth/permissions";
import type { User } from "../auth/users";
import type { Db } from "../db/open";
import { citations, entry_versions, proposals, sources } from "../db/schema";
import { readSources, syncSources } from "../db/sources";
import { SOURCE_ID_PATTERN } from "../schema/entry";
import type { Source } from "../schema/source";
import type { SchemaValidators } from "../validation/schema-validator";

export type LicenceChoice = keyof typeof LICENCES;

/** What the admin form asks about a source. */
export type SourceInput = {
    id: string;
    name: string;
    publisher: string;
    url: string;
    licence: string;
    notes: string;
};

export type SourceProblem =
    | "forbidden"
    | "id"
    | "name"
    | "url"
    | "licence"
    | "taken"
    | "repository"
    | "unknown"
    | "in-use";

/** The licences a source added in the portal may have. Unknown means all rights reserved. */
export const LICENCES = {
    reserved: {
        license: { name: "All rights reserved", spdx: null, url: null },
        attribution_required: true,
        share_alike: false,
        commercial_use: "prohibited",
        redistribution: "prohibited",
    },
    "public-domain": {
        license: { name: "Public domain", spdx: null, url: null },
        attribution_required: false,
        share_alike: false,
        commercial_use: "allowed",
        redistribution: "allowed",
    },
    cc0: {
        license: {
            name: "CC0 1.0 Universal",
            spdx: "CC0-1.0",
            url: "https://creativecommons.org/publicdomain/zero/1.0/",
        },
        attribution_required: false,
        share_alike: false,
        commercial_use: "allowed",
        redistribution: "allowed",
    },
    "cc-by": {
        license: {
            name: "Creative Commons Attribution 4.0 International",
            spdx: "CC-BY-4.0",
            url: "https://creativecommons.org/licenses/by/4.0/",
        },
        attribution_required: true,
        share_alike: false,
        commercial_use: "allowed",
        redistribution: "allowed",
    },
    "cc-by-sa": {
        license: {
            name: "Creative Commons Attribution-ShareAlike 4.0 International",
            spdx: "CC-BY-SA-4.0",
            url: "https://creativecommons.org/licenses/by-sa/4.0/",
        },
        attribution_required: true,
        share_alike: true,
        commercial_use: "allowed",
        redistribution: "allowed",
    },
} as const;

const ID = new RegExp(SOURCE_ID_PATTERN, "u");

/**
 * The IDs listed in `<dataDir>/sources/sources.json`. Those sources are the repository's and
 * cannot be changed in the portal.
 */
export function repositoryIds(dataDir: string): Set<string> {
    const list: unknown = JSON.parse(
        readFileSync(join(dataDir, "sources", "sources.json"), "utf8"),
    );
    return new Set(
        Array.isArray(list)
            ? list.flatMap((s) => (typeof s?.id === "string" ? [s.id as string] : []))
            : [],
    );
}

/** Adds (`create`) or changes a source that is not one of the repository's. */
export function saveSource(
    db: Db,
    user: User,
    input: SourceInput,
    opts: {
        create: boolean;
        repository: ReadonlySet<string>;
        validators: Pick<SchemaValidators, "registry">;
    },
    now = new Date(),
): SourceProblem | null {
    if (!can(user.role, "sources.manage")) return "forbidden";
    const id = input.id.trim();
    if (!ID.test(id)) return "id";
    if (opts.repository.has(id)) return opts.create ? "taken" : "repository";
    const exists = readSources(db).some((s) => s.id === id);
    if (opts.create && exists) return "taken";
    if (!opts.create && !exists) return "unknown";
    const name = input.name.normalize("NFC").trim();
    if (name === "") return "name";
    const url = input.url.trim();
    if (url !== "" && !/^https?:\/\/\S+$/iu.test(url)) return "url";
    const licence = licenceChoice(input.licence);
    if (licence === null) return "licence";

    const publisher = input.publisher.normalize("NFC").trim() || null;
    const terms = LICENCES[licence];
    const source: Source = {
        id,
        name,
        url: url || null,
        publisher,
        ...terms,
        license: { ...terms.license },
        attribution_text: terms.attribution_required
            ? [name, publisher].filter(Boolean).join(", ")
            : null,
        category: "external",
        accessed_at: null,
        importer: null,
        notes: input.notes.normalize("NFC").trim() || null,
    };
    // Whatever the checks above miss (a malformed address, say) the schema catches.
    if (opts.validators.registry([source]).length > 0) return "url";
    db.transaction(() => {
        syncSources(db, [source]);
        logAudit(
            db,
            {
                action: opts.create ? "source.add" : "source.change",
                actorId: user.id,
                details: { id, name, licence },
            },
            now,
        );
    });
    return null;
}

/** Removes a portal source that nothing cites (words, saved versions or proposals). */
export function deleteSource(
    db: Db,
    user: User,
    id: string,
    repository: ReadonlySet<string>,
    now = new Date(),
): SourceProblem | null {
    if (!can(user.role, "sources.manage")) return "forbidden";
    if (repository.has(id)) return "repository";
    if (!readSources(db).some((s) => s.id === id)) return "unknown";
    if (isCited(db, id)) return "in-use";
    db.transaction(() => {
        db.delete(sources).where(eq(sources.id, id)).run();
        logAudit(db, { action: "source.delete", actorId: user.id, details: { id } }, now);
    });
    return null;
}

/** The licence choice a stored source was saved with, or null when it is none of them. */
export function licenceChoice(value: string | Source): LicenceChoice | null {
    const names = Object.keys(LICENCES) as LicenceChoice[];
    if (typeof value === "string") return names.find((n) => n === value) ?? null;
    return names.find((n) => LICENCES[n].license.name === value.license.name) ?? null;
}

function isCited(db: Db, id: string): boolean {
    // Saved versions and proposals keep their citations as JSON.
    const needle = `"source":${JSON.stringify(id)}`;
    return (
        db
            .select({ s: citations.source })
            .from(citations)
            .where(eq(citations.source, id))
            .limit(1)
            .get() !== undefined ||
        db
            .select({ id: entry_versions.entry_id })
            .from(entry_versions)
            .where(sql`instr(${entry_versions.json}, ${needle}) > 0`)
            .limit(1)
            .get() !== undefined ||
        db
            .select({ id: proposals.id })
            .from(proposals)
            .where(sql`instr(${proposals.json}, ${needle}) > 0`)
            .limit(1)
            .get() !== undefined
    );
}
