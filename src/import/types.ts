import type { Etymology, Example, Form, Pronunciation, Sense } from "../schema/entry";

export type SourceId = "wiktionary-en" | "wikidata-lexemes" | "wiktionary-bn";

export const SOURCE_IDS: readonly SourceId[] = [
    "wiktionary-en",
    "wikidata-lexemes",
    "wiktionary-bn",
];

export type SenseDraft = Omit<Sense, "id" | "examples"> & { examples: Omit<Example, "id">[] };

/** One item an adapter contributes to an entry. `key` is stable across runs of the same source data. */
export type ItemDraft =
    | { kind: "sense"; key: string; value: SenseDraft }
    | { kind: "form"; key: string; value: Omit<Form, "id"> }
    | { kind: "pronunciation"; key: string; value: Omit<Pronunciation, "id"> }
    | { kind: "etymology"; key: string; value: Omit<Etymology, "id"> };

/** What one source record contributes to the entry for `lemma`. */
export type Contribution = {
    /** Stable source record key (e.g. `মাথা|noun|1`). */
    key: string;
    lemma: string;
    items: ItemDraft[];
    /** Source data that doesn't fit the model; stored at `extensions[source][key]`. */
    extensions?: unknown;
    /** Things a reviewer should look at (shown in the import report). */
    notes?: string[];
};

export type SkipReason =
    | "malformed-record"
    | "unknown-pos"
    | "empty-text"
    | "not-bengali"
    | "lexeme-pointer"
    | "unsupported";

export type Skipped = { skipped: true; key: string; reason: SkipReason; detail?: string };

/** Reads one source's filtered file and yields contributions or skip records. */
export type Adapter = {
    source: SourceId;
    read(path: string): AsyncGenerator<Contribution | Skipped>;
};

export function isSkipped(x: Contribution | Skipped): x is Skipped {
    return "skipped" in x;
}
