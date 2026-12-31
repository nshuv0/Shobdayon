import type { Citation, LexicalEntry, Relation } from "../schema/entry";
import { SHOBDAYON_SOURCE_ID } from "../schema/vocab";
import { storedJson } from "./history";

/** What the simple editor cites an edit to: who wrote it, or the published source they named. */
export type EditSource = { source: string; text: string };

/**
 * The citation for the items of one edit. Shobdayon (the contributor's own writing) with a note
 * saying who added or edited it; or the registry source the person picked, with the page or link
 * they typed (a web address goes to `url`, anything else to `note`).
 */
export function editCitation(edit: EditSource, who: string, kind: "added" | "edited"): Citation {
    if (edit.source === SHOBDAYON_SOURCE_ID || edit.source === "") {
        return {
            source: SHOBDAYON_SOURCE_ID,
            note: kind === "added" ? `Added by ${who}` : `Edited by ${who}`,
        };
    }
    const c: Citation = { source: edit.source };
    const text = edit.text.trim();
    if (/^https?:\/\//iu.test(text)) c.url = text;
    else if (text !== "") c.note = text;
    return c;
}

/**
 * Whether an edit wrote anything, so that it needs a source or the person's declaration. The
 * homograph number is filing, not writing: changing only it does not count.
 */
export function isWritingChanged(entry: LexicalEntry, base: LexicalEntry | null): boolean {
    const written = (e: LexicalEntry): string => storedJson({ ...e, homograph: 1 });
    return base === null || written(entry) !== written(base);
}

/**
 * Credits the edit's items. A new item (no counterpart in `base`, matched by ID) with no citation
 * of its own gets `added`; a changed one (its own fields differ, children excluded) gets `edited`
 * added to the citations it has. Unchanged items are left alone. The word's own citations get it
 * when the word is new or its headword changed. Pictures and recordings keep the citations they got
 * when they were uploaded; origins are credited only to a published source (see below).
 */
export function attribute(
    entry: LexicalEntry,
    base: LexicalEntry | null,
    added: Citation,
    edited: Citation,
): LexicalEntry {
    const out = structuredClone(entry);
    const baseSenses = new Map((base?.senses ?? []).map((s) => [s.id, s]));
    const baseForms = new Map((base?.forms ?? []).map((f) => [f.id, f]));
    const baseProns = new Map((base?.pronunciations ?? []).map((p) => [p.id, p]));
    const baseEtyms = new Map((base?.etymologies ?? []).map((y) => [y.id, y]));
    const baseExamples = new Map(
        (base?.senses ?? []).flatMap((s) => s.examples.map((e) => [e.id, e] as const)),
    );

    if (base === null || out.lemma !== base.lemma) {
        credit(out.sources, base === null ? added : edited, base === null);
    }
    for (const s of out.senses) {
        const old = baseSenses.get(s.id);
        creditItem(s.sources, old?.sources, sense(s) !== (old && sense(old)), added, edited);
        for (const e of s.examples) {
            const was = baseExamples.get(e.id);
            const changed = sig([e.text_bn, e.translation_en, e.origin, e.usage]);
            creditItem(
                e.sources,
                was?.sources,
                changed !== (was && sig([was.text_bn, was.translation_en, was.origin, was.usage])),
                added,
                edited,
            );
        }
        const known = new Set((old?.relations ?? []).map(relationKey));
        for (const r of s.relations) {
            if (!known.has(relationKey(r)) && r.sources.length === 0) r.sources.push(added);
        }
    }
    for (const f of out.forms) {
        const was = baseForms.get(f.id);
        const changed = sig([f.text, f.type, f.features, f.usage]);
        creditItem(
            f.sources,
            was?.sources,
            changed !== (was && sig([was.text, was.type, was.features, was.usage])),
            added,
            edited,
        );
    }
    for (const p of out.pronunciations) {
        const was = baseProns.get(p.id);
        const changed = sig([p.ipa, p.phonetic_bn, p.region, p.usage]);
        creditItem(
            p.sources,
            was?.sources,
            changed !== (was && sig([was.ipa, was.phonetic_bn, was.region, was.usage])),
            added,
            edited,
        );
    }
    // Origins must come from a published source, never from the contributor's own say-so, so they
    // are credited only when the edit names another source; otherwise the validator asks for one.
    const own = added.source === SHOBDAYON_SOURCE_ID;
    for (const y of out.etymologies) {
        if (own) continue;
        const was = baseEtyms.get(y.id);
        const changed = sig([y.text_bn, y.text_en]);
        creditItem(
            y.sources,
            was?.sources,
            changed !== (was && sig([was.text_bn, was.text_en])),
            added,
            edited,
        );
    }
    return out;
}

// A new item has no counterpart (`was` undefined), so it always counts as changed; it is told
// apart by having no base citations to keep.
function creditItem(
    sources: Citation[],
    kept: readonly Citation[] | undefined,
    changed: boolean,
    added: Citation,
    edited: Citation,
): void {
    if (kept === undefined) {
        if (sources.length === 0) sources.push(added);
        return;
    }
    if (changed) credit(sources, edited, false);
}

/** Adds `c` unless the same source and note are already there. */
function credit(sources: Citation[], c: Citation, replaceEmpty: boolean): void {
    if (replaceEmpty && sources.length > 0) return;
    if (sources.some((x) => x.source === c.source && x.note === c.note && x.url === c.url)) return;
    sources.push(c);
}

function sense(s: LexicalEntry["senses"][number]): string {
    return sig([
        s.part_of_speech,
        s.definition_bn,
        s.definition_en,
        s.glosses_en,
        s.labels,
        s.usage,
    ]);
}

function relationKey(r: Relation): string {
    return sig([
        r.type,
        r.usage,
        "lemma" in r.target ? r.target.lemma : [r.target.entry, r.target.sense],
    ]);
}

function sig(value: unknown): string {
    return JSON.stringify(value);
}
