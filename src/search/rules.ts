import { searchKey } from "../text/unicode";

const consonants: Record<string, string> = {
    ক: "k",
    খ: "kh",
    গ: "g",
    ঘ: "gh",
    ঙ: "ng",
    চ: "ch",
    ছ: "chh",
    জ: "j",
    ঝ: "jh",
    ঞ: "n",
    ট: "t",
    ঠ: "th",
    ড: "d",
    ঢ: "dh",
    ণ: "n",
    ত: "t",
    থ: "th",
    দ: "d",
    ধ: "dh",
    ন: "n",
    প: "p",
    ফ: "f",
    ব: "b",
    ভ: "bh",
    ম: "m",
    য: "j",
    র: "r",
    ল: "l",
    শ: "sh",
    ষ: "sh",
    স: "s",
    হ: "h",
    ড়: "r",
    ঢ়: "rh",
    য়: "y",
};
const signs: Record<string, string> = {
    "া": "a",
    "ি": "i",
    "ী": "i",
    "ু": "u",
    "ূ": "u",
    "ৃ": "ri",
    "ে": "e",
    "ৈ": "oi",
    "ো": "o",
    "ৌ": "ou",
    "্": "",
};
const vowels: Record<string, string> = {
    অ: "o",
    আ: "a",
    ই: "i",
    ঈ: "i",
    উ: "u",
    ঊ: "u",
    ঋ: "ri",
    এ: "e",
    ঐ: "oi",
    ও: "o",
    ঔ: "ou",
    "ং": "ng",
    "ঃ": "h",
    "ঁ": "",
    ৎ: "t",
};
// Pronunciations that the letter rules alone cannot infer.
const readings = new Map([
    ["শব্দ", "shobdo"],
    ["বৃষ্টি", "brishti"],
    ["জ্ঞান", "gyan"],
    ["স্বপ্ন", "shopno"],
]);
const variants: Record<string, string> = {
    sh: "s",
    s: "sh",
    bh: "v",
    i: "ee",
    a: "aa",
    u: "oo",
    chh: "ch",
    f: "ph",
};
const token = /^(?=\p{Script=Bengali})[\p{L}\p{M}]+$/u;

/** Keep a canonical reading first. Expand whole sounds, never individual letters in a digraph. */
export function latinKeys(key: string): string[] {
    if (key.length > 80 || !token.test(key)) return [];
    const parts = readingParts(key);
    const outputs = new Set([parts.join("")]);
    if (parts.includes("bh") && parts.includes("s"))
        outputs.add(parts.map((p) => (p === "bh" ? "v" : p === "s" ? "sh" : p)).join(""));
    for (const [from, to] of Object.entries(variants)) {
        if (!parts.includes(from)) continue;
        outputs.add(parts.map((p) => (p === from ? to : p)).join(""));
    }
    // Long initial আ is frequently typed aa even when later vowels are short.
    if (parts[0] === "a") outputs.add(`a${parts.join("")}`);
    return [...outputs].filter((s) => s.length >= 2 && s.length <= 40).slice(0, 8);
}

function enoughLetters(s: string, n: number): boolean {
    return token.test(s) && !/[^\u0980-\u09ff]/u.test(s) && (s.match(/\p{L}/gu)?.length ?? 0) >= n;
}

/** Remove a single plural suffix. Callers still must find an exact headword. */
export function pluralBase(key: string): string | null {
    const base = key.replace(/গুলি$|গুলো$/u, "");
    return base !== key && enoughLetters(base, 2) ? base : null;
}

/** Only single Bengali tokens qualify for approximate lookup. */
export function suggestible(key: string): boolean {
    return key.length <= 32 && enoughLetters(key, 3);
}

/** A one-edit pair shares a deletion key, or one is a deletion of the other. */
export function deletions(key: string): string[] {
    if (key.length > 33 || !enoughLetters(key, 2)) return [];
    return [...new Set(Array.from(key, (_, i) => key.slice(0, i) + key.slice(i + 1)))];
}

/** A repeated final consonant with a virama is a single typing mistake (অভিধান্ন). */
export function undouble(key: string): string {
    return key.replace(/([ক-হ])্\1$/u, "$1");
}

/** Bengali block characters are single UTF-16 units. Lower scores are better. */
export function editScore(a: string, b: string): number | null {
    if (a.length > b.length) return editScore(b, a);
    if (a !== b && undouble(b) === a) return 1;
    if (a === b || b.length - a.length > 1) return null;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (a.length !== b.length) return a.slice(i) === b.slice(i + 1) ? 1 : null;
    const left = a.charAt(i);
    const right = b.charAt(i);
    if (a.slice(i + 1) === b.slice(i + 1)) {
        return ["িী", "ুূ", "ইঈ", "উঊ"].some((pair) => pair.includes(left) && pair.includes(right))
            ? 0
            : 1;
    }
    return a[i + 1] === right && b[i + 1] === left && a.slice(i + 2) === b.slice(i + 2) ? 1 : null;
}

/** Most form spellings can use forms.text directly. Only index exceptions twice. */
export function normalizedForm(text: string): string | null {
    const key = searchKey(text);
    return key === text ? null : key;
}

// A vowel sign replaces the inherent vowel. A virama suppresses it inside a conjunct.
function readingParts(key: string): string[] {
    const override = readings.get(key);
    if (override) return override.match(/sh|bh|[a-z]/gu) ?? [];
    const parts: string[] = [];
    for (let i = 0; i < key.length; i++) {
        let c = key.charAt(i);
        if (key[i + 1] === "়") c += key.charAt(++i);
        const stem = consonants[c];
        if (stem === undefined) {
            const vowel = vowels[c];
            if (vowel === undefined) return [];
            parts.push(vowel);
            continue;
        }
        parts.push(stem);
        const sign = signs[key.charAt(i + 1)];
        if (sign !== undefined) {
            parts.push(sign);
            i++;
        } else if (i + 1 < key.length && key[i + 1] !== "ঁ") parts.push("o");
    }
    return parts;
}
