/** Formatting helpers for interface text. Names of codes live in the interface text (locales). */

const DIGITS = "০১২৩৪৫৬৭৮৯";

/** Bengali numerals: 12 → ১২. */
export function bnNumber(n: number): string {
    return String(n).replace(/\d/g, (d) => DIGITS[Number(d)] ?? d);
}

/** Several names as one label, such as "Singular (definite)"; English starts with a capital. */
export function labelNames(names: readonly string[]): string {
    // No brackets inside brackets: "second person (familiar)" loses its own.
    const [first = "", ...rest] =
        names.length > 1 ? names.map((name) => name.replace(/[()]/g, "")) : names;
    const text = rest.length > 0 ? `${first} (${rest.join(", ")})` : first;
    return text.charAt(0).toUpperCase() + text.slice(1);
}
