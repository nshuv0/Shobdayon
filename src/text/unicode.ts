export type InvalidCharKind = "lone-surrogate" | "replacement-char" | "control";

export type SuspiciousKind =
    | "zero-width-space"
    | "bom"
    | "soft-hyphen"
    | "joiner-not-adjacent-bengali"
    | "edge-whitespace"
    | "repeated-spaces";

const BENGALI_START = 0x0980;
const BENGALI_END = 0x09ff;
const ZWNJ = 0x200c;
const ZWJ = 0x200d;

/** True if the string is already in Unicode Normalization Form C. */
export function isNfc(s: string): boolean {
    return s === s.normalize("NFC");
}

/** Characters that are never valid in stored text. `index` is a UTF-16 offset. */
export function findInvalidChars(
    s: string,
    opts: { allowNewline: boolean },
): { index: number; codePoint: number; kind: InvalidCharKind }[] {
    const out: { index: number; codePoint: number; kind: InvalidCharKind }[] = [];
    let index = 0;
    for (const ch of s) {
        const cp = ch.codePointAt(0) ?? 0;
        if (isLoneSurrogate(cp)) {
            out.push({ index, codePoint: cp, kind: "lone-surrogate" });
        } else if (cp === 0xfffd) {
            out.push({ index, codePoint: cp, kind: "replacement-char" });
        } else if (isControl(cp) && !(opts.allowNewline && cp === 0x0a)) {
            out.push({ index, codePoint: cp, kind: "control" });
        }
        index += ch.length;
    }
    return out;
}

/** Characters that are probably mistakes (invisible or misplaced). `index` is a UTF-16 offset. */
export function findSuspicious(s: string): { index: number; kind: SuspiciousKind }[] {
    const out: { index: number; kind: SuspiciousKind }[] = [];
    const points: { index: number; cp: number }[] = [];
    let index = 0;
    for (const ch of s) {
        points.push({ index, cp: ch.codePointAt(0) ?? 0 });
        index += ch.length;
    }

    points.forEach((p, i) => {
        if (p.cp === 0x200b) {
            out.push({ index: p.index, kind: "zero-width-space" });
        } else if (p.cp === 0xfeff) {
            out.push({ index: p.index, kind: "bom" });
        } else if (p.cp === 0x00ad) {
            out.push({ index: p.index, kind: "soft-hyphen" });
        } else if (p.cp === ZWNJ || p.cp === ZWJ) {
            if (!isBengaliCodePoint(points[i - 1]?.cp) && !isBengaliCodePoint(points[i + 1]?.cp)) {
                out.push({ index: p.index, kind: "joiner-not-adjacent-bengali" });
            }
        }
    });

    if (s.length > 0) {
        if (/^(?!\uFEFF)\s/u.test(s)) {
            out.push({ index: 0, kind: "edge-whitespace" });
        }
        const trailing = /(?:(?!\uFEFF)\s)+$/u.exec(s);
        if (trailing !== null && trailing.index > 0) {
            out.push({ index: trailing.index, kind: "edge-whitespace" });
        }
    }

    // Horizontal runs only: a blank line ("\n\n") in a note is a paragraph break.
    for (const m of s.matchAll(/(?:(?![\uFEFF\n])\s){2,}/gu)) {
        out.push({ index: m.index, kind: "repeated-spaces" });
    }

    return out.sort((a, b) => a.index - b.index);
}

/** True if any code point lies in the Bengali block U+0980-U+09FF. */
export function hasBengaliChar(s: string): boolean {
    for (const ch of s) {
        if (isBengaliCodePoint(ch.codePointAt(0))) return true;
    }
    return false;
}

/** Key for possible-duplicate comparison: NFC, strip ZWNJ/ZWJ/ZWSP, collapse whitespace, trim. */
export function comparisonKey(s: string): string {
    return s
        .normalize("NFC")
        .replace(/\u200C|\u200D|\u200B/gu, "")
        .replace(/\s+/gu, " ")
        .trim();
}

/** Search key: the comparison key, lowercased (for Latin text). */
export function searchKey(s: string): string {
    return comparisonKey(s).toLowerCase();
}

/** The search key of a form, or null if it is the text itself (most are; only the rest is stored). */
export function normalizedForm(text: string): string | null {
    const key = searchKey(text);
    return key === text ? null : key;
}

function isBengaliCodePoint(cp: number | undefined): boolean {
    return cp !== undefined && cp >= BENGALI_START && cp <= BENGALI_END;
}

function isLoneSurrogate(cp: number): boolean {
    return cp >= 0xd800 && cp <= 0xdfff;
}

/** C0 controls, DEL and C1 controls. */
function isControl(cp: number): boolean {
    return cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f);
}
