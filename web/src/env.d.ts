/// <reference types="astro/client" />

declare namespace App {
    interface Locals {
        /** The signed-in user, set by the middleware; null when signed out. */
        user: import("../../src/auth/users").User | null;
        /** Interface language from the `lang` cookie; Bangla by default. */
        lang: import("../../src/text/i18n").Lang;
    }
}

/**
 * Interface text in the language of the request being rendered: `t(key, { name: value })`.
 * Set up by `src/lib/text.ts`, which the middleware loads; usable in every page and component.
 */
declare function t(key: string, params?: Readonly<Record<string, string>>): string;
