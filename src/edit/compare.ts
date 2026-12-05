import type {
    Audio,
    Citation,
    Etymology,
    Example,
    Form,
    Image,
    LexicalEntry,
    Pronunciation,
    Relation,
    Sense,
} from "../schema/entry";

/**
 * One difference between two versions of a word. Items are addressed by ID, not position.
 * `field` names what changed (a field name, an item kind such as `sense`, or `order`); pages
 * show it through a text key. Values are rendered as plain text; null means absent.
 */
export type FieldChange = {
    path: string;
    field: string;
    before: string | null;
    after: string | null;
};

/** How to compare one kind of item: its summary line and its fields as text. */
type Kind<T> = {
    name: string;
    summary: (item: T) => string | null;
    fields: (item: T) => Record<string, string | null>;
    children?: (item: T, path: string, other: T | null, out: FieldChange[]) => void;
};

const EXAMPLE: Kind<Example> = {
    name: "example",
    summary: (e) => e.text_bn,
    fields: (e) => ({
        text_bn: e.text_bn,
        translation_en: e.translation_en,
        origin: String(e.origin),
        sources: citations(e.sources),
    }),
};

const IMAGE: Kind<Image> = {
    name: "image",
    summary: (i) => i.file,
    fields: (i) => ({
        file: i.file,
        caption_bn: i.caption_bn,
        author: i.author,
        license: i.license.name,
        original_url: i.original_url,
        sources: citations(i.sources),
    }),
};

const SENSE: Kind<Sense> = {
    name: "sense",
    summary: (s) => s.definition_bn ?? s.definition_en ?? list(s.glosses_en),
    fields: (s) => ({
        part_of_speech: String(s.part_of_speech),
        definition_bn: s.definition_bn,
        definition_en: s.definition_en,
        glosses_en: list(s.glosses_en),
        labels: list(s.labels),
        relations: relations(s.relations),
        sources: citations(s.sources),
    }),
    children: (s, path, other, out) => {
        compareItems(EXAMPLE, other?.examples ?? [], s.examples, `${path}/examples`, out);
        compareItems(IMAGE, other?.images ?? [], s.images, `${path}/images`, out);
    },
};

const FORM: Kind<Form> = {
    name: "form",
    summary: (f) => f.text,
    fields: (f) => ({
        text: f.text,
        type: String(f.type),
        features: list(f.features),
        sources: citations(f.sources),
    }),
};

const PRONUNCIATION: Kind<Pronunciation> = {
    name: "pronunciation",
    summary: (p) => p.ipa ?? p.phonetic_bn,
    fields: (p) => ({
        ipa: p.ipa,
        phonetic_bn: p.phonetic_bn,
        region: p.region,
        audio: audio(p.audio),
        sources: citations(p.sources),
    }),
};

const ETYMOLOGY: Kind<Etymology> = {
    name: "etymology",
    summary: (y) => y.text_bn ?? y.text_en,
    fields: (y) => ({
        text_bn: y.text_bn,
        text_en: y.text_en,
        sources: citations(y.sources),
    }),
};

/**
 * Field-level differences from `a` to `b` (either may be null: a new or removed word). Added
 * items have `before: null`, removed ones `after: null`. Order follows `b`, then items only in
 * `a`. `extensions` and `$schema` are ignored.
 */
export function compareEntries(a: LexicalEntry | null, b: LexicalEntry | null): FieldChange[] {
    const out: FieldChange[] = [];
    const top = (e: LexicalEntry | null): Record<string, string | null> =>
        e === null
            ? {}
            : {
                  lemma: e.lemma,
                  homograph: e.homograph === undefined ? null : String(e.homograph),
                  review: String(e.review.status),
                  editorial_note: e.editorial_note ?? null,
                  sources: citations(e.sources),
              };
    compareFields(top(a), top(b), "", out);
    compareItems(SENSE, a?.senses ?? [], b?.senses ?? [], "/senses", out);
    compareItems(FORM, a?.forms ?? [], b?.forms ?? [], "/forms", out);
    compareItems(
        PRONUNCIATION,
        a?.pronunciations ?? [],
        b?.pronunciations ?? [],
        "/pronunciations",
        out,
    );
    compareItems(ETYMOLOGY, a?.etymologies ?? [], b?.etymologies ?? [], "/etymologies", out);
    return out;
}

function compareItems<T extends { id: string }>(
    kind: Kind<T>,
    before: readonly T[],
    after: readonly T[],
    path: string,
    out: FieldChange[],
): void {
    const old = new Map(before.map((item) => [item.id, item]));
    const kept = after.filter((item) => old.has(item.id)).map((item) => item.id);
    const keptBefore = before.filter((item) => kept.includes(item.id)).map((item) => item.id);
    if (kept.join("|") !== keptBefore.join("|")) {
        out.push({
            path,
            field: "order",
            before: keptBefore.map(localId).join(", "),
            after: kept.map(localId).join(", "),
        });
    }
    const ids = new Set(after.map((item) => item.id));
    for (const item of after) {
        const itemPath = `${path}/${item.id}`;
        const prev = old.get(item.id);
        if (prev === undefined) {
            out.push({ path: itemPath, field: kind.name, before: null, after: kind.summary(item) });
            continue;
        }
        compareFields(kind.fields(prev), kind.fields(item), itemPath, out);
        kind.children?.(item, itemPath, prev, out);
    }
    for (const item of before) {
        if (ids.has(item.id)) continue;
        out.push({
            path: `${path}/${item.id}`,
            field: kind.name,
            before: kind.summary(item),
            after: null,
        });
    }
}

function compareFields(
    a: Record<string, string | null>,
    b: Record<string, string | null>,
    path: string,
    out: FieldChange[],
): void {
    for (const field of new Set([...Object.keys(b), ...Object.keys(a)])) {
        const before = a[field] ?? null;
        const after = b[field] ?? null;
        if (before !== after) out.push({ path: `${path}/${field}`, field, before, after });
    }
}

function list(values: readonly string[]): string | null {
    return values.length === 0 ? null : values.join(", ");
}

function citations(sources: readonly Citation[]): string | null {
    return list(sources.map((c) => [c.source, c.ref, c.url, c.note].filter(Boolean).join(" ")));
}

function relations(items: readonly Relation[]): string | null {
    return list(
        items.map((r) => {
            const target =
                "lemma" in r.target ? r.target.lemma : (r.target.sense ?? r.target.entry);
            return `${String(r.type)}: ${target}`;
        }),
    );
}

function audio(a: Audio | null): string | null {
    return a === null ? null : a.file;
}

/** `bn:000001:s2` → `s2`. */
function localId(id: string): string {
    return id.split(":").slice(2).join(":");
}
