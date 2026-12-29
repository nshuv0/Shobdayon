import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AstroGlobal } from "astro";
import { can } from "../../../src/auth/permissions";
import type { User } from "../../../src/auth/users";
import { findRoot } from "../../../src/config/settings";
import { readSources } from "../../../src/db/sources";
import { attribute, editCitation } from "../../../src/edit/attribution";
import { entryFromForm, fieldOfPath, formFromEntry } from "../../../src/edit/form";
import { currentVersion, storedJson } from "../../../src/edit/history";
import {
    approveProposal,
    canSeeProposal,
    getProposal,
    isChanged,
    pendingProposalFor,
    saveProposal,
} from "../../../src/edit/proposals";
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
    /** The entry the form's pictures and recordings refer to: the proposal's, else the live word. */
    mediaBase: LexicalEntry | null;
    /** Why uploaded files were refused, by the field that held them (blocks saving). */
    mediaProblems: Map<string, MediaProblem>;
    /** The declaration box was ticked in the form being shown again. */
    declared: boolean;
    /** `simple` asks for what a contributor knows and does the sourcing; `full` shows every field. */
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
    const conn = db();
    const reviewer = can(user.role, "changes.review");
    const view: EditorView = {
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
        baseN: entryId === null ? 0 : currentVersion(conn, entryId),
        proposal: null,
        mode: can(user.role, "changes.publish") ? "publish" : "propose",
        changed: false,
        canCheck: reviewer,
        checked: false,
        canNote: reviewer,
        preview: null,
    };
    const pid = Number.parseInt(astro.url.searchParams.get("proposal") ?? "", 10);
    if (Number.isInteger(pid)) {
        const p = getProposal(conn, pid);
        if (p === null || !canSeeProposal(user, p) || p.entryId !== entryId) {
            return new Response(null, { status: 404 });
        }
        const own = p.authorId === user.id;
        const open = p.status === "pending" || (own && p.status === "rejected");
        if (!open) return astro.redirect(`/proposals/${p.id}/`);
        view.proposal = p;
        view.mediaBase = p.entry;
        view.mode = own ? "propose" : "approve";
        view.baseN = p.baseN ?? 0;
        view.changed = isChanged(conn, p);
    } else if (entryId !== null && view.mode === "propose") {
        view.proposal = pendingProposalFor(conn, user.id, entryId);
        if (view.proposal !== null) {
            view.baseN = view.proposal.baseN ?? 0;
            view.mediaBase = view.proposal.entry;
        }
    }

    // Opened with "Fix" on the checking page, which `?check=<letter>` goes back to.
    const checking =
        reviewer && view.mode === "publish" ? astro.url.searchParams.get("check") : null;

    if (astro.request.method !== "POST") {
        const shown = view.proposal?.entry ?? live;
        if (shown !== null) view.fields = formFromEntry(shown);
        view.summary = view.mode === "approve" ? "" : (view.proposal?.summary ?? "");
        if (view.proposal?.status === "rejected") view.notice = "editor.rejectedNotice";
        if (checking !== null) {
            view.checked = true;
            view.summary = t("review.quick.fixSummary");
        }
        return view;
    }

    const received = await receiveUploads(conn, DATA_DIR, user.id, await astro.request.formData());
    const form = received.form;
    view.layout = layoutFor(astro, user, field(form, "view"));
    const entry = entryFromForm(form, live, { base: view.mediaBase, uploader: user.username });
    view.mediaProblems = received.problems;
    view.declared = field(form, "declaration") === "1" || field(form, "media_declaration") === "1";
    view.sourceChoice = field(form, "source_choice") || SHOBDAYON_SOURCE_ID;
    view.sourceNote = field(form, "source_note");
    for (const f of foreignFiles(conn, user.id, entry, view.mediaBase)) {
        view.mediaProblems.set(f.field, "not-yours");
    }
    view.fields = formFromEntry(entry);
    view.summary = field(form, "summary");
    view.baseN = Number.parseInt(field(form, "baseN"), 10) || 0;
    const checked = field(form, "checked") === "1";
    view.checked = checked;
    const deps = entryDeps();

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
        const edit = { source: view.sourceChoice, text: view.sourceNote };
        toSave = attribute(
            entry,
            view.mediaBase,
            editCitation(edit, user.username, "added"),
            editCitation(edit, user.username, "edited"),
        );
        // The homograph number is filing, not writing: changing only it needs no declaration.
        const written = (e: LexicalEntry): string => storedJson({ ...e, homograph: 1 });
        const changed = view.mediaBase === null || written(entry) !== written(view.mediaBase);
        const from = readSources(db()).find((s) => s.id === view.sourceChoice);
        if (changed && from !== undefined && from.redistribution !== "allowed") {
            view.notice = "editor.result.unquotable";
            return view;
        }
        if (changed && view.sourceChoice === SHOBDAYON_SOURCE_ID && !view.declared) {
            view.notice = "editor.result.declaration";
            return view;
        }
    }

    if (view.mode === "approve" && view.proposal !== null) {
        const r = approveProposal(
            conn,
            user,
            view.proposal.id,
            {
                entry,
                note: field(form, "note") || null,
                checked,
                confirmChanged: field(form, "confirmChanged") === "1",
            },
            deps,
        );
        if (r.ok) return astro.redirect(`/word/${slugOf(r.entryId)}/history/${r.n}/`, 303);
        if (r.reason === "invalid") view.findings = r.findings ?? [];
        else view.notice = `editor.result.${r.reason}`;
        return view;
    }
    if (view.mode === "publish") {
        const r = publishEdit(conn, deps, user, {
            entryId,
            baseN: view.baseN,
            entry: toSave,
            summary: view.summary,
            checked,
        });
        if (r.ok) {
            const slug = slugOf(r.entryId);
            const next = checking === null ? `/word/${slug}/` : checkUrl(checking, { done: slug });
            return astro.redirect(next, 303);
        }
        if ("findings" in r) view.findings = r.findings;
        else view.notice = `editor.result.${r.reason}`;
        return view;
    }
    const input: Parameters<typeof saveProposal>[3] = {
        entryId,
        baseN: view.baseN,
        entry: toSave,
        summary: view.summary,
    };
    if (view.proposal !== null) input.proposalId = view.proposal.id;
    const r = saveProposal(conn, deps, user, input);
    if (r.ok) return astro.redirect(`/proposals/${r.proposal.id}/`, 303);
    if ("findings" in r) view.findings = r.findings;
    else view.notice = `editor.result.${r.refusal}`;
    return view;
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
