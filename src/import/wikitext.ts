/** A heading section of a wiki page: its level (number of `=`), title and body lines. */
export type Section = { level: number; title: string; lines: string[] };

/**
 * Splits wikitext into heading sections. Lines before the first heading form a section with
 * level 0 and an empty title. Not a full parser: just enough for the Bengali Wiktionary layout.
 */
export function splitSections(text: string): Section[] {
    const sections: Section[] = [{ level: 0, title: "", lines: [] }];
    for (const line of text.split("\n")) {
        const m = /^(={2,6})\s*(.*?)\s*\1\s*$/.exec(line);
        const marks = m?.[1];
        if (marks !== undefined && m?.[2] !== undefined) {
            sections.push({ level: marks.length, title: m[2], lines: [] });
        } else {
            sections.at(-1)?.lines.push(line);
        }
    }
    return sections;
}

/** Names of the templates used in a string, e.g. `{{bn-verb}}` → `bn-verb`. */
export function templateNames(s: string): string[] {
    return [...s.matchAll(/\{\{\s*([^|}]+?)\s*(?:\|[^}]*)?\}\}/gu)].map((m) => m[1] ?? "");
}

/** Targets of `[[...]]` links with the given namespace prefixes (e.g. category, file). */
export function namespacedLinks(s: string, prefixes: readonly string[]): string[] {
    const out: string[] = [];
    for (const m of s.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/gu)) {
        const target = m[1] ?? "";
        const colon = target.indexOf(":");
        if (colon > 0 && prefixes.includes(target.slice(0, colon).trim())) {
            out.push(target.slice(colon + 1).trim());
        }
    }
    return out;
}

/**
 * Plain text of a wikitext fragment: drops comments, refs, templates, file and category
 * links and HTML tags; keeps link labels and bold/italic text. Whitespace is collapsed.
 */
export function stripMarkup(s: string): string {
    let out = s
        .replace(/<!--[\s\S]*?-->/gu, "")
        .replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>/gu, "");
    // Innermost templates first, so nested ones disappear too.
    let prev = "";
    while (prev !== out) {
        prev = out;
        out = out.replace(/\{\{[^{}]*\}\}/gu, "");
    }
    out = out
        .replace(/\[\[(?:File|Image|চিত্র|ফাইল|বিষয়শ্রেণী|Category):[^\]]*\]\]/giu, "")
        .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/gu, "$2")
        .replace(/\[\[([^\]]+)\]\]/gu, "$1")
        .replace(/\[https?:\/\/\S+\s+([^\]]+)\]/gu, "$1")
        .replace(/'{2,}/gu, "")
        .replace(/<[^>]+>/gu, " ");
    return decodeEntities(out).replace(/\s+/gu, " ").trim();
}

/** Decodes the XML/HTML entities that occur in MediaWiki dumps. */
export function decodeEntities(s: string): string {
    return s
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&");
}
