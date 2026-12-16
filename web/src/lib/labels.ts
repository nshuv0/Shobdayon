/** Formatting helpers for interface text. Names of codes live in the interface text (locales). */

const DIGITS = "০১২৩৪৫৬৭৮৯";

/** Bengali numerals: 12 → ১২. */
export function bnNumber(n: number): string {
    return String(n).replace(/\d/g, (d) => DIGITS[Number(d)] ?? d);
}
