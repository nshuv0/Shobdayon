import { AsyncLocalStorage } from "node:async_hooks";
import { search as bnSearch } from "../../../locales/bn.json";
import { search as enSearch } from "../../../locales/en.json";
import { localizations } from "../../../src/db/schema";
import { LANGS, type Lang, type TextParams, TextStore } from "../../../src/text/i18n";
import { db } from "./db";
import { bnNumber } from "./labels";

export const LANG_COOKIE = "lang";

// The language of the request being rendered. The middleware runs each request inside it, so the
// global `t` needs no `Astro` argument.
const requestLang = new AsyncLocalStorage<Lang>();
let store: TextStore | undefined;

/** Interface text, loaded from the database once and then served from memory. */
export function texts(): TextStore {
    if (store === undefined) {
        // Older installations lack the new labels. Never overwrite a maintainer's translation.
        const database = db();
        const current = TextStore.load(database);
        const updated_at = new Date().toISOString();
        const missing = LANGS.flatMap((lang) =>
            Object.entries(lang === "bn" ? bnSearch : enSearch)
                .map(([name, text]) => ({ lang, key: `search.${name}`, text, updated_at }))
                .filter((row) => !current.has(lang, row.key)),
        );
        if (missing.length) {
            database.insert(localizations).values(missing).onConflictDoNothing().run();
        }
        store = missing.length ? TextStore.load(database) : current;
    }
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
