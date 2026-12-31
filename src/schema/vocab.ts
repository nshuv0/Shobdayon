export const PARTS_OF_SPEECH = [
    "noun",
    "proper_noun",
    "pronoun",
    "adjective",
    "verb",
    "adverb",
    "postposition",
    "conjunction",
    "interjection",
    "particle",
    "indeclinable",
    "numeral",
    "classifier",
    "prefix",
    "suffix",
    "phrase",
    "abbreviation",
] as const;

export type PartOfSpeech = (typeof PARTS_OF_SPEECH)[number];

export const USAGE_LABELS: ReadonlySet<string> = new Set([
    // register
    "formal",
    "informal",
    "colloquial",
    "literary",
    "archaic",
    "obsolete",
    "slang",
    "vulgar",
    "offensive",
    "honorific",
    // style
    "sadhu",
    "chalit",
    // figurative
    "figurative",
    // dialect
    "dhakaiya-kutti",
    // domain
    "anatomy",
    "law",
    "medicine",
    "religion",
    "science",
    "music",
    "botany",
    "zoology",
    "food",
    "emotion",
]);

export const COMPATIBLE_IMAGE_LICENSES: ReadonlySet<string> = new Set([
    "CC0-1.0",
    "CC-BY-4.0",
    "CC-BY-SA-4.0",
]);

export const FORM_TYPES = [
    "inflection",
    "spelling_variant",
    "alternative",
    "construction",
    "abbreviation",
    "historical",
] as const;

export const RELATION_TYPES = [
    "synonym",
    "antonym",
    "related",
    "expression",
    "derived_from",
    "derived_term",
] as const;

export const REGISTERS = [
    "colloquial",
    "formal",
    "informal",
    "literary",
    "slang",
    "archaic",
] as const;
export const EVIDENCE = ["personal", "heard", "published"] as const;

export const EXAMPLE_ORIGINS = ["original", "quoted", "adapted"] as const;

export const REVIEW_STATUSES = ["draft", "review", "approved", "rejected"] as const;

export const SOURCE_CATEGORIES = [
    "original",
    "community",
    "wiktionary",
    "external",
    "audio",
] as const;

export const PERMISSION_VALUES = ["allowed", "prohibited", "unclear"] as const;

export const SHOBDAYON_SOURCE_ID = "shobdayon";
