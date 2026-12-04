import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LexicalEntry } from "../../src/schema/entry";
import type { Source } from "../../src/schema/source";

const FIXTURES = join(import.meta.dir, "..", "fixtures", "entries");

export function loadFixture(name: string): LexicalEntry {
    return JSON.parse(readFileSync(join(FIXTURES, name), "utf8")) as LexicalEntry;
}

/** Deep clone of the matha fixture with an optional in-place patch applied. */
export function makeEntry(patch?: (e: LexicalEntry) => void): LexicalEntry {
    const entry = structuredClone(loadFixture("matha.json"));
    patch?.(entry);
    return entry;
}

/** First element of an array; throws if empty (keeps tests free of non-null assertions). */
export function first<T>(items: readonly T[]): T {
    const item = items[0];
    if (item === undefined) throw new Error("expected a non-empty array");
    return item;
}

const shobdayonSource: Source = {
    id: "shobdayon",
    name: "Shobdayon",
    url: null,
    publisher: "The Shobdayon contributors",
    license: {
        name: "Creative Commons Attribution-ShareAlike 4.0 International",
        spdx: "CC-BY-SA-4.0",
        url: "https://creativecommons.org/licenses/by-sa/4.0/",
    },
    attribution_required: true,
    attribution_text: "Shobdayon, The Shobdayon contributors, CC BY-SA 4.0",
    share_alike: true,
    commercial_use: "allowed",
    redistribution: "allowed",
    category: "original",
    accessed_at: null,
    importer: null,
    notes: "Original contributions to Shobdayon.",
};

export function defaultSources(): Map<string, Source> {
    return new Map([[shobdayonSource.id, structuredClone(shobdayonSource)]]);
}

export const restrictedSource: Source = {
    id: "test-restricted",
    name: "Test restricted source",
    url: null,
    publisher: null,
    license: { name: "Unknown", spdx: null, url: null },
    attribution_required: false,
    attribution_text: null,
    share_alike: false,
    commercial_use: "unclear",
    redistribution: "unclear",
    category: "external",
    accessed_at: null,
    importer: null,
    notes: null,
};

export const externalSource: Source = {
    id: "test-book",
    name: "Test book",
    url: null,
    publisher: null,
    license: {
        name: "Creative Commons Attribution 4.0 International",
        spdx: "CC-BY-4.0",
        url: "https://creativecommons.org/licenses/by/4.0/",
    },
    attribution_required: true,
    attribution_text: "Test book, CC BY 4.0",
    share_alike: false,
    commercial_use: "allowed",
    redistribution: "allowed",
    category: "external",
    accessed_at: null,
    importer: null,
    notes: null,
};
