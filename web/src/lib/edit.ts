import { existsSync } from "node:fs";
import { join } from "node:path";
import type { AstroGlobal } from "astro";
import { can } from "../../../src/auth/permissions";
import type { User } from "../../../src/auth/users";
import { findRoot } from "../../../src/config/settings";
import { readSources } from "../../../src/db/sources";
import { entryFromForm, fieldOfPath, formFromEntry } from "../../../src/edit/form";
import { currentVersion } from "../../../src/edit/history";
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
import type { LexicalEntry } from "../../../src/schema/entry";
import {
    EXAMPLE_ORIGINS,
    FORM_TYPES,
    PARTS_OF_SPEECH,
    RELATION_TYPES,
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
import { codeName } from "./text";

/**
 * What the editor page shows. `mode` says what saving does: publish at once, send for review,
 * or (a reviewer editing someone's proposal) approve it with the changes.
 */
export type EditorView = {
    entryId: string | null;
    /** The live word (or null for a new one): audio and images are shown from it. */
    live: LexicalEntry | null;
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
    canNote: boolean;
    /** The word as the form describes it, when the contributor asked for a preview. */
    preview: LexicalEntry | null;
};

/** Drop-down choices for the editor, named in the request's language. */
export type EditorOptions = Record<
    "sources" | "pos" | "formTypes" | "relationTypes" | "origins",
    readonly { value: string; label: string }[]
>;

let validators: SchemaValidators | undefined;

/** What the validator needs: the schema, the registry from the database, and the media files. */
export function entryDeps(): EntryDeps {
    validators ??= createSchemaValidators(join(findRoot(), "schema"));
    return {
        validators,
        sources: new Map(readSources(db()).map((s) => [s.id, s])),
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
        fields: new Map(),
        findings: [],
        notice: null,
        summary: "",
        baseN: entryId === null ? 0 : currentVersion(conn, entryId),
        proposal: null,
        mode: can(user.role, "changes.publish") ? "publish" : "propose",
        changed: false,
        canCheck: reviewer,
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
        view.mode = own ? "propose" : "approve";
        view.baseN = p.baseN ?? 0;
        view.changed = isChanged(conn, p);
    } else if (entryId !== null && view.mode === "propose") {
        view.proposal = pendingProposalFor(conn, user.id, entryId);
        if (view.proposal !== null) view.baseN = view.proposal.baseN ?? 0;
    }

    if (astro.request.method !== "POST") {
        const shown = view.proposal?.entry ?? live;
        if (shown !== null) view.fields = formFromEntry(shown);
        view.summary = view.mode === "approve" ? "" : (view.proposal?.summary ?? "");
        if (view.proposal?.status === "rejected") view.notice = "editor.rejectedNotice";
        return view;
    }

    const form = await astro.request.formData();
    const entry = entryFromForm(form, live);
    view.fields = formFromEntry(entry);
    view.summary = field(form, "summary");
    view.baseN = Number.parseInt(field(form, "baseN"), 10) || 0;
    const checked = field(form, "checked") === "1";
    const deps = entryDeps();

    // A preview shows the word as it would look and saves nothing.
    if (field(form, "intent") === "preview") {
        view.preview = entry;
        return view;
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
            entry,
            summary: view.summary,
            checked,
        });
        if (r.ok) return astro.redirect(`/word/${slugOf(r.entryId)}/`, 303);
        if ("findings" in r) view.findings = r.findings;
        else view.notice = `editor.result.${r.reason}`;
        return view;
    }
    const input: Parameters<typeof saveProposal>[3] = {
        entryId,
        baseN: view.baseN,
        entry,
        summary: view.summary,
    };
    if (view.proposal !== null) input.proposalId = view.proposal.id;
    const r = saveProposal(conn, deps, user, input);
    if (r.ok) return astro.redirect(`/proposals/${r.proposal.id}/`, 303);
    if ("findings" in r) view.findings = r.findings;
    else view.notice = `editor.result.${r.refusal}`;
    return view;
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
export function editorOptions(): EditorOptions {
    const named = (group: string, codes: readonly string[]) =>
        codes.map((c) => ({ value: c, label: codeName(group, c) }));
    return {
        sources: [
            { value: "", label: "–" },
            ...readSources(db()).map((s) => ({ value: s.id, label: codeName("sources", s.id) })),
        ],
        pos: named("pos", PARTS_OF_SPEECH),
        formTypes: named("formTypes", FORM_TYPES),
        relationTypes: named("relationTypes", RELATION_TYPES),
        origins: named("exampleOrigins", EXAMPLE_ORIGINS),
    };
}
