import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AstroGlobal } from "astro";
import { can } from "../../../src/auth/permissions";
import type { User } from "../../../src/auth/users";
import { findRoot } from "../../../src/config/settings";
import { readSources } from "../../../src/db/sources";
import { attribute, editCitation, isWritingChanged } from "../../../src/edit/attribution";
import { entryFromForm, fieldOfPath, formFromEntry, validEditorForm } from "../../../src/edit/form";
import { currentVersion } from "../../../src/edit/history";
import {
    approveProposal,
    canSeeProposal,
    getProposal,
    isChanged,
    pendingProposalFor,
    saveProposal,
} from "../../../src/edit/proposals";
import { reviewRevision } from "../../../src/edit/revision";
import type { Proposal } from "../../../src/edit/types";
import { publishEdit } from "../../../src/edit/words";
import { knownLabels } from "../../../src/lists/terms";
import type { MediaProblem } from "../../../src/media/limits";
import { foreignFiles, receiveUploads } from "../../../src/media/uploads";
import type { LexicalEntry } from "../../../src/schema/entry";
import {
    EXAMPLE_ORIGINS,
    FORM_TYPES,
    PARTS_OF_SPEECH,
    RELATION_TYPES,
    SHOBDAYON_SOURCE_ID,
} from "../../../src/schema/vocab";
import {
    createSchemaValidators,
    type SchemaValidators,
} from "../../../src/validation/schema-validator";
import type { Finding } from "../../../src/validation/types";
import type { EntryDeps } from "../../../src/validation/validate";
import { field } from "./auth";
import { slugOf } from "./data";
import { DATA_DIR, db } from "./db";
import { sourceName, type TermChoice, termChoices } from "./names";
import { codeName, t } from "./text";

/**
 * What the editor page shows. `mode` says what saving does: publish at once, send for review,
 * or (a reviewer editing someone's proposal) approve it with the changes.
 */
export type EditorView = {
    entryId: string | null;
    /** The live word (or null for a new one). */
    live: LexicalEntry | null;
    /** The entry being edited, whose media and citations are kept: the proposal's, else `live`. */
    mediaBase: LexicalEntry | null;
    /** Why uploaded files were refused, by the field that held them (blocks saving). */
    mediaProblems: Map<string, MediaProblem>;
    /** The declaration box was ticked in the form being shown again. */
    declared: boolean;
    /** `simple` asks what a contributor knows and does the sourcing; `full` shows every field. */
    layout: Layout;
    /** The simple layout's "where is this from": a registry source ID and a page or link. */
    sourceChoice: string;
    sourceNote: string;
    fields: Map<string, string>;
    findings: Finding[];
    /** Text key of a notice to show above the form. */
    notice: string | null;
    summary: string;
    baseN: number;
    proposal: Proposal | null;
    revision: string;
    mode: "publish" | "propose" | "approve";
    /** The word changed since the proposal started (approve mode). */
    changed: boolean;
    canCheck: boolean;
    /** The "whole word is checked" box starts ticked. */
    checked: boolean;
    canNote: boolean;
    /** The word as the form describes it, when the contributor asked for a preview. */
    preview: LexicalEntry | null;
};

export type Layout = "simple" | "full";

/** Drop-down choices for the editor, named in the request's language, and the layout. */
export type EditorOptions = Record<
    "sources" | "quotable" | "pos" | "formTypes" | "relationTypes" | "origins",
    readonly { value: string; label: string }[]
> &
    Record<"labels" | "regions", readonly TermChoice[]> & { layout: Layout };

const VIEW_COOKIE = "editview";

let validators: SchemaValidators | undefined;

/** The compiled schemas, loaded once. */
export function schemaValidators(): SchemaValidators {
    validators ??= createSchemaValidators(join(findRoot(), "schema"));
    return validators;
}

/** What the validator needs: the schema, the registry from the database, and the media files. */
export function entryDeps(): EntryDeps {
    return {
        validators: schemaValidators(),
        sources: new Map(readSources(db()).map((s) => [s.id, s])),
        labels: knownLabels(db()),
        mediaExists: (kind, rel) =>
            existsSync(join(DATA_DIR, kind === "audio" ? "audio" : "images", rel)),
    };
}

/**
 * Runs the editor for an existing word (`live`) or a new one (null): shows the form, or saves it
 * and returns a redirect. `?proposal=<id>` opens a proposal instead: its author edits it, a
 * reviewer fixes and approves it.
 */
export async function runEditor(
    astro: AstroGlobal,
    user: User,
    entryId: string | null,
    live: LexicalEntry | null,
): Promise<EditorView | Response> {
    const view = newView(astro, user, entryId, live);
    const elsewhere = openProposal(astro, user, view);
    if (elsewhere !== null) return elsewhere;

    // Opened with "Fix" on the checking page, which `?check=<letter>` goes back to.
    const checking =
        view.canCheck && view.mode === "publish" ? astro.url.searchParams.get("check") : null;

    if (astro.request.method !== "POST") {
        fillFromSaved(view, checking);
        return view;
    }
    const posted = await astro.request.formData();
    if (!validEditorForm(posted)) return new Response(null, { status: 400 });
    const { form, entry } = await fillFromPosted(astro, user, view, posted);

    // A preview shows the word as it would look and saves nothing.
    const intent = field(form, "intent");
    if (intent === "preview") {
        view.preview = entry;
        return view;
    }
    // Switching layout keeps what was typed (it was read in the layout that posted it).
    if (intent === "view-simple" || intent === "view-full") {
        view.layout = intent === "view-simple" ? "simple" : "full";
        setViewCookie(astro, view.layout);
        return view;
    }

    // Files that were refused (or are not the person's) stop the save, not the preview.
    if (view.mediaProblems.size > 0) return view;

    // The simple layout has no source fields: new and changed items are credited here, to the
    // person's own writing (which needs their declaration) or to the source they named.
    let toSave = entry;
    if (view.layout === "simple" && view.mode !== "approve") {
        view.notice = sourceProblem(view, entry);
        if (view.notice !== null) return view;
        toSave = withCitations(view, entry, user);
    }

    let next: string | null;
    if (view.mode === "approve" && view.proposal !== null) {
        next = approve(user, view, view.proposal.id, toSave, form);
    } else if (view.mode === "publish") {
        next = publish(user, view, toSave, checking);
    } else {
        next = propose(user, view, toSave);
    }
    return next === null ? view : astro.redirect(next, 303);
}

/** The page for checking words one by one, for one first letter ("" is all). */
export function checkUrl(letter: string, params: Record<string, string> = {}): string {
    const query = new URLSearchParams(letter === "" ? params : { letter, ...params }).toString();
    return `/admin/review/check/${query === "" ? "" : `?${query}`}`;
}

/** Findings by form field name, for showing them next to their fields. */
export function findingsByField(findings: readonly Finding[]): Map<string, Finding[]> {
    const out = new Map<string, Finding[]>();
    for (const f of findings) {
        const name = fieldOfPath(f.path);
        out.set(name, [...(out.get(name) ?? []), f]);
    }
    return out;
}

/** A positive page number from the query string (1 when missing or bad). */
export function pageParam(url: URL): number {
    return Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
}

/** The positions of a repeating list in the form fields: `senses` → 0, 1, 2… */
export function indices(fields: ReadonlyMap<string, string>, list: string): number[] {
    const found = new Set<number>();
    for (const key of fields.keys()) {
        if (!key.startsWith(`${list}[`)) continue;
        const m = /^\[(\d+)\]/u.exec(key.slice(list.length));
        if (m?.[1] !== undefined) found.add(Number(m[1]));
    }
    return [...found].sort((a, b) => a - b);
}

/** The editor's drop-down choices, named in the current language. */
export function editorOptions(layout: Layout = "full"): EditorOptions {
    const named = (group: string, codes: readonly string[]) =>
        codes.map((c) => ({ value: c, label: codeName(group, c) }));
    return {
        sources: [
            { value: "", label: "–" },
            ...readSources(db()).map((s) => ({ value: s.id, label: sourceName(s.id) })),
        ],
        // "Where is this from" means the text was copied or adapted, so only sources that allow it.
        quotable: readSources(db())
            .filter((s) => s.redistribution === "allowed")
            .map((s) => ({ value: s.id, label: sourceName(s.id) })),
        pos: named("pos", PARTS_OF_SPEECH),
        formTypes: named("formTypes", FORM_TYPES),
        relationTypes: named("relationTypes", RELATION_TYPES),
        origins: named("exampleOrigins", EXAMPLE_ORIGINS),
        labels: termChoices("label"),
        regions: termChoices("region"),
        layout,
    };
}

/** Whether any finding belongs to a field under `prefix` (an item, or a list such as `forms`). */
export function hasErrors(errors: ReadonlyMap<string, unknown>, prefix: string): boolean {
    for (const key of errors.keys()) {
        if (key === prefix || key.startsWith(`${prefix}[`)) return true;
    }
    return false;
}

/** The label of each source named under `list` (`senses[0][sources]`, or `sources`), joined. */
export function sourcesLine(
    fields: ReadonlyMap<string, string>,
    list: string,
    sources: readonly { value: string; label: string }[],
): string {
    const names: string[] = [];
    for (const i of indices(fields, list)) {
        const value = fields.get(`${list}[${i}][source]`) ?? "";
        const label = sources.find((s) => s.value === value)?.label ?? value;
        if (label !== "" && label !== "–" && !names.includes(label)) names.push(label);
    }
    return names.join(", ");
}

/** The first `max` characters of `text` on one line, with an ellipsis when cut. */
export function clip(text: string, max: number): string {
    const line = text.replace(/\s+/gu, " ").trim();
    return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

// #region Steps of runEditor. Each one fills in the view.

/** The form's starting point: the live word, or an empty form, with nothing posted yet. */
function newView(
    astro: AstroGlobal,
    user: User,
    entryId: string | null,
    live: LexicalEntry | null,
): EditorView {
    const reviewer = can(user.role, "changes.review");
    return {
        entryId,
        live,
        mediaBase: live,
        mediaProblems: new Map(),
        declared: false,
        layout: layoutFor(astro, user, null),
        sourceChoice: SHOBDAYON_SOURCE_ID,
        sourceNote: "",
        fields: new Map(),
        findings: [],
        notice: null,
        summary: "",
        baseN: entryId === null ? 0 : currentVersion(db(), entryId),
        proposal: null,
        revision: "",
        mode: can(user.role, "changes.publish") ? "publish" : "propose",
        changed: false,
        canCheck: reviewer,
        checked: false,
        canNote: reviewer,
        preview: null,
    };
}

/**
 * Opens the proposal in `?proposal=<id>`, else the person's own pending one for this word. Returns
 * a response when the proposal cannot be edited here.
 */
function openProposal(astro: AstroGlobal, user: User, view: EditorView): Response | null {
    const id = Number.parseInt(astro.url.searchParams.get("proposal") ?? "", 10);
    if (Number.isInteger(id)) {
        const p = getProposal(db(), id);
        if (p === null || !canSeeProposal(user, p) || p.entryId !== view.entryId) {
            return new Response(null, { status: 404 });
        }
        const own = p.authorId === user.id;
        const open = p.status === "pending" || (own && p.status === "rejected");
        if (!open) return astro.redirect(`/proposals/${p.id}/`);
        view.proposal = p;
        view.mode = own ? "propose" : "approve";
        view.changed = isChanged(db(), p);
    } else if (view.entryId !== null && view.mode === "propose") {
        view.proposal = pendingProposalFor(db(), user.id, view.entryId);
    }
    if (view.proposal !== null) {
        view.revision = reviewRevision(view.proposal, view.baseN);
        view.mediaBase = view.proposal.entry;
        view.baseN = view.proposal.baseN ?? 0;
    }
    return null;
}

/** The form as first shown: the proposal, else the live word. */
function fillFromSaved(view: EditorView, checking: string | null): void {
    const shown = view.proposal?.entry ?? view.live;
    if (shown !== null) view.fields = formFromEntry(shown);
    view.summary = view.mode === "approve" ? "" : (view.proposal?.summary ?? "");
    if (view.proposal?.status === "rejected") view.notice = "editor.rejectedNotice";
    if (checking !== null) {
        view.checked = true;
        view.summary = t("review.quick.fixSummary");
    }
}

/** Reads the posted form, stores its uploads, and fills the view with what was typed. */
async function fillFromPosted(
    astro: AstroGlobal,
    user: User,
    view: EditorView,
    posted: FormData,
): Promise<{ form: FormData; entry: LexicalEntry }> {
    view.revision = field(posted, "revision");
    const { form, problems } = await receiveUploads(db(), DATA_DIR, user.id, posted);
    const entry = entryFromForm(form, view.live, { base: view.mediaBase, uploader: user.username });
    view.layout = layoutFor(astro, user, field(form, "view"));
    view.mediaProblems = problems;
    for (const f of foreignFiles(db(), user.id, entry, view.mediaBase)) {
        view.mediaProblems.set(f.field, "not-yours");
    }
    view.declared = field(form, "declaration") === "1" || field(form, "media_declaration") === "1";
    view.sourceChoice = field(form, "source_choice") || SHOBDAYON_SOURCE_ID;
    view.sourceNote = field(form, "source_note");
    view.fields = formFromEntry(entry);
    view.summary = field(form, "summary");
    view.baseN = Number.parseInt(field(form, "baseN"), 10) || 0;
    view.checked = field(form, "checked") === "1";
    return { form, entry };
}

/** Why the source named in the simple layout will not do (a text key), or null. */
function sourceProblem(view: EditorView, entry: LexicalEntry): string | null {
    if (!isWritingChanged(entry, view.mediaBase)) return null;
    const from = readSources(db()).find((s) => s.id === view.sourceChoice);
    if (from !== undefined && from.redistribution !== "allowed") return "editor.result.unquotable";
    if (view.sourceChoice === SHOBDAYON_SOURCE_ID && !view.declared) {
        return "editor.result.declaration";
    }
    return null;
}

/** The entry with new and changed items cited to the source named in the simple layout. */
function withCitations(view: EditorView, entry: LexicalEntry, user: User): LexicalEntry {
    const edit = { source: view.sourceChoice, text: view.sourceNote };
    return attribute(
        entry,
        view.mediaBase,
        editCitation(edit, user.username, "added"),
        editCitation(edit, user.username, "edited"),
    );
}

/**
 * Approves a proposal with the reviewer's changes. Like `publish` and `propose`, returns the page
 * to go to, or null when nothing was saved and the view says why.
 */
function approve(
    user: User,
    view: EditorView,
    proposalId: number,
    entry: LexicalEntry,
    form: FormData,
): string | null {
    const opts = {
        entry,
        revision: view.revision,
        note: field(form, "note") || null,
        checked: view.checked,
        confirmChanged: field(form, "confirmChanged") === "1",
    };
    const r = approveProposal(db(), user, proposalId, opts, entryDeps());
    if (r.ok) return `/word/${slugOf(r.entryId)}/history/${r.n}/`;
    if (r.reason === "invalid") view.findings = r.findings ?? [];
    else view.notice = `editor.result.${r.reason}`;
    return null;
}

function publish(
    user: User,
    view: EditorView,
    entry: LexicalEntry,
    checking: string | null,
): string | null {
    const r = publishEdit(db(), entryDeps(), user, {
        entryId: view.entryId,
        baseN: view.baseN,
        entry,
        summary: view.summary,
        checked: view.checked,
    });
    if (r.ok) {
        const slug = slugOf(r.entryId);
        return checking === null ? `/word/${slug}/` : checkUrl(checking, { done: slug });
    }
    if ("findings" in r) view.findings = r.findings;
    else view.notice = `editor.result.${r.reason}`;
    return null;
}

function propose(user: User, view: EditorView, entry: LexicalEntry): string | null {
    const input: Parameters<typeof saveProposal>[3] = {
        entryId: view.entryId,
        baseN: view.baseN,
        entry,
        summary: view.summary,
        revision: view.revision,
    };
    if (view.proposal !== null) input.proposalId = view.proposal.id;
    const r = saveProposal(db(), entryDeps(), user, input);
    if (r.ok) return `/proposals/${r.proposal.id}/`;
    if ("findings" in r) view.findings = r.findings;
    else view.notice = `editor.result.${r.refusal}`;
    return null;
}

// #endregion

/**
 * The layout for this request: what the form posted, else `?view=` (which is remembered), else the
 * remembered choice, else by role: reviewers start with every field, everyone else simple.
 */
function layoutFor(astro: AstroGlobal, user: User, posted: string | null): Layout {
    if (posted === "simple" || posted === "full") return posted;
    const asked = astro.url.searchParams.get("view");
    if (asked === "simple" || asked === "full") {
        setViewCookie(astro, asked);
        return asked;
    }
    const kept = astro.cookies.get(VIEW_COOKIE)?.value;
    if (kept === "simple" || kept === "full") return kept;
    return can(user.role, "changes.review") ? "full" : "simple";
}

function setViewCookie(astro: AstroGlobal, layout: Layout): void {
    astro.cookies.set(VIEW_COOKIE, layout, {
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
        sameSite: "lax",
    });
}
