/** Interface names for data codes, in Bangla and English. Unknown codes fall back to the code. */
export type Bilingual = { bn: string; en: string };

export const POS: Readonly<Record<string, Bilingual>> = {
    noun: { bn: "বিশেষ্য", en: "noun" },
    proper_noun: { bn: "নামবাচক বিশেষ্য", en: "proper noun" },
    pronoun: { bn: "সর্বনাম", en: "pronoun" },
    adjective: { bn: "বিশেষণ", en: "adjective" },
    verb: { bn: "ক্রিয়া", en: "verb" },
    adverb: { bn: "ক্রিয়াবিশেষণ", en: "adverb" },
    postposition: { bn: "অনুসর্গ", en: "postposition" },
    conjunction: { bn: "সংযোজক অব্যয়", en: "conjunction" },
    interjection: { bn: "আবেগসূচক অব্যয়", en: "interjection" },
    particle: { bn: "নিপাত", en: "particle" },
    indeclinable: { bn: "অব্যয়", en: "indeclinable" },
    numeral: { bn: "সংখ্যাবাচক", en: "numeral" },
    classifier: { bn: "পদাশ্রিত নির্দেশক", en: "classifier" },
    prefix: { bn: "উপসর্গ", en: "prefix" },
    suffix: { bn: "প্রত্যয়", en: "suffix" },
    phrase: { bn: "বাক্যাংশ", en: "phrase" },
    abbreviation: { bn: "সংক্ষেপ", en: "abbreviation" },
};

export const FEATURES: Readonly<Record<string, Bilingual>> = {
    nominative: { bn: "কর্তৃকারক", en: "nominative" },
    objective: { bn: "কর্মকারক", en: "objective" },
    accusative: { bn: "কর্মকারক", en: "accusative" },
    genitive: { bn: "সম্বন্ধপদ", en: "genitive" },
    locative: { bn: "অধিকরণ", en: "locative" },
    instrumental: { bn: "করণ", en: "instrumental" },
    dative: { bn: "সম্প্রদান", en: "dative" },
    ablative: { bn: "অপাদান", en: "ablative" },
    plural: { bn: "বহুবচন", en: "plural" },
    singular: { bn: "একবচন", en: "singular" },
    definite: { bn: "নির্দিষ্ট", en: "definite" },
    indefinite: { bn: "অনির্দিষ্ট", en: "indefinite" },
    vocative: { bn: "সম্বোধন", en: "vocative" },
    chalit: { bn: "চলিত", en: "colloquial style" },
    sadhu: { bn: "সাধু", en: "literary style" },
    "first-person": { bn: "উত্তম পুরুষ", en: "first person" },
    "second-person": { bn: "মধ্যম পুরুষ", en: "second person" },
    "second-person-informal": { bn: "মধ্যম পুরুষ (তুই)", en: "second person, intimate" },
    "second-person-familiar": { bn: "মধ্যম পুরুষ (তুমি)", en: "second person, familiar" },
    polite: { bn: "সম্ভ্রমার্থক (আপনি)", en: "polite" },
    "third-person": { bn: "প্রথম পুরুষ", en: "third person" },
    "simple-present": { bn: "সাধারণ বর্তমান", en: "simple present" },
    "present-continuous": { bn: "ঘটমান বর্তমান", en: "present continuous" },
    "present-perfect": { bn: "পুরাঘটিত বর্তমান", en: "present perfect" },
    "simple-past": { bn: "সাধারণ অতীত", en: "simple past" },
    "past-continuous": { bn: "ঘটমান অতীত", en: "past continuous" },
    pluperfect: { bn: "পুরাঘটিত অতীত", en: "past perfect" },
    "habitual-past": { bn: "নিত্যবৃত্ত অতীত", en: "habitual past" },
    "simple-future": { bn: "সাধারণ ভবিষ্যৎ", en: "simple future" },
    "present-imperative": { bn: "বর্তমান অনুজ্ঞা", en: "present imperative" },
    "future-imperative": { bn: "ভবিষ্যৎ অনুজ্ঞা", en: "future imperative" },
    conditional: { bn: "সাপেক্ষ", en: "conditional" },
    "verbal-noun": { bn: "ক্রিয়াবাচক বিশেষ্য", en: "verbal noun" },
    "non-finite": { bn: "অসমাপিকা", en: "non-finite" },
};

export const REGIONS: Readonly<Record<string, Bilingual>> = {
    rarh: { bn: "রাঢ়", en: "Rarh" },
    dhaka: { bn: "ঢাকা", en: "Dhaka" },
};

export const LABELS: Readonly<Record<string, Bilingual>> = {
    archaic: { bn: "প্রাচীন", en: "archaic" },
    obsolete: { bn: "অপ্রচলিত", en: "obsolete" },
    colloquial: { bn: "কথ্য", en: "colloquial" },
    informal: { bn: "ঘরোয়া", en: "informal" },
    formal: { bn: "আনুষ্ঠানিক", en: "formal" },
    literary: { bn: "সাহিত্যিক", en: "literary" },
    slang: { bn: "অপভাষা", en: "slang" },
    vulgar: { bn: "অশ্লীল", en: "vulgar" },
    offensive: { bn: "আপত্তিকর", en: "offensive" },
    honorific: { bn: "সম্মানসূচক", en: "honorific" },
    figurative: { bn: "আলংকারিক", en: "figurative" },
    sadhu: { bn: "সাধু", en: "sadhu" },
    chalit: { bn: "চলিত", en: "chalit" },
    anatomy: { bn: "শারীরস্থান", en: "anatomy" },
    medicine: { bn: "চিকিৎসা", en: "medicine" },
    law: { bn: "আইন", en: "law" },
    religion: { bn: "ধর্ম", en: "religion" },
    science: { bn: "বিজ্ঞান", en: "science" },
    music: { bn: "সংগীত", en: "music" },
    botany: { bn: "উদ্ভিদবিদ্যা", en: "botany" },
    zoology: { bn: "প্রাণিবিদ্যা", en: "zoology" },
    food: { bn: "খাদ্য", en: "food" },
    emotion: { bn: "আবেগ", en: "emotion" },
    "dhakaiya-kutti": { bn: "ঢাকাইয়া কুট্টি", en: "Old Dhaka (Kutti)" },
};

export const ROLE_NAMES: Readonly<Record<string, Bilingual>> = {
    contributor: { bn: "অবদানকারী", en: "Contributor" },
    trusted: { bn: "আস্থাভাজন অবদানকারী", en: "Trusted contributor" },
    maintainer: { bn: "রক্ষণাবেক্ষণকারী", en: "Maintainer" },
    admin: { bn: "অ্যাডমিন", en: "Admin" },
    superadmin: { bn: "সুপার অ্যাডমিন", en: "Super admin" },
};

export const STATUS_NAMES: Readonly<Record<string, Bilingual>> = {
    active: { bn: "সক্রিয়", en: "Active" },
    suspended: { bn: "স্থগিত", en: "Suspended" },
    blocked: { bn: "বন্ধ", en: "Blocked" },
};

export const AUDIT_NAMES: Readonly<Record<string, Bilingual>> = {
    "user.register": { bn: "নিবন্ধন", en: "Registered" },
    "user.verify": { bn: "ইমেইল যাচাই", en: "Verified email" },
    "user.login": { bn: "প্রবেশ", en: "Signed in" },
    "user.login_failed": { bn: "ব্যর্থ প্রবেশ", en: "Failed sign-in" },
    "user.logout": { bn: "প্রস্থান", en: "Signed out" },
    "user.password_change": { bn: "পাসওয়ার্ড পরিবর্তন", en: "Changed password" },
    "user.password_reset": { bn: "পাসওয়ার্ড রিসেট", en: "Reset password" },
    "user.role_change": { bn: "ভূমিকা পরিবর্তন", en: "Role changed" },
    "user.suspend": { bn: "স্থগিত", en: "Suspended" },
    "user.block": { bn: "বন্ধ", en: "Blocked" },
    "user.unblock": { bn: "সক্রিয় করা", en: "Reactivated" },
};

/** Short display names for sources. */
export const SOURCE_NAMES: Readonly<Record<string, Bilingual>> = {
    shobdayon: { bn: "শব্দায়ন", en: "Shobdayon" },
    "wiktionary-en": { bn: "ইংরেজি উইকিঅভিধান", en: "English Wiktionary" },
    "wiktionary-bn": { bn: "বাংলা উইকিঅভিধান", en: "Bengali Wiktionary" },
    "wikidata-lexemes": { bn: "উইকিউপাত্ত লেক্সিম", en: "Wikidata Lexemes" },
};

export function label(table: Readonly<Record<string, Bilingual>>, code: string): Bilingual {
    return table[code] ?? { bn: code, en: code };
}

const DIGITS = "০১২৩৪৫৬৭৮৯";

/** An ISO time as `2026-12-05 10:28 UTC`. */
export function shortTime(iso: string | null): string {
    return iso === null ? "–" : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** Bengali numerals: 12 → ১২. */
export function bnNumber(n: number): string {
    return String(n).replace(/\d/g, (d) => DIGITS[Number(d)] ?? d);
}
