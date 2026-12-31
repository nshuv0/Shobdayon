import type { AstroGlobal } from "astro";
import { can } from "../../../src/auth/permissions";
import type { User } from "../../../src/auth/users";
import {
    GUIDE_FIELDS,
    type GuideInput,
    type GuideTask,
    guidedEntry,
    guideTasks,
} from "../../../src/edit/guide";
import { currentVersion } from "../../../src/edit/history";
import {
    NEW_ENTRY_ID,
    pendingProposalFor,
    prepareEntry,
    SUMMARY_MAX,
    saveProposal,
} from "../../../src/edit/proposals";
import type { Proposal } from "../../../src/edit/types";
import { publishEdit } from "../../../src/edit/words";
import type { MediaProblem } from "../../../src/media/limits";
import { foreignFiles, receiveUploads } from "../../../src/media/uploads";
import type { LexicalEntry } from "../../../src/schema/entry";
import type { Finding } from "../../../src/validation/types";
import { checkEntryValue } from "../../../src/validation/validate";
import { field } from "./auth";
import { slugOf } from "./data";
import { DATA_DIR, db } from "./db";
import { clip, entryDeps } from "./edit";
import { t } from "./text";

/** What the short contribution form shows: the questions, or the change to check before saving. */
export type GuideView = {
    task: GuideTask;
    live: LexicalEntry | null;
    mode: "publish" | "propose";
    input: GuideInput;
    declared: boolean;
    baseN: number;
    /** Text key of a notice to show above the form. */
    notice: string | null;
    findings: Finding[];
    /** Why the recording was refused, by the field that held it. */
    mediaProblems: Map<string, MediaProblem>;
    /** The person's open suggestion for this word; it has to be continued instead. */
    pending: Proposal | null;
    /** The word with the contribution, once it can be saved. */
    preview: LexicalEntry | null;
};

/** The recording is posted as the editor's first pronunciation, so uploads work the same way. */
export const SOUND_ROW = "pronunciations[0]";

/** The task in `?task=` when it fits this word; null opens the full editor. */
export function guideTask(url: URL, live: LexicalEntry | null): GuideTask | null {
    const asked = url.searchParams.get("task");
    return guideTasks(live).find((task) => task === asked) ?? null;
}

/**
 * Runs the short form for one task: asks, shows the change to check, then publishes it or sends it
 * for review. Works without scripts; between the steps the answers travel in hidden fields.
 */
export async function runGuide(
    astro: AstroGlobal,
    user: User,
    live: LexicalEntry | null,
    task: GuideTask,
): Promise<GuideView | Response> {
    const view = newView(astro.url, user, live, task);
    if (astro.request.method !== "POST") return view;

    const posted = await astro.request.formData();
    const { form, problems } = await receiveUploads(db(), DATA_DIR, user.id, posted);
    for (const name of GUIDE_FIELDS) view.input[name] = field(form, name);
    const removed = field(form, `${SOUND_ROW}[audio_remove]`) === "1";
    view.input.audio_file = removed ? "" : field(form, `${SOUND_ROW}[audio_file]`);
    view.declared = field(form, "declaration") === "1";
    view.mediaProblems = problems;
    // The word may have changed while the form was open; saving then says so.
    const baseN = Number.parseInt(field(form, "baseN"), 10) || 0;

    const intent = field(form, "intent");
    if (intent === "edit" || view.pending !== null || problems.size > 0) return view;

    const entry = contribution(user, view);
    if (entry === null) return view;
    if (intent !== "save") {
        view.preview = entry;
        view.baseN = baseN;
        return view;
    }
    const next = save(user, view, entry, baseN);
    return next === null ? view : astro.redirect(next, 303);
}

function newView(url: URL, user: User, live: LexicalEntry | null, task: GuideTask): GuideView {
    const input = Object.fromEntries(GUIDE_FIELDS.map((name) => [name, ""])) as GuideInput;
    const asked = url.searchParams.get("sense");
    const sense =
        live?.senses.find((s) => s.id === asked) ??
        (live?.senses.length === 1 ? live.senses[0] : undefined);
    input.sense = sense?.id ?? "";
    input.lemma = url.searchParams.get("word") ?? "";
    input.part_of_speech = String(live?.senses[0]?.part_of_speech ?? "noun");
    input.form_type = "alternative";
    if (task === "fix") input.value = sense?.definition_bn ?? "";
    const mode = can(user.role, "changes.publish") ? "publish" : "propose";
    return {
        task,
        live,
        mode,
        input,
        declared: false,
        baseN: live === null ? 0 : currentVersion(db(), live.id),
        notice: null,
        findings: [],
        mediaProblems: new Map(),
        pending:
            mode === "propose" && live !== null ? pendingProposalFor(db(), user.id, live.id) : null,
        preview: null,
    };
}

/** The checked entry to show and save, or null when the view says what to fix. */
function contribution(user: User, view: GuideView): LexicalEntry | null {
    const { live, input, task } = view;
    const made = guidedEntry(live, task, input, user.username);
    if (!made.ok) {
        view.notice = `editor.guide.${made.problem}`;
        return null;
    }
    // Something copied from a named source is not the person's own to release.
    const own = task === "fix" || input.evidence !== "published";
    if (own && !view.declared) {
        view.notice = "editor.result.declaration";
        return null;
    }
    if (foreignFiles(db(), user.id, made.entry, live).length > 0) {
        view.mediaProblems.set(`${SOUND_ROW}[audio_file]`, "not-yours");
        return null;
    }
    const entry = prepareEntry(db(), made.entry, live?.id ?? NEW_ENTRY_ID, live, user);
    const { findings } = checkEntryValue(entry.id, entry, entryDeps());
    if (findings.some((f) => f.severity === "error")) {
        view.findings = findings;
        return null;
    }
    return entry;
}

/** Saves and returns the page to go to, or null when the view says why nothing was saved. */
function save(user: User, view: GuideView, entry: LexicalEntry, baseN: number): string | null {
    const { live, input, task } = view;
    const change = {
        entryId: live?.id ?? null,
        baseN,
        entry,
        summary: clip(
            `${t(`editor.guide.${task}`)}: ${task === "new" ? input.lemma : input.value}`,
            SUMMARY_MAX,
        ),
    };
    if (view.mode === "publish") {
        const r = publishEdit(db(), entryDeps(), user, { ...change, checked: false });
        if (r.ok) return `/word/${slugOf(r.entryId)}/`;
        if ("findings" in r) view.findings = r.findings;
        else view.notice = `editor.result.${r.reason}`;
        return null;
    }
    const r = saveProposal(db(), entryDeps(), user, change);
    if (r.ok) return `/proposals/${r.proposal.id}/`;
    if ("findings" in r) view.findings = r.findings;
    else view.notice = `editor.result.${r.refusal}`;
    return null;
}
