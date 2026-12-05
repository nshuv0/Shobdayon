import type { PartOfSpeech } from "../schema/vocab";

/** wiktextract `pos` → Shobdayon part of speech. Anything else is skipped as `unknown-pos`. */
export const WIKTEXTRACT_POS: Readonly<Record<string, PartOfSpeech>> = {
    noun: "noun",
    verb: "verb",
    adj: "adjective",
    adv: "adverb",
    name: "proper_noun",
    pron: "pronoun",
    postp: "postposition",
    conj: "conjunction",
    intj: "interjection",
    particle: "particle",
    num: "numeral",
    classifier: "classifier",
    prefix: "prefix",
    suffix: "suffix",
    phrase: "phrase",
    proverb: "phrase",
    abbrev: "abbreviation",
};

/** wiktextract sense tags that map onto usage labels (others stay out). */
export const WIKTEXTRACT_LABEL_TAGS: Readonly<Record<string, string>> = {
    archaic: "archaic",
    obsolete: "obsolete",
    colloquial: "colloquial",
    informal: "informal",
    formal: "formal",
    literary: "literary",
    slang: "slang",
    vulgar: "vulgar",
    offensive: "offensive",
    honorific: "honorific",
    figuratively: "figurative",
    figurative: "figurative",
};

/** Grammatical tags kept as form features. */
const FEATURES = new Set([
    "nominative",
    "objective",
    "accusative",
    "genitive",
    "locative",
    "instrumental",
    "dative",
    "ablative",
    "vocative",
    "singular",
    "plural",
    "definite",
    "indefinite",
]);

/** `bn-noun` head-template argument names (without trailing digits) → case feature. */
export const BN_NOUN_ARGS: Readonly<Record<string, string>> = {
    obj: "objective",
    gen: "genitive",
    loc: "locative",
    inst: "instrumental",
    pl: "plural",
};

/** Wikidata lexical category QID → part of speech. Others (onomatopoeia, letter) are skipped as `unknown-pos`. */
export const LEXICAL_CATEGORY_QID: Readonly<Record<string, PartOfSpeech>> = {
    Q1084: "noun",
    Q24905: "verb",
    Q34698: "adjective",
    Q380057: "adverb",
    Q36224: "pronoun",
    Q468801: "pronoun", // personal pronoun
    Q956030: "pronoun", // indefinite pronoun
    Q147276: "proper_noun",
    Q36484: "conjunction",
    Q83034: "interjection",
    Q161873: "postposition",
    Q63116: "numeral",
    Q184943: "particle",
    Q63153: "classifier",
    Q134830: "prefix",
    Q102047: "suffix",
    Q35102: "phrase", // proverb
    Q10976085: "phrase", // verbal locution
    Q29888377: "phrase", // nominal locution
    Q1401131: "phrase", // noun phrase
};

/** Wikidata grammatical feature QID → form feature slug (from the QID's English label). Unknown QIDs go to extensions. */
export const GRAMMATICAL_FEATURE_QID: Readonly<Record<string, string>> = {
    Q131105: "nominative",
    Q146233: "genitive",
    Q146078: "accusative",
    Q202142: "locative",
    Q192997: "instrumental",
    Q145599: "dative",
    Q156986: "ablative",
    Q110786: "singular",
    Q146786: "plural",
    Q75242466: "chalit",
    Q20613396: "sadhu",
    Q21714344: "first-person",
    Q51929049: "second-person",
    Q51929074: "third-person",
    Q56650485: "second-person-informal",
    Q56650487: "second-person-familiar",
    Q56650512: "polite",
    Q3910936: "simple-present",
    Q7240943: "present-continuous",
    Q1240211: "present-perfect",
    Q1392475: "simple-past",
    Q56650537: "past-continuous",
    Q623742: "pluperfect",
    Q75243920: "habitual-past",
    Q96323395: "simple-future",
    Q501405: "future",
    Q52434162: "present-imperative",
    Q75244800: "future-imperative",
    Q625581: "conditional",
    Q1050494: "non-finite",
    Q1350145: "verbal-noun",
    Q1423674: "progressive",
    Q1424306: "perfective",
    Q1478451: "negative",
    Q499327: "masculine",
    Q1775415: "feminine",
    Q1305037: "common-gender",
    Q3482678: "positive",
    Q14169499: "comparative",
    Q5155633: "comparative-case",
    Q1817208: "superlative",
    Q77768790: "formal",
    Q79377411: "proximal",
    Q106548921: "medial",
    Q79377486: "distal",
    Q55094451: "rare-form",
    Q59342809: "alternative-form",
};

/** Wikidata pronunciation variety QID → region slug. */
export const VARIETY_QID: Readonly<Record<string, string>> = {
    Q48726759: "rarh",
};

/** Bengali Wiktionary POS headings and templates → part of speech. */
export const BN_WIKTIONARY_POS: Readonly<Record<string, PartOfSpeech>> = {
    "\u09AC\u09BF\u09B6\u09C7\u09B7\u09CD\u09AF": "noun", // বিশেষ্য
    "\u09AC\u09BF\u09B6\u09C7\u09B7\u09A3": "adjective", // বিশেষণ
    "\u0995\u09CD\u09B0\u09BF\u09AF\u09BC\u09BE": "verb", // ক্রিয়া
    "\u09B8\u09B0\u09CD\u09AC\u09A8\u09BE\u09AE": "pronoun", // সর্বনাম
    "\u0995\u09CD\u09B0\u09BF\u09AF\u09BC\u09BE\u09AC\u09BF\u09B6\u09C7\u09B7\u09A3": "adverb", // ক্রিয়াবিশেষণ
    "\u0985\u09AC\u09CD\u09AF\u09AF\u09BC": "indeclinable", // অব্যয়
    "\u0985\u09A8\u09C1\u09B8\u09B0\u09CD\u0997": "postposition", // অনুসর্গ
    "bn-noun": "noun",
    "bn-verb": "verb",
    "bn-adj": "adjective",
    "bn-adv": "adverb",
    "bn-pron": "pronoun",
};

/** Bengali Wiktionary categories that mark a dialect → usage label. */
export const BN_DIALECT_CATEGORIES: Readonly<Record<string, string>> = {
    "\u09A2\u09BE\u0995\u09BE\u0987\u09AF\u09BC\u09BE \u0995\u09C1\u099F\u09CD\u099F\u09BF \u09AD\u09BE\u09B7\u09BE\u09B0 \u09B6\u09AC\u09CD\u09A6":
        "dhakaiya-kutti", // ঢাকাইয়া কুট্টি ভাষার শব্দ
};

/** Pronunciation note → region slug, or null when it isn't a known variety. */
export function regionSlug(note: unknown): string | null {
    if (typeof note !== "string") return null;
    const n = note.trim().toLowerCase();
    if (n === "rarh" || n === "rarhi") return "rarh";
    if (n === "dhaka") return "dhaka";
    return null;
}

/** A grammatical tag as a form feature slug, or null if the tag isn't grammatical. */
export function featureSlug(tag: unknown): string | null {
    return typeof tag === "string" && FEATURES.has(tag) ? tag : null;
}
