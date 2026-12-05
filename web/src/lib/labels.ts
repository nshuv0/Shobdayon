/** Formatting helpers for interface text. Names of codes live in the interface text (locales). */

const DIGITS = "০১২৩৪৫৬৭৮৯";

/** An ISO time as `2026-12-05 10:28 UTC`. */
export function shortTime(iso: string | null): string {
    return iso === null ? "–" : `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/** Bengali numerals: 12 → ১২. */
export function bnNumber(n: number): string {
    return String(n).replace(/\d/g, (d) => DIGITS[Number(d)] ?? d);
}
