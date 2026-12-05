import type { LexicalEntry } from "../../../src/schema/entry";

/** URL slug of an entry ID: `bn:000123` → `bn-000123`. */
export function slugOf(id: string): string {
    return id.replace(":", "-");
}

/** Entry ID of a URL slug, or null if it is not one. */
export function idOfSlug(slug: string): string | null {
    return /^bn-\d+$/u.test(slug) ? slug.replace("-", ":") : null;
}

/** A one-line meaning for lists and search results. */
export function shortMeaning(entry: LexicalEntry): string {
    const sense = entry.senses[0];
    if (sense === undefined) return "";
    return clip(sense.definition_bn ?? sense.definition_en ?? sense.glosses_en.join(", "));
}

/** Shortens text for one line. */
export function clip(text: string): string {
    return text.length > 90 ? `${text.slice(0, 89)}…` : text;
}
