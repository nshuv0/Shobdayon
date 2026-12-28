import { AsyncLocalStorage } from "node:async_hooks";
import { LANGS, type Lang, type TextParams, type TextStore } from "../../../src/text/i18n";
import { db } from "./db";
import { bnNumber } from "./labels";
import { loadSiteText } from "./text-defaults";

export const LANG_COOKIE = "lang";

// The language of the request being rendered. The middleware runs each request inside it, so the
// global `t` needs no `Astro` argument.
const requestLang = new AsyncLocalStorage<Lang>();
let store: TextStore | undefined;

/** Interface text, loaded from the database once and then served from memory. */
export function texts(): TextStore {
    store ??= loadSiteText(db());
    return store;
}

export function langOf(value: string | undefined): Lang {
    return LANGS.find((l) => l === value) ?? "bn";
}

/** Renders `next` with `lang` as the language of every `t` call inside it. */
export function withLang<T>(lang: Lang, next: () => T): T {
    return requestLang.run(lang, next);
}

/** The language of the request being rendered (Bangla outside a request). */
export function currentLang(): Lang {
    return requestLang.getStore() ?? "bn";
}

/** Interface text in the current request's language. Also available everywhere as global `t`. */
export function t(key: string, params?: TextParams): string {
    return texts().get(currentLang(), key, params);
}

/**
 * The name of a data code (part of speech, label, region…), falling back to the code itself: some
 * groups, such as regions, are open lists.
 */
export function codeName(group: string, code: string, lang: Lang = currentLang()): string {
    const key = `${group}.${code}`;
    return texts().has(lang, key) ? texts().get(lang, key) : code;
}

/** A count in the current language's digits: ১২ in Bangla, 12 (with separators) in English. */
export function num(n: number): string {
    return currentLang() === "bn" ? bnNumber(n) : n.toLocaleString("en");
}

(globalThis as { t?: typeof t }).t = t;
