import type {
    Citation,
    Etymology,
    Form,
    LexicalEntry,
    Pronunciation,
    Sense,
    Usage,
} from "../schema/entry";
import type { Source } from "../schema/source";
import { COMPATIBLE_IMAGE_LICENSES, SHOBDAYON_SOURCE_ID, USAGE_LABELS } from "../schema/vocab";
import { escapePointerSegment } from "../text/json-pointer";
import { findInvalidChars, findSuspicious, hasBengaliChar, isNfc } from "../text/unicode";
import { walkTextFields } from "./text-fields";
import { FINDING_SEVERITY, type Finding, type FindingCode } from "./types";

export type EntryContext = {
    file: string;
    sources: ReadonlyMap<string, Source>;
    mediaExists: (kind: "audio" | "image", relPath: string) => boolean;
    /** Usage labels in use: the built-in ones when not given. */
    labels?: ReadonlySet<string>;
};

/** Shared state for one `checkEntry` run. */
type Checker = {
    entry: LexicalEntry;
    ctx: EntryContext;
    add: (code: FindingCode, path: string, message: string) => void;
};

const MEDIA = {
    audio: { label: "Audio", dir: "audio", extensions: [".opus", ".ogg"] },
    image: { label: "Image", dir: "images", extensions: [".jpg", ".jpeg", ".png", ".webp"] },
} as const;

/** Rules for one schema-valid entry. Pure: the only IO goes through `ctx.mediaExists`. */
export function checkEntry(entry: LexicalEntry, ctx: EntryContext): Finding[] {
    const findings: Finding[] = [];
    const c: Checker = {
        entry,
        ctx,
        add: (code, path, message) => {
            findings.push({
                code,
                severity: FINDING_SEVERITY[code],
                file: ctx.file,
                entry_id: entry.id,
                path,
                message,
            });
        },
    };

    checkEntryLevel(c);
    checkUsages(c);
    for (const [i, sense] of entry.senses.entries()) checkSense(c, sense, `/senses/${i}`);
    for (const [i, form] of entry.forms.entries()) checkForm(c, form, `/forms/${i}`);
    for (const [i, pron] of entry.pronunciations.entries()) {
        checkPronunciation(c, pron, `/pronunciations/${i}`);
    }
    for (const [i, ety] of entry.etymologies.entries()) {
        checkEtymology(c, ety, `/etymologies/${i}`);
    }
    checkText(c);
    return findings;
}

// #region Entry parts

/** Usage links point inside the word, so removing a meaning or form must not leave one behind. */
function checkUsages(c: Checker): void {
    const { senses, forms, pronunciations } = c.entry;
    for (const [i, s] of senses.entries()) {
        checkUsage(c, s, `/senses/${i}`, "sense");
        for (const [j, e] of s.examples.entries()) {
            checkUsage(c, e, `/senses/${i}/examples/${j}`, "example", s.id);
        }
        for (const [j, r] of s.relations.entries()) {
            checkUsage(c, r, `/senses/${i}/relations/${j}`, "relation");
        }
    }
    for (const [i, f] of forms.entries()) checkUsage(c, f, `/forms/${i}`, "form");
    for (const [i, p] of pronunciations.entries()) {
        checkUsage(c, p, `/pronunciations/${i}`, "pronunciation");
    }
}

function checkUsage(
    c: Checker,
    item: { usage?: Usage; sources: Citation[] },
    path: string,
    kind: "sense" | "example" | "relation" | "form" | "pronunciation",
    parentSense?: string,
): void {
    const { usage } = item;
    if (usage === undefined) return;
    const { senses, forms } = c.entry;
    if (usage.sense_id !== undefined) {
        const allowed = kind === "form" || kind === "pronunciation";
        if (!allowed || !senses.some((s) => s.id === usage.sense_id)) {
            c.add(
                "schema",
                `${path}/usage/sense_id`,
                "Only a form or pronunciation can name a meaning, and it must be one of this word.",
            );
        }
    }
    if (usage.form_id !== undefined) {
        const form = forms.find((f) => f.id === usage.form_id);
        const allowed = kind === "example" || kind === "pronunciation";
        const sense = parentSense ?? usage.sense_id;
        const formSense = form?.usage?.sense_id;
        const otherSense = sense !== undefined && formSense !== undefined && formSense !== sense;
        if (!allowed || form === undefined || otherSense) {
            c.add(
                "schema",
                `${path}/usage/form_id`,
                "Only an example or pronunciation can name a form, and it must belong to this word and meaning.",
            );
        }
    }
    if (usage.example_bn !== undefined && kind !== "form" && kind !== "relation") {
        c.add(
            "schema",
            `${path}/usage/example_bn`,
            "Only forms and related words take an inline example.",
        );
    }
    if (
        usage.evidence === "published" &&
        !item.sources.some(
            (s) =>
                s.source !== SHOBDAYON_SOURCE_ID &&
                c.ctx.sources.get(s.source)?.redistribution === "allowed",
        )
    ) {
        c.add(
            "missing-provenance",
            `${path}/sources`,
            "Published usage needs its own source licensed for reuse.",
        );
    }
}

function checkEntryLevel(c: Checker): void {
    const { entry, ctx } = c;
    checkCitations(c, entry.sources, "/sources");
    for (const key of Object.keys(entry.extensions ?? {})) {
        const source = ctx.sources.get(key);
        const path = `/extensions/${escapePointerSegment(key)}`;
        if (source === undefined) {
            c.add("unknown-source", path, `Extensions key "${key}" is not in the source registry.`);
        } else if (source.redistribution !== "allowed") {
            c.add(
                "restricted-source",
                path,
                `Extensions block for source "${key}" holds data whose redistribution is "${source.redistribution}".`,
            );
        }
    }

    if (entry.senses.length === 0 && entry.review.status !== "draft") {
        c.add(
            "no-senses",
            "/senses",
            `Entry has no senses but its review status is "${entry.review.status}".`,
        );
    }

    if (!hasBengaliChar(entry.lemma)) {
        c.add("lemma-script", "/lemma", "Lemma contains no Bengali character (U+0980-U+09FF).");
    }

    const { review } = entry;
    if (
        (review.status === "approved" || review.status === "rejected") &&
        (review.reviewed_by === undefined || review.reviewed_at === undefined)
    ) {
        c.add(
            "review-incomplete",
            "/review",
            `Review status "${review.status}" needs both "reviewed_by" and "reviewed_at".`,
        );
    }
}

function checkSense(c: Checker, sense: Sense, sp: string): void {
    const entryCited = c.entry.sources.length > 0;
    checkScope(c, sense.id, `${c.entry.id}:`, `${sp}/id`, "Sense");
    checkCitations(c, sense.sources, `${sp}/sources`);
    requireProvenance(c, sense.sources, entryCited, sp, "Sense");

    if (
        isBlank(sense.definition_bn) &&
        isBlank(sense.definition_en) &&
        sense.glosses_en.length === 0
    ) {
        c.add("empty-meaning", sp, "Sense has no definition and no English glosses.");
    }

    for (const [li, label] of sense.labels.entries()) {
        if (!(c.ctx.labels ?? USAGE_LABELS).has(label)) {
            c.add(
                "unknown-label",
                `${sp}/labels/${li}`,
                `Label "${label}" is not in the controlled label list.`,
            );
        }
    }

    const senseCited = sense.sources.length > 0 || entryCited;

    for (const [ei, ex] of sense.examples.entries()) {
        const ep = `${sp}/examples/${ei}`;
        checkScope(c, ex.id, `${sense.id}:`, `${ep}/id`, "Example");
        checkCitations(c, ex.sources, `${ep}/sources`);
        requireProvenance(c, ex.sources, senseCited, ep, "Example");
        // Quoted text is data taken from the source, so its licence must allow reuse.
        if (
            (ex.origin === "quoted" || ex.origin === "adapted") &&
            !ex.sources.some(
                (s) =>
                    s.source !== SHOBDAYON_SOURCE_ID &&
                    c.ctx.sources.get(s.source)?.redistribution === "allowed",
            )
        ) {
            c.add(
                "example-citation",
                ep,
                `${ex.origin === "quoted" ? "Quoted" : "Adapted"} example needs its own citation to a source other than "${SHOBDAYON_SOURCE_ID}" whose licence allows reuse.`,
            );
        }
    }

    for (const [ri, rel] of sense.relations.entries()) {
        const rp = `${sp}/relations/${ri}`;
        checkCitations(c, rel.sources, `${rp}/sources`);
        requireProvenance(c, rel.sources, senseCited, rp, "Relation");
    }

    for (const [ii, img] of sense.images.entries()) {
        const ip = `${sp}/images/${ii}`;
        checkScope(c, img.id, `${sense.id}:`, `${ip}/id`, "Image");
        checkCitations(c, img.sources, `${ip}/sources`);
        requireOwnSources(
            c,
            img.sources,
            `${ip}/sources`,
            "Image needs its own citation; images do not inherit provenance.",
        );
        checkMediaFile(c, "image", img.file, `${ip}/file`);
        const spdx = img.license.spdx;
        if (spdx === null || !COMPATIBLE_IMAGE_LICENSES.has(spdx)) {
            c.add(
                "image-license",
                `${ip}/license/spdx`,
                spdx === null
                    ? "Image licence has no SPDX identifier, so it cannot be checked against the compatible-licence list."
                    : `Image licence "${spdx}" is not on the compatible-licence list.`,
            );
        }
    }
}

function checkForm(c: Checker, form: Form, fp: string): void {
    checkScope(c, form.id, `${c.entry.id}:`, `${fp}/id`, "Form");
    checkCitations(c, form.sources, `${fp}/sources`);
    requireProvenance(c, form.sources, c.entry.sources.length > 0, fp, "Form");
}

function checkPronunciation(c: Checker, pron: Pronunciation, pp: string): void {
    checkScope(c, pron.id, `${c.entry.id}:`, `${pp}/id`, "Pronunciation");
    checkCitations(c, pron.sources, `${pp}/sources`);
    requireProvenance(c, pron.sources, c.entry.sources.length > 0, pp, "Pronunciation");
    if (pron.ipa === null && pron.phonetic_bn === null && pron.audio === null) {
        c.add("schema", pp, 'Pronunciation needs at least one of "ipa", "phonetic_bn" or "audio".');
    }
    if (pron.audio !== null) {
        const ap = `${pp}/audio`;
        checkCitations(c, pron.audio.sources, `${ap}/sources`);
        requireOwnSources(
            c,
            pron.audio.sources,
            `${ap}/sources`,
            "Audio needs its own citation; audio does not inherit provenance.",
        );
        checkMediaFile(c, "audio", pron.audio.file, `${ap}/file`);
    }
}

function checkEtymology(c: Checker, ety: Etymology, yp: string): void {
    checkScope(c, ety.id, `${c.entry.id}:`, `${yp}/id`, "Etymology");
    checkCitations(c, ety.sources, `${yp}/sources`);
    // Owner decision 2026-12-05: like audio and images, etymologies never inherit provenance.
    requireOwnSources(
        c,
        ety.sources,
        `${yp}/sources`,
        "Etymology needs its own citation; etymologies do not inherit provenance.",
    );
    if (ety.text_bn === null && ety.text_en === null) {
        c.add("schema", yp, 'Etymology needs at least one of "text_bn" or "text_en".');
    }
}

/** Unicode checks over every text field except `$schema` and `extensions`. */
function checkText(c: Checker): void {
    for (const field of walkTextFields(c.entry)) {
        const invalid = findInvalidChars(field.value, { allowNewline: field.multiline });
        if (invalid.length > 0) {
            const kinds = [...new Set(invalid.map((x) => x.kind))].join(", ");
            c.add("unicode-invalid", field.path, `Text contains invalid characters (${kinds}).`);
        }
        if (!isNfc(field.value)) {
            c.add("not-nfc", field.path, "Text is not in Unicode NFC form.");
        }
        const suspicious = findSuspicious(field.value);
        if (suspicious.length > 0) {
            const kinds = [...new Set(suspicious.map((x) => x.kind))].join(", ");
            c.add(
                "unicode-suspicious",
                field.path,
                `Text contains suspicious characters (${kinds}).`,
            );
        }
    }
}

// #endregion

// #region Shared checks

function checkCitations(c: Checker, citations: readonly Citation[], base: string): void {
    for (const [i, cit] of citations.entries()) {
        const source = c.ctx.sources.get(cit.source);
        if (source === undefined) {
            c.add(
                "unknown-source",
                `${base}/${i}/source`,
                `Citation refers to source "${cit.source}", which is not in the source registry.`,
            );
        } else if (source.redistribution !== "allowed") {
            c.add(
                "restricted-source",
                `${base}/${i}/source`,
                `Citation refers to source "${cit.source}", whose redistribution is "${source.redistribution}".`,
            );
        }
    }
}

function checkScope(c: Checker, id: string, prefix: string, path: string, what: string): void {
    if (!id.startsWith(prefix)) {
        c.add("child-id-scope", path, `${what} ID "${id}" must start with "${prefix}".`);
    }
}

/** Own citations, or one inherited from the parent sense or entry. */
function requireProvenance(
    c: Checker,
    own: readonly Citation[],
    inherited: boolean,
    path: string,
    what: string,
): void {
    if (own.length === 0 && !inherited) {
        c.add(
            "missing-provenance",
            path,
            `${what} has no citation of its own and no ancestor has one. Add "sources" (original content cites "${SHOBDAYON_SOURCE_ID}").`,
        );
    }
}

/** For items that never inherit provenance: audio, images, etymologies. */
function requireOwnSources(
    c: Checker,
    sources: readonly Citation[],
    path: string,
    message: string,
): void {
    if (sources.length === 0) {
        c.add("missing-provenance", path, message);
    }
}

function checkMediaFile(c: Checker, kind: "audio" | "image", file: string, path: string): void {
    const { label, dir, extensions } = MEDIA[kind];
    const problem = mediaPathProblem(file, extensions);
    if (problem !== null) {
        c.add(`${kind}-path`, path, `${label} path "${file}" ${problem}.`);
    } else if (!c.ctx.mediaExists(kind, file)) {
        c.add(`${kind}-missing`, path, `${label} file "${file}" was not found under data/${dir}/.`);
    }
}

/** Why a media path is unacceptable, or null if it is fine. */
function mediaPathProblem(file: string, extensions: readonly string[]): string | null {
    if (file.startsWith("/")) return "is absolute";
    if (file.includes("\\")) return "contains a backslash";
    if (file.split("/").includes("..")) return 'contains a ".." segment';
    const lower = file.toLowerCase();
    if (!extensions.some((ext) => lower.endsWith(ext))) {
        return `must end in ${extensions.join(", ")}`;
    }
    return null;
}

function isBlank(s: string | null | undefined): boolean {
    return s === null || s === undefined || s.trim().length === 0;
}

// #endregion
