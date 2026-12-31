import { describe, expect, test } from "bun:test";
import { listAudit } from "../../src/auth/audit";
import { deleteAccount } from "../../src/auth/users";
import { parseDoc } from "../../src/content/doc";
import {
    approvePageProposal,
    getProposal,
    getVersion,
    listPageProposals,
    listPageVersions,
    pendingProposalFor,
    proposePage,
    publishPage,
    readPage,
    rejectPageProposal,
    revertPage,
    SUMMARY_MAX,
    withdrawPageProposal,
} from "../../src/content/pages";
import { queueCounts } from "../../src/edit/proposals";
import { reviewRevision } from "../../src/edit/revision";
import { editDb, makeUser, PASSWORD } from "../helpers/edit";

const doc = (text: string) => {
    const d = parseDoc({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    if (d === null) throw new Error("bad doc");
    return d;
};

function seen(db: ReturnType<typeof editDb>, id: number) {
    const p = getProposal(db, id);
    if (!p) throw new Error("missing proposal");
    return reviewRevision(p, readPage(db, p.page).n);
}

async function setup() {
    const db = editDb();
    const contributor = await makeUser(db, "alice");
    const trusted = await makeUser(db, "tom", "trusted");
    const maint = await makeUser(db, "mia", "maintainer");
    const unverified = await makeUser(db, "una", "contributor", false);
    return { db, contributor, trusted, maint, unverified };
}

describe("a page nobody has written", () => {
    test("reads as an empty document at version 0", async () => {
        const { db } = await setup();
        expect(readPage(db, "language")).toEqual({
            doc: { type: "doc", content: [] },
            n: 0,
            updatedAt: null,
        });
    });
});

describe("publishPage", () => {
    test("trusted users publish at once, from the version they saw", async () => {
        const { db, trusted } = await setup();
        const r = publishPage(db, trusted, "language", {
            baseN: 0,
            doc: doc("one"),
            summary: "first",
        });
        expect(r).toEqual({ ok: true, n: 1 });
        expect(readPage(db, "language").n).toBe(1);
        const again = publishPage(db, trusted, "language", {
            baseN: 0,
            doc: doc("two"),
            summary: "x",
        });
        expect(again).toEqual({ ok: false, reason: "stale" });
        expect(
            publishPage(db, trusted, "language", { baseN: 1, doc: doc("two"), summary: "x" }).ok,
        ).toBe(true);
        expect(listPageVersions(db, "language", { limit: 10, offset: 0 }).total).toBe(2);
    });

    test("refusals: role, unverified email, summary, blank", async () => {
        const { db, contributor, trusted } = await setup();
        expect(
            publishPage(db, contributor, "language", { baseN: 0, doc: doc("a"), summary: "s" }),
        ).toEqual({ ok: false, reason: "forbidden" });
        const noMail = await makeUser(db, "una2", "trusted", false);
        expect(
            publishPage(db, noMail, "language", { baseN: 0, doc: doc("a"), summary: "s" }),
        ).toEqual({ ok: false, reason: "unverified" });
        expect(
            publishPage(db, trusted, "language", { baseN: 0, doc: doc("a"), summary: " " }),
        ).toEqual({ ok: false, reason: "summary" });
        const blank = parseDoc({ type: "doc", content: [{ type: "paragraph" }] });
        if (blank === null) throw new Error("bad doc");
        expect(
            publishPage(db, trusted, "language", { baseN: 0, doc: blank, summary: "s" }),
        ).toEqual({ ok: false, reason: "invalid" });
    });
});

describe("proposals", () => {
    test("a contributor proposes, a reviewer approves, and the author is credited", async () => {
        const { db, contributor, maint } = await setup();
        const p = proposePage(db, contributor, "language", {
            baseN: 0,
            doc: doc("hello"),
            summary: "intro",
        });
        if (!p.ok) throw new Error("expected ok");
        expect(readPage(db, "language").n).toBe(0);
        expect(pendingProposalFor(db, contributor.id, "language")?.id).toBe(p.proposal.id);
        // Editing again replaces the open suggestion instead of adding another.
        const again = proposePage(db, contributor, "language", {
            baseN: 0,
            doc: doc("hello!"),
            summary: "intro",
        });
        if (!again.ok) throw new Error("expected ok");
        expect(again.proposal.id).toBe(p.proposal.id);
        expect(listPageProposals(db, { status: "pending", limit: 10, offset: 0 }).total).toBe(1);

        const r = approvePageProposal(db, maint, p.proposal.id, {
            note: "thanks",
            revision: seen(db, p.proposal.id),
            confirmChanged: false,
        });
        expect(r).toEqual({ ok: true, n: 1 });
        const v = getVersion(db, "language", 1);
        expect(v?.kind).toBe("proposal");
        expect(v?.authorName).toBe("alice");
        expect(v?.reviewerName).toBe("mia");
        expect(readPage(db, "language").doc).toEqual(doc("hello!"));
        expect(
            approvePageProposal(db, maint, p.proposal.id, {
                note: null,
                revision: seen(db, p.proposal.id),
                confirmChanged: false,
            }),
        ).toEqual({ ok: false, reason: "not-pending" });
        expect(listAudit(db, { limit: 5, offset: 0 }).entries.map((e) => e.action)).toContain(
            "page.approve",
        );
    });

    test("page decisions expire after resubmission and after a second live change", async () => {
        const { db, contributor, trusted, maint } = await setup();
        const at = new Date();
        const submit = (text: string) => {
            const p = proposePage(
                db,
                contributor,
                "language",
                { baseN: 0, doc: doc(text), summary: "s" },
                at,
            );
            if (!p.ok) throw new Error(p.reason);
            return p.proposal.id;
        };
        const id = submit("original");
        const stale = (revision: string) => {
            expect(
                approvePageProposal(db, maint, id, { revision, note: null, confirmChanged: true }),
            ).toEqual({ ok: false, reason: "stale" });
            expect(rejectPageProposal(db, maint, id, "old decision", revision)).toEqual({
                ok: false,
                reason: "stale",
            });
        };
        const before = seen(db, id);
        expect(submit("revised")).toBe(id);
        stale(before);
        publishPage(db, trusted, "language", { baseN: 0, doc: doc("live"), summary: "s" });
        const confirmed = seen(db, id);
        publishPage(db, trusted, "language", { baseN: 1, doc: doc("later"), summary: "s" });
        stale(confirmed);
    });

    test("approving after the page changed needs a confirmation", async () => {
        const { db, contributor, trusted, maint } = await setup();
        const p = proposePage(db, contributor, "language", {
            baseN: 0,
            doc: doc("mine"),
            summary: "s",
        });
        if (!p.ok) throw new Error("expected ok");
        publishPage(db, trusted, "language", { baseN: 0, doc: doc("theirs"), summary: "s" });
        expect(
            approvePageProposal(db, maint, p.proposal.id, {
                note: null,
                revision: seen(db, p.proposal.id),
                confirmChanged: false,
            }),
        ).toEqual({ ok: false, reason: "changed" });
        expect(
            approvePageProposal(db, maint, p.proposal.id, {
                note: null,
                revision: seen(db, p.proposal.id),
                confirmChanged: true,
            }),
        ).toEqual({ ok: true, n: 2 });
    });

    test("reject needs a note; withdraw is for the author; contributors cannot review", async () => {
        const { db, contributor, maint } = await setup();
        const p = proposePage(db, contributor, "language", {
            baseN: 0,
            doc: doc("x"),
            summary: "s",
        });
        if (!p.ok) throw new Error("expected ok");
        expect(
            approvePageProposal(db, contributor, p.proposal.id, {
                note: null,
                revision: seen(db, p.proposal.id),
                confirmChanged: true,
            }),
        ).toEqual({ ok: false, reason: "forbidden" });
        expect(rejectPageProposal(db, maint, p.proposal.id, " ", seen(db, p.proposal.id))).toEqual({
            ok: false,
            reason: "reason",
        });
        expect(withdrawPageProposal(db, maint, p.proposal.id)).toEqual({
            ok: false,
            reason: "forbidden",
        });
        expect(
            rejectPageProposal(db, maint, p.proposal.id, "not sourced", seen(db, p.proposal.id)),
        ).toEqual({
            ok: true,
            n: 0,
        });
        expect(
            listPageProposals(db, { status: "rejected", limit: 10, offset: 0 }).proposals[0]
                ?.reviewNote,
        ).toBe("not sourced");
        const q = proposePage(db, contributor, "language", {
            baseN: 0,
            doc: doc("y"),
            summary: "s",
        });
        if (!q.ok) throw new Error("expected ok");
        expect(withdrawPageProposal(db, contributor, q.proposal.id)).toEqual({ ok: true, n: 0 });
    });

    test("unverified contributors cannot propose", async () => {
        const { db, unverified } = await setup();
        expect(
            proposePage(db, unverified, "language", { baseN: 0, doc: doc("x"), summary: "s" }),
        ).toEqual({ ok: false, reason: "unverified" });
    });
});

describe("revertPage", () => {
    test("writes an earlier version as a new one, for reviewers only", async () => {
        const { db, trusted, maint } = await setup();
        publishPage(db, trusted, "language", { baseN: 0, doc: doc("one"), summary: "a" });
        publishPage(db, trusted, "language", { baseN: 1, doc: doc("vandalism"), summary: "b" });
        expect(revertPage(db, trusted, "language", { toN: 1, baseN: 2, reason: "r" })).toEqual({
            ok: false,
            reason: "forbidden",
        });
        expect(revertPage(db, maint, "language", { toN: 1, baseN: 1, reason: "r" })).toEqual({
            ok: false,
            reason: "stale",
        });
        expect(revertPage(db, maint, "language", { toN: 9, baseN: 2, reason: "r" })).toEqual({
            ok: false,
            reason: "not-found",
        });
        expect(revertPage(db, maint, "language", { toN: 1, baseN: 2, reason: " " })).toEqual({
            ok: false,
            reason: "reason",
        });
        expect(
            revertPage(db, maint, "language", { toN: 1, baseN: 2, reason: "vandalism" }),
        ).toEqual({ ok: true, n: 3 });
        expect(readPage(db, "language").doc).toEqual(doc("one"));
        expect(getVersion(db, "language", 3)?.kind).toBe("revert");
    });
});

test("a long reason for going back is cut to the length of a summary", async () => {
    const { db, trusted, maint } = await setup();
    publishPage(db, trusted, "language", { baseN: 0, doc: doc("এক"), summary: "one" });
    const reason = "x".repeat(SUMMARY_MAX + 50);
    expect(revertPage(db, maint, "language", { toN: 1, baseN: 1, reason }).ok).toBe(true);
    expect(getVersion(db, "language", 2)?.reason).toHaveLength(SUMMARY_MAX);
});

describe("deleting an account", () => {
    test("withdraws the person's pending suggestion; decided ones and other people's stay", async () => {
        const { db, contributor, maint } = await setup();
        const other = await makeUser(db, "bob");
        const suggest = (user: typeof contributor, summary: string): number => {
            const r = proposePage(db, user, "language", { baseN: 0, doc: doc(summary), summary });
            if (!r.ok) throw new Error(r.reason);
            return r.proposal.id;
        };
        const rejected = suggest(contributor, "rejected one");
        rejectPageProposal(db, maint, rejected, "No.", seen(db, rejected));
        const approved = suggest(contributor, "approved one");
        approvePageProposal(db, maint, approved, {
            note: null,
            revision: seen(db, approved),
            confirmChanged: false,
        });
        suggest(contributor, "pending one");
        suggest(other, "someone else's");

        const now = new Date("2026-12-05T10:00:00Z");
        expect(await deleteAccount(db, contributor, PASSWORD, now)).toBeNull();
        const { proposals } = listPageProposals(db, { limit: 10, offset: 0 });
        const bySummary = new Map(proposals.map((p) => [p.summary, p]));
        expect(bySummary.get("pending one")).toMatchObject({
            status: "withdrawn",
            reviewNote: "account deleted",
            updatedAt: "2026-12-05T10:00:00.000Z",
        });
        expect(bySummary.get("rejected one")).toMatchObject({
            status: "rejected",
            reviewNote: "No.",
        });
        expect(bySummary.get("approved one")?.status).toBe("approved");
        expect(bySummary.get("someone else's")?.status).toBe("pending");
    });
});

describe("the reviewers' queue", () => {
    test("counts page suggestions until they are decided", async () => {
        const { db, contributor, maint } = await setup();
        expect(queueCounts(db)).toEqual({ proposals: 0, pages: 0, unchecked: 0 });
        const r = proposePage(db, contributor, "language", {
            baseN: 0,
            doc: doc("new"),
            summary: "first",
        });
        if (!r.ok) throw new Error(r.reason);
        expect(queueCounts(db)).toEqual({ proposals: 0, pages: 1, unchecked: 0 });
        rejectPageProposal(db, maint, r.proposal.id, "No.", seen(db, r.proposal.id));
        expect(queueCounts(db)).toEqual({ proposals: 0, pages: 0, unchecked: 0 });
    });
});
