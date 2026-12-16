import { readSources } from "../../../src/db/sources";
import { listTerms, type TermKind } from "../../../src/lists/terms";
import { USAGE_LABELS } from "../../../src/schema/vocab";
import type { Lang } from "../../../src/text/i18n";
import { db } from "./db";
import { codeName, currentLang, texts } from "./text";

/** A usage label or region as the site shows and offers it. */
export type TermChoice = { value: string; label: string; retired: boolean };

/** The interface-text group that names each kind's built-in codes. */
const GROUP: Readonly<Record<TermKind, string>> = { label: "labels", region: "regions" };

/** A source's name: the interface text for the repository's, else the name it was added with. */
export function sourceName(id: string): string {
    const translated = codeName("sources", id);
    return translated !== id
        ? translated
        : (readSources(db()).find((s) => s.id === id)?.name ?? id);
}

/** A label or region by name; a maintainer's name wins over the interface text. */
export function termName(kind: TermKind, code: string, lang: Lang = currentLang()): string {
    const term = listTerms(db(), kind).find((t) => t.code === code);
    if (term === undefined) return codeName(GROUP[kind], code, lang);
    return lang === "bn" ? term.nameBn : term.nameEn;
}

/** The codes of a kind the site has without any stored row. */
export function builtInTerms(kind: TermKind): Set<string> {
    if (kind === "label") return new Set(USAGE_LABELS);
    const prefix = `${GROUP[kind]}.`;
    return new Set(
        texts()
            .keys()
            .filter((k) => k.startsWith(prefix))
            .map((k) => k.slice(prefix.length)),
    );
}

/** Every label or region, built in and added, retired ones marked. */
export function termChoices(kind: TermKind): TermChoice[] {
    const retired = new Set(
        listTerms(db(), kind)
            .filter((t) => t.retired)
            .map((t) => t.code),
    );
    const codes = new Set([...builtInTerms(kind), ...listTerms(db(), kind).map((t) => t.code)]);
    return [...codes].map((code) => ({
        value: code,
        label: termName(kind, code),
        retired: retired.has(code),
    }));
}
