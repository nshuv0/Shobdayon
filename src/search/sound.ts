// How a word sounds, one ASCII character per sound, so that Bangla spellings and Latin typing can
// be compared: "shikkha", "sikkha" and শিক্ষা all become "siKa". Capitals are aspirated sounds (K
// is খ), N is ঙ, O is the unwritten vowel inside a word, ' the one a final consonant may have and
// ~ a nasal vowel (চাঁদ, typed "chad" or "chand").

const CONSONANTS = new Map(
    Object.entries({
        ...{ ক: "k", খ: "K", গ: "g", ঘ: "G", ঙ: "N", চ: "c", ছ: "c", জ: "j", ঝ: "J", ঞ: "n" },
        ...{ ট: "t", ঠ: "T", ড: "d", ঢ: "D", ণ: "n", ত: "t", থ: "T", দ: "d", ধ: "D", ন: "n" },
        ...{ প: "p", ফ: "f", ব: "b", ভ: "B", ম: "m", য: "j", র: "r", ল: "l", শ: "s", ষ: "s" },
        ...{ স: "s", হ: "h", "ঁ": "~", ৎ: "t", ৰ: "r", ৱ: "w", "ং": "N" },
    }),
);
const VOWELS = new Map(
    Object.entries({
        ...{ অ: "o", আ: "a", ই: "i", ঈ: "i", উ: "u", ঊ: "u", ঋ: "ri", এ: "e", ঐ: "oi", ও: "o" },
        ...{ ঔ: "ou", "া": "a", "ি": "i", "ী": "i", "ু": "u", "ূ": "u", "ৃ": "ri", "ে": "e" },
        ...{ "ৈ": "oi", "ো": "o", "ৌ": "ou" },
    }),
);
const VIRAMA = "্";
/** Signs that end a syllable, so no vowel follows them. */
const NO_VOWEL = new Set("ংৎঁ");

/** Spellings whose sound the single letters do not give, in this order. */
const BANGLA_RULES: [RegExp, string][] = [
    [/[ডঢ]়/gu, "র"],
    [/ওয়/gu, "ৱ"],
    [/র্য/gu, "র্জ"], // সূর্য; any other য-ফলা only lengthens the consonant before it
    [/ক্ষ/gu, "খ"],
    [/জ্ঞ/gu, "গ"],
    [/্য(?!়)/gu, ""],
    [/([^মর])্ব/gu, "$1"], // স্বপ্ন, but not লম্বা or পর্ব
    [/ঃ/gu, ""],
];

/** Latin spellings, longest first. */
const LATIN: [string, string][] = Object.entries({
    ...{ ksh: "K", chh: "c", ssh: "s", jna: "ga", kh: "K", gh: "G", ch: "c", jh: "J", zh: "J" },
    ...{ th: "T", dh: "D", ph: "f", bh: "B", sh: "s", ng: "N", ck: "k", aa: "a", ee: "i" },
    ...{ oo: "u", au: "ou", v: "B", z: "j", q: "k", x: "ks" },
});
const LATIN_TOKEN = new RegExp(`${LATIN.map(([from]) => from).join("|")}|[a-z]`, "gu");
const LATIN_SOUNDS = new Map(LATIN);

const SILENT = /[aeiouOwy'~]/gu;
const PUNCTUATION = /[\s\p{P}]/gu;
/** Letters people do not tell apart when typing share one class. */
const CLASS: Record<string, string> = {
    K: "k",
    G: "g",
    J: "j",
    T: "t",
    D: "d",
    B: "b",
    f: "p",
    N: "n",
};
const CLASSES = "kgcjtdnpbmrlsh";
/** Vowels often written for one another, both ways. */
const NEAR_VOWELS: Record<string, number> = {
    ...{ Oo: 0, "'o": 0.05, "'a": 0.2, Oa: 0.2, ao: 0.6, ae: 0.5, ei: 0.4, ou: 0.4, Ou: 0.5 },
    ...{ iy: 0.1, ow: 0.1, uw: 0.2, ey: 0.3, Ow: 0.2, "O'": 0 },
};

/** The sound of a Bangla word (its search key), or "" if it holds other letters. */
export function banglaSound(key: string): string {
    let text = key.replace(PUNCTUATION, "");
    for (const [from, to] of BANGLA_RULES) text = text.replace(from, to);
    let out = "";
    for (let i = 0; i < text.length; i++) {
        const c = text.charAt(i);
        const next = text.charAt(i + 1);
        const vowel = VOWELS.get(c);
        if (vowel !== undefined) {
            out += vowel;
            continue;
        }
        let sound = CONSONANTS.get(c);
        if (sound === undefined) return "";
        let after = next;
        if (c === "য" && next === "়") {
            sound = "y";
            after = text.charAt(++i + 1);
        }
        out += sound;
        if (after === VIRAMA) i++;
        else if (NO_VOWEL.has(c)) continue;
        else if (after === "") out += text.charAt(i - 1) === VIRAMA ? "O" : "'";
        else if (!/^\p{M}/u.test(after) || CONSONANTS.has(after)) out += "O";
    }
    return collapse(out);
}

/** The sound of a word typed in Latin letters (lower case), or "" if it holds none. */
export function latinSound(typed: string): string {
    if (/([a-z])\1\1/u.test(typed)) return ""; // no word is typed "zzzz"
    const text = typed
        .replace(/[^a-z]/gu, "")
        .replace(/^y(?=[aeiou])/u, "j") // yuddho
        .replace(/([b-df-hj-np-tvxz])[yw](?=[aeiou])/gu, "$1") // biddyaloy, swapno
        .replace(/([b-df-hj-np-tvxz])y$/u, "$1i"); // brishty
    return collapse(
        (text.match(LATIN_TOKEN) ?? []).map((part) => LATIN_SOUNDS.get(part) ?? part).join(""),
    );
}

/** The consonants of a sound, by class: words close in sound nearly always share them. */
export function skeleton(sound: string): string {
    return sound.replace(SILENT, "").replace(/./gu, (c) => CLASS[c] ?? c);
}

/** The skeleton with one consonant missing, extra or different: what one slip can produce. */
export function nearSkeletons(key: string): string[] {
    const out = new Set<string>();
    for (let i = 0; i <= key.length; i++) {
        const [before, rest] = [key.slice(0, i), key.slice(i)];
        if (rest !== "") out.add(before + rest.slice(1));
        for (const c of CLASSES) {
            out.add(before + c + rest);
            if (rest !== "") out.add(before + c + rest.slice(1));
        }
    }
    out.delete(key);
    return [...out];
}

/**
 * How different two sounds are: 0 for the same, about 1 for one wrong consonant. With `prefix`,
 * whatever `word` has after the best match is free, for a word still being typed.
 */
export function soundDistance(typed: string, word: string, prefix = false): number {
    let row = [0];
    for (let j = 1; j <= word.length; j++) row.push((row[j - 1] ?? 0) + gap(word.charAt(j - 1)));
    for (let i = 1; i <= typed.length; i++) {
        const a = typed.charAt(i - 1);
        const current = [(row[0] ?? 0) + gap(a)];
        for (let j = 1; j <= word.length; j++) {
            const b = word.charAt(j - 1);
            current.push(
                Math.min(
                    (row[j] ?? 0) + gap(a),
                    (current[j - 1] ?? 0) + gap(b),
                    (row[j - 1] ?? 0) + swap(a, b),
                ),
            );
        }
        row = current;
    }
    return prefix ? Math.min(...row) : (row.at(-1) ?? 0);
}

/** The cost of a sound that only one side has. */
function gap(c: string): number {
    if (c === "'" || c === "~") return 0.05;
    if (c === "O" || c === "y" || c === "w") return 0.3;
    if (c === "h") return 0.6;
    return isVowel(c) ? 0.6 : 1;
}

/** The cost of one sound in place of another. */
function swap(a: string, b: string): number {
    if (a === b) return 0;
    const near = NEAR_VOWELS[a + b] ?? NEAR_VOWELS[b + a];
    if (near !== undefined) return near;
    if (a + b === "n~") return 0.1;
    if (isVowel(a) !== isVowel(b)) return 1.5;
    if (isVowel(a)) return 0.8;
    return (CLASS[a] ?? a) === (CLASS[b] ?? b) ? 0.25 : 1.2;
}

function isVowel(c: string): boolean {
    return "aeiouOwy'~".includes(c);
}

/** Doubled consonants sound (and are typed) like single ones: "ddh" and দ্ধ are both D. */
function collapse(sound: string): string {
    return sound.replace(
        /([kgcjtdpbmrlsn])\1*([kgcjtdpbmrlsnKGJTDBf])/gu,
        (all, a: string, b: string) => ((CLASS[b] ?? b) === a ? b : all),
    );
}
