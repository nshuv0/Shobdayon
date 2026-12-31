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
    Usage,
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
    children?: (before: T | null, after: T | null, path: string, out: FieldChange[]) => void;
};

const EXAMPLE: Kind<Example> = {
    name: "example",
    summary: (e) => e.text_bn,
    fields: (e) => ({
        text_bn: e.text_bn,
        translation_en: e.translation_en,
        ...usageFields(e.usage),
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
        ...usageFields(s.usage),
        part_of_speech: String(s.part_of_speech),
        definition_bn: s.definition_bn,
        definition_en: s.definition_en,
        glosses_en: list(s.glosses_en),
        labels: list(s.labels),
        relations: relations(s.relations),
        sources: citations(s.sources),
    }),
    children: (before, after, path, out) => {
        compareItems(
            EXAMPLE,
            before?.examples ?? [],
            after?.examples ?? [],
            `${path}/examples`,
            out,
        );
        compareItems(IMAGE, before?.images ?? [], after?.images ?? [], `${path}/images`, out);
    },
};

const FORM: Kind<Form> = {
    name: "form",
    summary: (f) => f.text,
    fields: (f) => ({
        text: f.text,
        type: String(f.type),
        ...usageFields(f.usage),
        features: list(f.features),
        sources: citations(f.sources),
    }),
};

const PRONUNCIATION: Kind<Pronunciation> = {
    name: "pronunciation",
    summary: (p) => p.ipa ?? p.phonetic_bn,
    fields: (p) => ({
        ...usageFields(p.usage),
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
 * `a`. `extensions` and `$schema` are ignored. `editorial_note` is left out unless `notes` says the
 * reader may see it.
 */
export function compareEntries(
    a: LexicalEntry | null,
    b: LexicalEntry | null,
    opts: { notes?: boolean } = {},
): FieldChange[] {
    const out: FieldChange[] = [];
    const top = (e: LexicalEntry | null): Record<string, string | null> =>
        e === null
            ? {}
            : {
                  lemma: e.lemma,
                  homograph: e.homograph === undefined ? null : String(e.homograph),
                  review: String(e.review.status),
                  ...(opts.notes === true ? { editorial_note: e.editorial_note ?? null } : {}),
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
            compareFields({}, kind.fields(item), itemPath, out);
            kind.children?.(null, item, itemPath, out);
            continue;
        }
        compareFields(kind.fields(prev), kind.fields(item), itemPath, out);
        kind.children?.(prev, item, itemPath, out);
    }
    for (const item of before) {
        if (ids.has(item.id)) continue;
        const itemPath = `${path}/${item.id}`;
        out.push({ path: itemPath, field: kind.name, before: kind.summary(item), after: null });
        compareFields(kind.fields(item), {}, itemPath, out);
        kind.children?.(item, null, itemPath, out);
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

function usageFields(usage?: Usage): Record<string, string | null> {
    return {
        area: usage?.area ?? null,
        register: usage?.register ? String(usage.register) : null,
        evidence: usage?.evidence ? String(usage.evidence) : null,
        example_bn: usage?.example_bn ?? null,
        sense_id: usage?.sense_id ?? null,
        form_id: usage?.form_id ?? null,
    };
}

function citations(sources: readonly Citation[]): string | null {
    return list(sources.map((c) => [c.source, c.ref, c.url, c.note].filter(Boolean).join(" ")));
}

function relations(items: readonly Relation[]): string | null {
    return list(
        items.map((r) => {
            const target =
                "lemma" in r.target ? r.target.lemma : (r.target.sense ?? r.target.entry);
            const source = citations(r.sources);
            const context = Object.entries(usageFields(r.usage))
                .filter(([, v]) => v !== null)
                .map(([k, v]) => `${k}=${v}`)
                .join(" · ");
            return `${String(r.type)}: ${target}${context ? ` [${context}]` : ""}${source ? ` (${source})` : ""}`;
        }),
    );
}

function audio(a: Audio | null): string | null {
    return a === null
        ? null
        : [a.file, a.contributor, citations(a.sources)].filter(Boolean).join(" ");
}

/** `bn:000001:s2` → `s2`. */
function localId(id: string): string {
    return id.split(":").slice(2).join(":");
}
