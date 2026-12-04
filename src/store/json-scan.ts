import { escapePointerSegment } from "../text/json-pointer";

/** A problem in JSON text that `JSON.parse` accepts silently. `path` is a JSON pointer. */
export type JsonIssue = { path: string; message: string };

type Frame =
    | { kind: "object"; path: string; keys: Set<string>; key: string; expectKey: boolean }
    | { kind: "array"; path: string; index: number };

const NUMBER_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/**
 * Walks JSON text that `JSON.parse` has already accepted and reports what parsing would
 * lose silently: duplicate keys in one object (only the last value survives) and number
 * literals that cannot be represented exactly. Iterative, so deep nesting cannot overflow.
 */
export function scanJson(text: string): JsonIssue[] {
    const issues: JsonIssue[] = [];
    const stack: Frame[] = [];
    const valuePath = (): string => {
        const top = stack.at(-1);
        if (top === undefined) return "";
        return top.kind === "array"
            ? `${top.path}/${top.index}`
            : `${top.path}/${escapePointerSegment(top.key)}`;
    };
    let i = 0;
    while (i < text.length) {
        const ch = text[i] ?? "";
        const top = stack.at(-1);
        if (ch === "{") {
            stack.push({
                kind: "object",
                path: valuePath(),
                keys: new Set(),
                key: "",
                expectKey: true,
            });
            i++;
        } else if (ch === "[") {
            stack.push({ kind: "array", path: valuePath(), index: 0 });
            i++;
        } else if (ch === "}" || ch === "]") {
            stack.pop();
            i++;
        } else if (ch === ",") {
            if (top?.kind === "array") top.index++;
            else if (top?.kind === "object") top.expectKey = true;
            i++;
        } else if (ch === '"') {
            const end = stringEnd(text, i);
            if (top?.kind === "object" && top.expectKey) {
                const key: string = JSON.parse(text.slice(i, end));
                top.expectKey = false;
                top.key = key;
                if (top.keys.has(key)) {
                    const where = top.path === "" ? "the document root" : top.path;
                    issues.push({
                        path: valuePath(),
                        message: `Duplicate key ${JSON.stringify(key)} at ${where}.`,
                    });
                } else {
                    top.keys.add(key);
                }
            }
            i = end;
        } else if (ch === "-" || (ch >= "0" && ch <= "9")) {
            NUMBER_RE.lastIndex = i;
            const literal = NUMBER_RE.exec(text)?.[0] ?? ch;
            if (!isExactNumber(literal)) {
                const path = valuePath();
                issues.push({
                    path,
                    message: `Number ${literal} at ${path === "" ? "the document root" : path} cannot be represented exactly; store it as a string.`,
                });
            }
            i += literal.length;
        } else {
            // Whitespace, ":" and the letters of true/false/null.
            i++;
        }
    }
    return issues;
}

/** Index just past the string literal that starts at `start` (an opening quote). */
function stringEnd(text: string, start: number): number {
    let i = start + 1;
    while (i < text.length && text[i] !== '"') {
        i += text[i] === "\\" ? 2 : 1;
    }
    return i + 1;
}

/**
 * True if parsing then re-serialising the literal keeps its numeric value: finite, a safe
 * integer when written as an integer, and no digits lost. `1.0` and `1e2` pass (only re-spelled).
 */
function isExactNumber(literal: string): boolean {
    const n = Number(literal);
    if (!Number.isFinite(n)) return false;
    if (/^-?\d+$/.test(literal) && !Number.isSafeInteger(n)) return false;
    return decimalKey(literal) === decimalKey(String(n));
}

/** Exact decimal value of a JSON number literal as `<sign><digits>e<exponent>`, digits trimmed. */
function decimalKey(literal: string): string {
    const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(literal);
    if (m === null) return literal;
    const [, sign = "", int = "", frac = "", exp = "0"] = m;
    const digits = `${int}${frac}`.replace(/^0+/, "");
    if (digits === "") return "0";
    const trimmed = digits.replace(/0+$/, "");
    return `${sign}${trimmed}e${Number(exp) - frac.length + (digits.length - trimmed.length)}`;
}
