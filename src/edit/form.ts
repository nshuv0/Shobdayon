import type {
    Citation,
    Etymology,
    Example,
    Form,
    LexicalEntry,
    Pronunciation,
    Relation,
    Sense,
} from "../schema/entry";
import { cleanText } from "./history";
import { NEW_ENTRY_ID } from "./proposals";

// The editor form names fields with bracketed paths: `lemma`, `senses[0][definition_bn]`,
// `senses[0][examples][1][sources][0][ref]`. Indices are positions in the form and give the
// order; `[id]` is a hidden field, empty for new items. Lists of words are one field: English
// glosses one per line, labels and form features comma-separated. A relation's `[target]` is an
// entry or sense ID, or else a lemma.

/** A parsed form: nested objects and arrays of strings. */
type Tree = { [key: string]: Node };
type Node = string | Tree | Node[];

const SENSE_TARGET = /^(bn:\d+):s\d+$/u;
const ENTRY_TARGET = /^bn:\d+$/u;

/**
 * Builds an entry from the editor form. Not validated: run `checkEntryValue` on the result.
 * Keeps from `base` what the form does not edit: the ID (the new-word placeholder when there is
 * no base), `review`, `extensions`, each pronunciation's audio and each sense's images by ID.
 * Text is trimmed and NFC (ZWJ and ZWNJ kept); blank optional text becomes null; new items left
 * entirely blank and citation rows with no source are dropped.
 */
export function entryFromForm(form: FormData, base: LexicalEntry | null): LexicalEntry {
    const tree = parse(form);
    const baseSenses = new Map((base?.senses ?? []).map((s) => [s.id, s]));
    const baseProns = new Map((base?.pronunciations ?? []).map((p) => [p.id, p]));

    const senses = items(tree["senses"]).flatMap((t): Sense[] => {
        const id = text(t["id"]);
        const sense: Sense = {
            id,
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
                    origin: text(x["origin"]) as Example["origin"],
                    sources: citations(x["sources"]),
                };
                return isBlankNew(ex.id, [ex.text_bn, ex.translation_en]) ? [] : [ex];
            }),
            relations: items(t["relations"]).flatMap((r): Relation[] => {
                const target = text(r["target"]);
                if (target === "") return [];
                return [
                    {
                        type: text(r["type"]) as Relation["type"],
                        target: relationTarget(target),
                        sources: citations(r["sources"]),
                    },
                ];
            }),
            images: structuredClone(baseSenses.get(id)?.images ?? []),
            sources: citations(t["sources"]),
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
            features: commaList(t["features"]),
            sources: citations(t["sources"]),
        };
        return isBlankNew(f.id, [f.text]) ? [] : [f];
    });

    const pronunciations = items(tree["pronunciations"]).flatMap((t): Pronunciation[] => {
        const id = text(t["id"]);
        const p: Pronunciation = {
            id,
            ipa: optional(t["ipa"]),
            phonetic_bn: optional(t["phonetic_bn"]),
            region: optional(t["region"]),
            audio: structuredClone(baseProns.get(id)?.audio ?? null),
            sources: citations(t["sources"]),
        };
        return isBlankNew(id, [p.ipa, p.phonetic_bn]) ? [] : [p];
    });

    const etymologies = items(tree["etymologies"]).flatMap((t): Etymology[] => {
        const y: Etymology = {
            id: text(t["id"]),
            text_bn: optional(t["text_bn"]),
            text_en: optional(t["text_en"]),
            sources: citations(t["sources"]),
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
        sources: citations(tree["sources"]),
        review: structuredClone(base?.review ?? { status: "draft" }),
    };
    const homograph = text(tree["homograph"]);
    if (homograph !== "") entry.homograph = /^\d+$/u.test(homograph) ? Number(homograph) : NaN;
    if (base?.extensions !== undefined) entry.extensions = structuredClone(base.extensions);
    const note = text(tree["editorial_note"]);
    if (note !== "") entry.editorial_note = note;
    return entry;
}

/** The form fields that show `entry` in the editor: the inverse of {@link entryFromForm}. */
export function formFromEntry(entry: LexicalEntry): Map<string, string> {
    const out = new Map<string, string>();
    const set = (name: string, value: string | number | null | undefined): void => {
        out.set(name, value === null || value === undefined ? "" : String(value));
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
        set(`${p}[part_of_speech]`, String(s.part_of_speech));
        set(`${p}[definition_bn]`, s.definition_bn);
        set(`${p}[definition_en]`, s.definition_en);
        set(`${p}[glosses_en]`, s.glosses_en.join("\n"));
        set(`${p}[labels]`, s.labels.join(", "));
        s.examples.forEach((e, j) => {
            const q = `${p}[examples][${j}]`;
            set(`${q}[id]`, e.id);
            set(`${q}[text_bn]`, e.text_bn);
            set(`${q}[translation_en]`, e.translation_en);
            set(`${q}[origin]`, String(e.origin));
            cite(q, e.sources);
        });
        s.relations.forEach((r, j) => {
            const q = `${p}[relations][${j}]`;
            set(`${q}[type]`, String(r.type));
            set(
                `${q}[target]`,
                "lemma" in r.target ? r.target.lemma : (r.target.sense ?? r.target.entry),
            );
            cite(q, r.sources);
        });
        cite(p, s.sources);
    });
    entry.forms.forEach((f, i) => {
        const p = `forms[${i}]`;
        set(`${p}[id]`, f.id);
        set(`${p}[text]`, f.text);
        set(`${p}[type]`, String(f.type));
        set(`${p}[features]`, f.features.join(", "));
        cite(p, f.sources);
    });
    entry.pronunciations.forEach((pr, i) => {
        const p = `pronunciations[${i}]`;
        set(`${p}[id]`, pr.id);
        set(`${p}[ipa]`, pr.ipa);
        set(`${p}[phonetic_bn]`, pr.phonetic_bn);
        set(`${p}[region]`, pr.region);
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

/** Reads bracketed names into a tree; numeric segments become array positions. */
function parse(form: FormData): Tree {
    const root: Tree = {};
    for (const [name, value] of form.entries()) {
        if (typeof value !== "string") continue;
        const keys = [...name.matchAll(/^([^[\]]+)|\[([^[\]]*)\]/gu)].map(
            (m) => m[1] ?? m[2] ?? "",
        );
        if (keys.join("") === "") continue;
        let node: Tree | Node[] = root;
        keys.forEach((key, i) => {
            const last = i === keys.length - 1;
            const index = /^\d+$/u.test(key) ? Number(key) : null;
            const container = node as Record<string | number, Node>;
            const slot = index ?? key;
            if (last) {
                container[slot] = value;
                return;
            }
            const nextIsIndex = /^\d+$/u.test(keys[i + 1] ?? "");
            const existing = container[slot];
            if (existing === undefined || typeof existing === "string") {
                container[slot] = nextIsIndex ? [] : {};
            }
            node = container[slot] as Tree | Node[];
        });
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
