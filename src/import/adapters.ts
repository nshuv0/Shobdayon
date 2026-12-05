import { wikidataLexemes } from "./sources/wikidata-lexemes";
import { wiktionaryBn } from "./sources/wiktionary-bn";
import { wiktionaryEn } from "./sources/wiktionary-en";
import type { Adapter, SourceId } from "./types";

/** The importer for each source. */
export const ADAPTERS: Record<SourceId, Adapter> = {
    "wiktionary-en": wiktionaryEn,
    "wikidata-lexemes": wikidataLexemes,
    "wiktionary-bn": wiktionaryBn,
};
