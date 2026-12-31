import { newAudio, newImage } from "../media/items";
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
import { RELATION_TYPES } from "../schema/vocab";
import { cleanText } from "./history";
import { NEW_ENTRY_ID } from "./proposals";

// The editor form names fields with bracketed paths: `lemma`, `senses[0][definition_bn]`,
// `senses[0][examples][1][sources][0][ref]`. Indices are positions in the form and give the
// order; `[id]` is a hidden field, empty for new items. Lists of words are one field: English
// glosses one per line, labels and form features comma-separated. A relation's `[target]` is an
// entry or sense ID, or else a lemma.

/**
 * Where a word's pictures and recordings come from. `base` is the entry whose items the form's
 * rows refer to by ID (the proposal being edited, else the live word); `uploader` is who a new
 * file is credited to. Without it new files are ignored and the base's media is kept as it is.
 */
export type MediaContext = { base: LexicalEntry | null; uploader: string };

/** A parsed form: nested objects and arrays of strings. */
type Tree = { [key: string]: Node };
type Node = string | Tree | Node[];

const SENSE_TARGET = /^(bn:\d+):s\d+$/u;
const ENTRY_TARGET = /^bn:\d+$/u;

/**
 * Builds an entry from the editor form. Not validated: run `checkEntryValue` on the result.
 * Keeps from `base` what the form does not edit: the ID (the new-word placeholder when there is
 * no base), `review` and `extensions`. Pictures and recordings come from the form's media fields
 * when it has them (see {@link MediaContext}); a form without them keeps the base's.
 * Text is trimmed and NFC (ZWJ and ZWNJ kept); blank optional text becomes null; new items left
 * entirely blank and citation rows with no source are dropped.
 *
 * The form's `view` field says which editor layout posted it. In the `simple` layout there are no
 * citation rows and no relation rows: an item keeps its citations from the base when the form has
 * none for it (`src/edit/attribution.ts` then credits new and changed items), relations come from
 * the word lists (`rel_synonym` and so on), and fields the form does not show (features, homograph
 * when hidden, the editorial note for people who may not see it) keep the base's values.
 */
export function entryFromForm(
    form: FormData,
    base: LexicalEntry | null,
    media?: MediaContext,
): LexicalEntry {
    const tree = parse(form);
    const mediaBase = media === undefined ? base : media.base;
    const baseSenses = new Map((mediaBase?.senses ?? []).map((s) => [s.id, s]));
    const baseProns = new Map((mediaBase?.pronunciations ?? []).map((p) => [p.id, p]));
    const uploader = media?.uploader ?? null;
    const simple = text(tree["view"]) === "simple";
    const baseForms = new Map((mediaBase?.forms ?? []).map((f) => [f.id, f]));
    const baseEtyms = new Map((mediaBase?.etymologies ?? []).map((y) => [y.id, y]));
    const baseExamples = new Map(
        (mediaBase?.senses ?? []).flatMap((s) => s.examples.map((e) => [e.id, e] as const)),
    );
    // Absent citations mean "keep" only in the simple layout; elsewhere removing every row removes
    // the citations.
    const cites = (node: Node | undefined, kept: readonly Citation[] | undefined): Citation[] =>
        simple && node === undefined && kept !== undefined
            ? structuredClone([...kept])
            : citations(node);

    const senses = items(tree["senses"]).flatMap((t): Sense[] => {
        const id = text(t["id"]);
        const sense: Sense = {
            id,
            ...usageOf(t, baseSenses.get(id)?.usage),
            part_of_speech: text(t["part_of_speech"]) as Sense["part_of_speech"],
            definition_bn: optional(t["definition_bn"]),
            definition_en: optional(t["definition_en"]),
            glosses_en: lines(t["glosses_en"]),
            labels: commaList(t["labels"]),
            examples: items(t["examples"]).flatMap((x): Example[] => {
                const ex: Example = {
                    id: text(x["id"]),
                    text_bn: text(x["text_bn"]),
                    translation_en: optional(x["translation_en"]),
                    ...usageOf(x, baseExamples.get(text(x["id"]))?.usage),
                    origin: text(x["origin"]) as Example["origin"],
                    sources: cites(x["sources"], baseExamples.get(text(x["id"]))?.sources),
                };
                return isBlankNew(ex.id, [ex.text_bn, ex.translation_en]) ? [] : [ex];
            }),
            relations: simple
                ? relationsFromLists(t, baseSenses.get(id)?.relations ?? [])
                : items(t["relations"]).flatMap((r): Relation[] => {
                      const target = text(r["target"]);
                      if (target === "") return [];
                      return [
                          {
                              type: text(r["type"]) as Relation["type"],
                              ...usageOf(r),
                              target: relationTarget(target),
                              sources: citations(r["sources"]),
                          },
                      ];
                  }),
            images: imagesOf(t["images"], baseSenses.get(id)?.images ?? [], uploader),
            sources: cites(t["sources"], baseSenses.get(id)?.sources),
        };
        const blank = isBlankNew(id, [
            sense.definition_bn,
            sense.definition_en,
            ...sense.glosses_en,
            ...sense.examples.map((e) => e.text_bn),
        ]);
        return blank ? [] : [sense];
    });

    const forms = items(tree["forms"]).flatMap((t): Form[] => {
        const f: Form = {
            id: text(t["id"]),
            text: text(t["text"]),
            type: text(t["type"]) as Form["type"],
            ...usageOf(t, baseForms.get(text(t["id"]))?.usage),
            features:
                simple && t["features"] === undefined
                    ? structuredClone(baseForms.get(text(t["id"]))?.features ?? [])
                    : commaList(t["features"]),
            sources: cites(t["sources"], baseForms.get(text(t["id"]))?.sources),
        };
        return isBlankNew(f.id, [f.text]) ? [] : [f];
    });

    const pronunciations = items(tree["pronunciations"]).flatMap((t): Pronunciation[] => {
        const id = text(t["id"]);
        const p: Pronunciation = {
            id,
            ...usageOf(t, baseProns.get(id)?.usage),
            ipa: optional(t["ipa"]),
            phonetic_bn: optional(t["phonetic_bn"]),
            region: optional(t["region"]),
            audio: audioOf(t, baseProns.get(id)?.audio ?? null, uploader),
            sources: cites(t["sources"], baseProns.get(id)?.sources),
        };
        return isBlankNew(id, [p.ipa, p.phonetic_bn, p.audio?.file ?? null]) ? [] : [p];
    });

    const etymologies = items(tree["etymologies"]).flatMap((t): Etymology[] => {
        const y: Etymology = {
            id: text(t["id"]),
            text_bn: optional(t["text_bn"]),
            text_en: optional(t["text_en"]),
            sources: cites(t["sources"], baseEtyms.get(text(t["id"]))?.sources),
        };
        return isBlankNew(y.id, [y.text_bn, y.text_en]) ? [] : [y];
    });

    const entry: LexicalEntry = {
        id: base?.id ?? NEW_ENTRY_ID,
        lemma: text(tree["lemma"]),
        language: "bn",
        senses,
        forms,
        pronunciations,
        etymologies,
        sources: cites(tree["sources"], mediaBase?.sources),
        review: structuredClone(base?.review ?? { status: "draft" }),
    };
    // A Bangla keyboard types Bangla digits; they mean the same number.
    const homograph = text(tree["homograph"]).replace(/[\u09E6-\u09EF]/gu, (d) =>
        String(d.charCodeAt(0) - 0x09e6),
    );
    if (tree["homograph"] === undefined && mediaBase?.homograph !== undefined) {
        entry.homograph = mediaBase.homograph;
    } else if (homograph !== "")
        entry.homograph = /^\d+$/u.test(homograph) ? Number(homograph) : NaN;
    if (base?.extensions !== undefined) entry.extensions = structuredClone(base.extensions);
    const note = text(tree["editorial_note"]);
    if (tree["editorial_note"] === undefined && mediaBase?.editorial_note !== undefined) {
        entry.editorial_note = mediaBase.editorial_note;
    } else if (note !== "") entry.editorial_note = note;
    return entry;
}

/** The form fields that show `entry` in the editor: the inverse of {@link entryFromForm}. */
export function formFromEntry(entry: LexicalEntry): Map<string, string> {
    const out = new Map<string, string>();
    const set = (name: string, value: string | number | null | undefined): void => {
        out.set(name, value === null || value === undefined ? "" : String(value));
    };
    const putUsage = (prefix: string, usage?: Usage) => {
        if (usage) for (const key of USAGE_FIELDS) set(`${prefix}[usage_${key}]`, usage[key]);
    };
    const cite = (prefix: string, sources: readonly Citation[]): void => {
        sources.forEach((c, i) => {
            set(`${prefix}[sources][${i}][source]`, c.source);
            set(`${prefix}[sources][${i}][ref]`, c.ref);
            set(`${prefix}[sources][${i}][url]`, c.url);
            set(`${prefix}[sources][${i}][note]`, c.note);
        });
    };
    set("lemma", entry.lemma);
    set("homograph", entry.homograph);
    set("editorial_note", entry.editorial_note);
    entry.sources.forEach((c, i) => {
        set(`sources[${i}][source]`, c.source);
        set(`sources[${i}][ref]`, c.ref);
        set(`sources[${i}][url]`, c.url);
        set(`sources[${i}][note]`, c.note);
    });
    entry.senses.forEach((s, i) => {
        const p = `senses[${i}]`;
        set(`${p}[id]`, s.id);
        putUsage(p, s.usage);
        set(`${p}[part_of_speech]`, String(s.part_of_speech));
        set(`${p}[definition_bn]`, s.definition_bn);
        set(`${p}[definition_en]`, s.definition_en);
        set(`${p}[glosses_en]`, s.glosses_en.join("\n"));
        set(`${p}[labels]`, s.labels.join(", "));
        s.examples.forEach((e, j) => {
            const q = `${p}[examples][${j}]`;
            set(`${q}[id]`, e.id);
            putUsage(q, e.usage);
            set(`${q}[text_bn]`, e.text_bn);
            set(`${q}[translation_en]`, e.translation_en);
            set(`${q}[origin]`, String(e.origin));
            cite(q, e.sources);
        });
        s.relations.forEach((r, j) => {
            const q = `${p}[relations][${j}]`;
            putUsage(q, r.usage);
            set(`${q}[type]`, String(r.type));
            set(
                `${q}[target]`,
                "lemma" in r.target ? r.target.lemma : (r.target.sense ?? r.target.entry),
            );
            cite(q, r.sources);
        });
        s.images.forEach((im, j) => {
            const q = `${p}[images][${j}]`;
            set(`${q}[id]`, im.id);
            set(`${q}[file]`, im.file);
            set(`${q}[caption_bn]`, im.caption_bn);
        });
        for (const type of RELATION_TYPES) {
            const targets = s.relations
                .filter((r) => r.type === type)
                .map((r) =>
                    "lemma" in r.target ? r.target.lemma : (r.target.sense ?? r.target.entry),
                );
            set(`${p}[rel_${type}]`, targets.join(","));
        }
        cite(p, s.sources);
    });
    entry.forms.forEach((f, i) => {
        const p = `forms[${i}]`;
        set(`${p}[id]`, f.id);
        putUsage(p, f.usage);
        set(`${p}[text]`, f.text);
        set(`${p}[type]`, String(f.type));
        set(`${p}[features]`, f.features.join(", "));
        cite(p, f.sources);
    });
    entry.pronunciations.forEach((pr, i) => {
        const p = `pronunciations[${i}]`;
        set(`${p}[id]`, pr.id);
        putUsage(p, pr.usage);
        set(`${p}[ipa]`, pr.ipa);
        set(`${p}[phonetic_bn]`, pr.phonetic_bn);
        set(`${p}[region]`, pr.region);
        set(`${p}[audio_file]`, pr.audio?.file);
        cite(p, pr.sources);
    });
    entry.etymologies.forEach((y, i) => {
        const p = `etymologies[${i}]`;
        set(`${p}[id]`, y.id);
        set(`${p}[text_bn]`, y.text_bn);
        set(`${p}[text_en]`, y.text_en);
        cite(p, y.sources);
    });
    return out;
}

/** A finding's JSON pointer as a form field name: `/senses/0/id` → `senses[0][id]`. */
export function fieldOfPath(path: string): string {
    const parts = path.split("/").slice(1);
    const [head, ...rest] = parts;
    if (head === undefined) return "";
    return head + rest.map((p) => `[${p}]`).join("");
}

const USAGE_FIELDS = ["area", "register", "evidence", "example_bn", "sense_id", "form_id"] as const;

function usageOf(row: Tree, base?: Usage): { usage?: Usage } {
    if (!USAGE_FIELDS.some((k) => Object.hasOwn(row, `usage_${k}`)))
        return base ? { usage: { ...base } } : {};
    const values = USAGE_FIELDS.flatMap((key) => {
        const value = text(row[`usage_${key}`]);
        return value ? [[key, value] as const] : [];
    });
    // Like part of speech, vocabulary and references are checked by the entry validator.
    return values.length ? { usage: Object.fromEntries(values) as Usage } : {};
}

// Each path alternates a known list name and a bounded row index, then ends in a field.
const FIELDS = new Map<string, Set<string>>([
    [
        "",
        new Set([
            "lemma",
            "homograph",
            "editorial_note",
            "view",
            "baseN",
            "intent",
            "summary",
            "note",
            "revision",
            "checked",
            "confirmChanged",
            "source_choice",
            "source_note",
            "declaration",
            "media_declaration",
        ]),
    ],
    [
        "senses",
        new Set([
            "id",
            "part_of_speech",
            "definition_bn",
            "definition_en",
            "glosses_en",
            "labels",
            "new_image",
            "new_image_caption",
            ...RELATION_TYPES.map((t) => `rel_${t}`),
        ]),
    ],
    ["examples", new Set(["id", "text_bn", "translation_en", "origin"])],
    ["images", new Set(["id", "file", "remove", "caption_bn"])],
    ["relations", new Set(["type", "target"])],
    ["forms", new Set(["id", "text", "type", "features"])],
    [
        "pronunciations",
        new Set(["id", "ipa", "phonetic_bn", "region", "audio_file", "audio_remove", "new_audio"]),
    ],
    ["etymologies", new Set(["id", "text_bn", "text_en"])],
    ["sources", new Set(["source", "ref", "url", "note"])],
]);

function fieldPath(name: string): string[] | null {
    if (name.length > 128 || !/^[a-zA-Z_]+(?:\[(?:0|[1-9]\d{0,3})\]\[[a-z_]+\]){0,3}$/u.test(name))
        return null;
    const keys = name.split(/[[\]]/u).filter(Boolean);
    let parent = "";
    for (let i = 0; i < keys.length - 1; i += 2) {
        const list = keys[i] ?? "";
        if (list === "sources") {
            if (parent === "sources" || parent === "images") return null;
        } else if (parent === "") {
            if (!["senses", "forms", "pronunciations", "etymologies"].includes(list)) return null;
        } else if (parent !== "senses" || !["examples", "images", "relations"].includes(list))
            return null;
        parent = list;
    }
    const field = keys.at(-1) ?? "";
    if (
        ["senses", "examples", "relations", "forms", "pronunciations"].includes(parent) &&
        USAGE_FIELDS.some((k) => field === `usage_${k}`)
    )
        return keys;
    return FIELDS.get(parent)?.has(field) ? keys : null;
}

/** Refuse malformed field names before processing uploads or saving a partial form. */
export function validEditorForm(form: FormData): boolean {
    const seen = new Set<string>();
    for (const [name, value] of form.entries()) {
        if (seen.has(name) || !fieldPath(name)) return false;
        if (typeof value !== "string" && !/\[new_(audio|image)\]$/u.test(name)) return false;
        seen.add(name);
    }
    return true;
}

function parse(form: FormData): Tree {
    const root: Tree = Object.create(null);
    for (const [name, value] of form.entries()) {
        if (typeof value !== "string") continue;
        const keys = fieldPath(name);
        if (!keys) continue;
        let node = root;
        for (let i = 0; i < keys.length - 1; i += 2) {
            const list = keys[i] ?? "";
            const index = Number(keys[i + 1]);
            const rows: Node[] = Array.isArray(node[list]) ? node[list] : [];
            node[list] = rows;
            if (!Object.hasOwn(rows, index)) rows[index] = Object.create(null);
            node = rows[index] as Tree;
        }
        node[keys.at(-1) ?? ""] = value;
    }
    return root;
}

/** The objects of a list node, in index order, skipping gaps. */
function items(node: Node | undefined): Tree[] {
    if (!Array.isArray(node)) return [];
    return node.filter(
        (n): n is Tree => n !== undefined && typeof n === "object" && !Array.isArray(n),
    );
}

function text(node: Node | undefined): string {
    return typeof node === "string" ? cleanText(node.replace(/\r\n?/gu, "\n")) : "";
}

function optional(node: Node | undefined): string | null {
    const value = text(node);
    return value === "" ? null : value;
}

function lines(node: Node | undefined): string[] {
    return text(node)
        .split("\n")
        .map((l) => cleanText(l))
        .filter((l) => l !== "");
}

function commaList(node: Node | undefined): string[] {
    return text(node)
        .split(",")
        .map((l) => cleanText(l))
        .filter((l) => l !== "");
}

function citations(node: Node | undefined): Citation[] {
    return items(node).flatMap((t): Citation[] => {
        const source = text(t["source"]);
        if (source === "") return [];
        const c: Citation = { source };
        const ref = text(t["ref"]);
        const url = text(t["url"]);
        const note = text(t["note"]);
        if (ref !== "") c.ref = ref;
        if (url !== "") c.url = url;
        if (note !== "") c.note = note;
        return [c];
    });
}

/**
 * A sense's pictures from its form rows: `id` + `caption_bn` + `remove` for an item of the base,
 * `file` + `caption_bn` for a new one (its file was stored by the upload step). No rows at all
 * means the form does not deal with pictures, so the base's stay.
 */
function imagesOf(
    node: Node | undefined,
    base: readonly Image[],
    uploader: string | null,
): Image[] {
    if (!Array.isArray(node)) return structuredClone([...base]);
    return items(node).flatMap((r): Image[] => {
        if (text(r["remove"]) === "1") return [];
        const id = text(r["id"]);
        const caption = optional(r["caption_bn"]);
        if (id !== "") {
            const existing = base.find((im) => im.id === id);
            return existing === undefined
                ? []
                : [{ ...structuredClone(existing), caption_bn: caption }];
        }
        const file = text(r["file"]);
        return file === "" || uploader === null ? [] : [newImage(file, caption, uploader)];
    });
}

/**
 * A pronunciation's recording: the base's while the form still names its file, a new one when it
 * names another file (stored by the upload step), none when emptied or `audio_remove` is ticked.
 * A form without the field keeps the base's.
 */
function audioOf(t: Tree, base: Audio | null, uploader: string | null): Audio | null {
    if (t["audio_file"] === undefined) return structuredClone(base);
    const file = text(t["audio_file"]);
    if (file === "" || text(t["audio_remove"]) === "1") return null;
    if (base !== null && base.file === file) return structuredClone(base);
    return uploader === null ? null : newAudio(file, uploader);
}

/**
 * A meaning's relations from the simple layout's word lists (`rel_synonym`: words separated by
 * commas). A relation that was already there keeps its citations; a type with no list in the form
 * keeps the base's relations of that type.
 */
function relationsFromLists(t: Tree, base: readonly Relation[]): Relation[] {
    const targetKey = (r: Relation["target"]): string =>
        "lemma" in r ? `l:${r.lemma}` : `e:${r.entry}:${r.sense ?? ""}`;
    const out: Relation[] = [];
    for (const type of RELATION_TYPES) {
        const list = t[`rel_${type}`];
        if (list === undefined) {
            out.push(...structuredClone(base.filter((r) => r.type === type)));
            continue;
        }
        const seen = new Set<string>();
        for (const word of commaList(list)) {
            const target = relationTarget(word);
            const key = targetKey(target);
            if (seen.has(key)) continue;
            seen.add(key);
            const old = base.filter((r) => r.type === type && targetKey(r.target) === key);
            if (old.length) out.push(...structuredClone(old));
            else out.push({ type, target, sources: [] });
        }
    }
    return out;
}

function relationTarget(target: string): Relation["target"] {
    const sense = SENSE_TARGET.exec(target);
    if (sense?.[1] !== undefined) return { entry: sense[1], sense: target };
    if (ENTRY_TARGET.test(target)) return { entry: target };
    return { lemma: target };
}

/** A new item (no ID yet) whose text fields are all empty. */
function isBlankNew(id: string, values: readonly (string | null)[]): boolean {
    return id === "" && values.every((v) => v === null || v === "");
}
