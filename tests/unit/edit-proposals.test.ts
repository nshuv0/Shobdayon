import { describe, expect, test } from "bun:test";
import { listAudit } from "../../src/auth/audit";
import type { User } from "../../src/auth/users";
import { readEntry, writeEntry } from "../../src/db/entries";
import type { Connection } from "../../src/db/open";
import { proposals } from "../../src/db/schema";
import { commitChange, currentVersion, getVersion } from "../../src/edit/history";
import {
    addComment,
    approveProposal,
    COMMENT_MAX,
    canSeeProposal,
    getProposal,
    isChanged,
    listComments,
    listProposals,
    NOTE_MAX,
    pendingProposalFor,
    proposalBase,
    queueCounts,
    rejectProposal,
    saveProposal,
    unchecked,
    withdrawProposal,
} from "../../src/edit/proposals";
import { reviewRevision } from "../../src/edit/revision";
import type { LexicalEntry } from "../../src/schema/entry";
import { editDb, editDeps, makeUser, plain } from "../helpers/edit";
import { first, makeEntry } from "../helpers/factory";

const deps = editDeps();

function fail(): never {
    throw new Error("missing");
}

async function setup(): Promise<{
    db: Connection;
    alice: User;
    maint: User;
}> {
    const db = editDb();
    writeEntry(db, plain(makeEntry()));
    return {
        db,
        alice: await makeUser(db, "alice"),
        maint: await makeUser(db, "maint", "maintainer"),
    };
}

function edited(lemma = "মাথা"): LexicalEntry {
    return makeEntry((e) => {
        e.lemma = lemma;
        first(e.senses).definition_bn = "নতুন সংজ্ঞা।";
    });
}

function propose(db: Connection, author: User, entry = edited(), summary = "fix") {
    return saveProposal(db, deps, author, { entryId: "bn:000001", baseN: 0, entry, summary });
}

function seen(db: Connection, id: number) {
    const p = getProposal(db, id) ?? fail();
    return reviewRevision(p, p.entryId === null ? 0 : currentVersion(db, p.entryId));
}

function proposalId(r: ReturnType<typeof saveProposal>): number {
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.proposal.id;
}

describe("saveProposal", () => {
    test("a contributor's proposal does not change the live word", async () => {
        const { db, alice } = await setup();
        const r = propose(db, alice);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.proposal.status).toBe("pending");
        expect(r.proposal.authorName).toBe("alice");
        expect(first(readEntry(db, "bn:000001")?.senses ?? []).definition_bn).not.toBe("নতুন সংজ্ঞা।");
        expect(currentVersion(db, "bn:000001")).toBe(0);
        expect(pendingProposalFor(db, alice.id, "bn:000001")?.id).toBe(r.proposal.id);
    });

    test("saving again updates the same proposal", async () => {
        const { db, alice } = await setup();
        const a = proposalId(propose(db, alice));
        const b = proposalId(propose(db, alice, edited(), "fix again"));
        expect(b).toBe(a);
        expect(getProposal(db, a)?.summary).toBe("fix again");
        expect(listProposals(db, { limit: 10, offset: 0 }).total).toBe(1);
    });

    test("invalid entries are refused with findings", async () => {
        const { db, alice } = await setup();
        const bad = makeEntry((e) => {
            const s = first(e.senses);
            s.definition_bn = null;
            s.glosses_en = [];
        });
        const r = propose(db, alice, bad);
        expect(r.ok).toBe(false);
        if (r.ok || !("findings" in r)) throw new Error("expected findings");
        expect(r.findings).toContainEqual(
            expect.objectContaining({
                code: "empty-meaning",
                severity: "error",
                path: "/senses/0",
            }),
        );
        expect(listProposals(db, { limit: 10, offset: 0 }).total).toBe(0);
    });

    test("unverified accounts are refused", async () => {
        const { db } = await setup();
        const bob = await makeUser(db, "bob", "contributor", false);
        expect(propose(db, bob)).toEqual({ ok: false, refusal: "unverified" });
    });

    test("a blank summary is refused", async () => {
        const { db, alice } = await setup();
        expect(propose(db, alice, edited(), "  ")).toEqual({ ok: false, refusal: "summary" });
    });

    test("the 21st pending proposal is refused with limit", async () => {
        const { db, alice } = await setup();
        for (let i = 2; i <= 21; i++) {
            db.insert(proposals)
                .values({
                    entry_id: `bn:${String(i).padStart(6, "0")}`,
                    base_n: 0,
                    json: "{}",
                    summary: "s",
                    author_id: alice.id,
                    status: "pending",
                    created_at: "x",
                    updated_at: "x",
                })
                .run();
        }
        expect(propose(db, alice)).toEqual({ ok: false, refusal: "limit" });
    });

    test("a contributor cannot set the editorial note", async () => {
        const { db, alice } = await setup();
        const r = propose(
            db,
            alice,
            makeEntry((e) => {
                e.editorial_note = "mine";
            }),
        );
        if (!r.ok) throw new Error("expected ok");
        expect(r.proposal.entry.editorial_note).toBe(makeEntry().editorial_note);
    });

    test("two open proposals cannot claim the same new item ID", async () => {
        const { db, alice, maint } = await setup();
        const submit = (author: User, text: string) => {
            const entry = edited();
            entry.forms.push({ id: "", text, type: "inflection", features: [], sources: [] });
            const saved = propose(db, author, entry);
            if (!saved.ok) throw new Error(JSON.stringify(saved));
            return first(saved.proposal.entry.forms).id;
        };
        expect(submit(alice, "মাথার")).toBe("bn:000001:f1");
        expect(submit(maint, "মাথায়")).toBe("bn:000001:f2");
    });

    test("new items get IDs", async () => {
        const { db, alice } = await setup();
        const entry = edited();
        entry.forms.push({ id: "", text: "মাথার", type: "inflection", features: [], sources: [] });
        const r = propose(db, alice, entry);
        if (!r.ok) throw new Error("expected ok");
        expect(first(r.proposal.entry.forms).id).toBe("bn:000001:f1");
    });
});

describe("approveProposal", () => {
    test("resubmitting in the same millisecond invalidates every earlier review decision", async () => {
        const { db, alice, maint } = await setup();
        const at = new Date();
        const submit = (lemma: string) =>
            proposalId(
                saveProposal(
                    db,
                    deps,
                    alice,
                    { entryId: "bn:000001", baseN: 0, entry: edited(lemma), summary: "fix" },
                    at,
                ),
            );
        const id = submit("মাথা");
        const revision = seen(db, id);
        expect(submit("ভালো")).toBe(id);
        const options = { revision, checked: false, confirmChanged: true, note: null };
        for (const opts of [options, { ...options, entry: edited() }]) {
            expect(approveProposal(db, maint, id, opts, deps)).toEqual({
                ok: false,
                reason: "stale",
            });
        }
        expect(rejectProposal(db, maint, id, "old decision", revision)).toBe(false);
        expect(getProposal(db, id)?.status).toBe("pending");
        expect(currentVersion(db, "bn:000001")).toBe(0);
    });

    test("confirmation covers only the live revision shown in the comparison", async () => {
        const { db, alice, maint } = await setup();
        const id = proposalId(propose(db, alice));
        const edit = (baseN: number) =>
            commitChange(db, {
                entryId: "bn:000001",
                entry: edited(),
                baseN,
                authorId: maint.id,
                kind: "edit",
                reason: "meanwhile",
            });
        edit(0);
        const revision = seen(db, id);
        edit(2);
        expect(
            approveProposal(
                db,
                maint,
                id,
                { revision, checked: false, confirmChanged: true, note: null },
                deps,
            ),
        ).toEqual({ ok: false, reason: "stale" });
        expect(rejectProposal(db, maint, id, "old decision", revision)).toBe(false);
        expect(currentVersion(db, "bn:000001")).toBe(3);
    });

    test("writes the word and records reviewer and proposal", async () => {
        const { db, alice, maint } = await setup();
        const id = proposalId(propose(db, alice));
        const r = approveProposal(
            db,
            maint,
            id,
            { note: null, checked: false, revision: seen(db, id), confirmChanged: false },
            deps,
        );
        expect(r).toEqual({ ok: true, n: 2, entryId: "bn:000001" });
        const v = getVersion(db, "bn:000001", 2);
        expect(v?.kind).toBe("proposal");
        expect(v?.authorId).toBe(alice.id);
        expect(v?.reviewerId).toBe(maint.id);
        expect(v?.proposalId).toBe(id);
        expect(first(readEntry(db, "bn:000001")?.senses ?? []).definition_bn).toBe("নতুন সংজ্ঞা।");
        expect(readEntry(db, "bn:000001")?.review.status).toBe("draft");
        expect(getProposal(db, id)?.status).toBe("approved");
        expect(listAudit(db, { action: "proposal.approve", limit: 5, offset: 0 }).total).toBe(1);
    });

    test("only reviewers may approve", async () => {
        const { db, alice } = await setup();
        const id = proposalId(propose(db, alice));
        const opts = { note: null, checked: false, revision: seen(db, id), confirmChanged: false };
        expect(approveProposal(db, alice, id, opts, deps)).toEqual({
            ok: false,
            reason: "forbidden",
        });
    });

    test("approving after the word changed needs confirmation", async () => {
        const { db, alice, maint } = await setup();
        const id = proposalId(propose(db, alice));
        commitChange(db, {
            entryId: "bn:000001",
            baseN: 0,
            entry: makeEntry((e) => (e.lemma = "মাথা")),
            kind: "edit",
            authorId: maint.id,
            reason: "meanwhile",
        });
        const opts = { note: null, checked: false, revision: seen(db, id), confirmChanged: false };
        expect(isChanged(db, getProposal(db, id))).toBe(true);
        expect(approveProposal(db, maint, id, opts, deps)).toEqual({
            ok: false,
            reason: "changed",
        });
        expect(getProposal(db, id)?.status).toBe("pending");
        // The comparison still starts from the word as the author saw it.
        expect(proposalBase(db, getProposal(db, id) ?? fail())).toEqual(plain(makeEntry()));
        const ok = approveProposal(db, maint, id, { ...opts, confirmChanged: true }, deps);
        expect(ok).toEqual({ ok: true, n: 3, entryId: "bn:000001" });
    });

    test("a maintainer may fix the proposal while approving", async () => {
        const { db, alice, maint } = await setup();
        const id = proposalId(propose(db, alice));
        const fixed = edited("মাথা");
        first(fixed.senses).definition_bn = "ঠিক করা সংজ্ঞা।";
        const opts = {
            entry: fixed,
            note: null,
            checked: false,
            revision: seen(db, id),
            confirmChanged: false,
        };
        expect(approveProposal(db, maint, id, opts, deps).ok).toBe(true);
        expect(first(readEntry(db, "bn:000001")?.senses ?? []).definition_bn).toBe("ঠিক করা সংজ্ঞা।");
    });

    test("approving a new word allocates the next number", async () => {
        const { db, alice, maint } = await setup();
        const entry = makeEntry((e) => {
            e.id = "bn:000000";
            e.lemma = "নতুন";
            for (const s of e.senses) s.id = "";
        });
        const r = saveProposal(db, deps, alice, {
            entryId: null,
            baseN: 0,
            entry,
            summary: "new word",
        });
        const id = proposalId(r);
        expect(getProposal(db, id)?.entryId).toBeNull();
        const out = approveProposal(
            db,
            maint,
            id,
            { note: null, checked: false, revision: seen(db, id), confirmChanged: false },
            deps,
        );
        expect(out).toEqual({ ok: true, n: 1, entryId: "bn:000002" });
        const live = readEntry(db, "bn:000002");
        expect(live?.lemma).toBe("নতুন");
        expect(live?.senses.map((s) => s.id)).toEqual(["bn:000002:s1", "bn:000002:s2"]);
        expect(live?.review.status).toBe("review");
        expect(getProposal(db, id)?.entryId).toBe("bn:000002");
    });

    test("checked approval marks the word approved", async () => {
        const { db, alice, maint } = await setup();
        const id = proposalId(propose(db, alice));
        const now = new Date("2026-12-05T10:00:00Z");
        approveProposal(
            db,
            maint,
            id,
            { note: "looks right", checked: true, revision: seen(db, id), confirmChanged: false },
            deps,
            now,
        );
        expect(readEntry(db, "bn:000001")?.review).toEqual({
            status: "approved",
            reviewed_by: "maint",
            reviewed_at: "2026-12-05T10:00:00.000Z",
            note: "looks right",
        });
        expect(getProposal(db, id)?.reviewNote).toBe("looks right");
    });
});

describe("rejecting and withdrawing", () => {
    test("rejecting needs a note", async () => {
        const { db, alice, maint } = await setup();
        const id = proposalId(propose(db, alice));
        expect(rejectProposal(db, maint, id, " ", seen(db, id))).toBe(false);
        expect(rejectProposal(db, maint, id, "no source", seen(db, id))).toBe(true);
        expect(getProposal(db, id)?.status).toBe("rejected");
        expect(getProposal(db, id)?.reviewNote).toBe("no source");
        expect(listAudit(db, { action: "proposal.reject", limit: 5, offset: 0 }).total).toBe(1);
    });

    test("the author can resubmit a rejected proposal", async () => {
        const { db, alice, maint } = await setup();
        const id = proposalId(propose(db, alice));
        rejectProposal(db, maint, id, "no source", seen(db, id));
        expect(proposalId(propose(db, alice))).toBe(id);
        expect(getProposal(db, id)?.status).toBe("pending");
    });

    test("only the author withdraws, and only while pending", async () => {
        const { db, alice, maint } = await setup();
        const id = proposalId(propose(db, alice));
        expect(withdrawProposal(db, maint, id)).toBe(false);
        expect(withdrawProposal(db, alice, id)).toBe(true);
        expect(getProposal(db, id)?.status).toBe("withdrawn");
        expect(withdrawProposal(db, alice, id)).toBe(false);
        // A decided proposal is not reopened by saving again: a new one starts.
        expect(proposalId(propose(db, alice))).not.toBe(id);
    });
});

describe("comments", () => {
    test("are listed in order and limited to the author and reviewers", async () => {
        const { db, alice, maint } = await setup();
        const bob = await makeUser(db, "bob");
        const id = proposalId(propose(db, alice));
        const p = getProposal(db, id);
        expect(canSeeProposal(alice, p)).toBe(true);
        expect(canSeeProposal(maint, p)).toBe(true);
        expect(canSeeProposal(bob, p)).toBe(false);
        expect(canSeeProposal(null, p)).toBe(false);
        expect(addComment(db, alice, id, "first", new Date("2026-12-05T10:00:00Z"))).toBe(true);
        expect(addComment(db, maint, id, "second", new Date("2026-12-05T11:00:00Z"))).toBe(true);
        expect(addComment(db, bob, id, "nope")).toBe(false);
        expect(addComment(db, alice, id, "   ")).toBe(false);
        expect(listComments(db, id).map((c) => [c.authorName, c.body])).toEqual([
            ["alice", "first"],
            ["maint", "second"],
        ]);
    });
});

test("comments and review notes have a length limit, counted as typed", async () => {
    const { db, alice, maint } = await setup();
    const id = proposalId(propose(db, alice));
    expect(addComment(db, alice, id, "ক".repeat(COMMENT_MAX + 1))).toBe(false);
    // Browsers send line breaks as two characters, and NFC spells \u09DF with two.
    const typed = "\u09DF\r\n".repeat(COMMENT_MAX / 2);
    expect(addComment(db, alice, id, typed)).toBe(true);
    expect(listComments(db, id)).toHaveLength(1);
    expect(rejectProposal(db, maint, id, "x".repeat(NOTE_MAX + 50), seen(db, id))).toBe(true);
    expect(getProposal(db, id)?.reviewNote).toHaveLength(NOTE_MAX);
    propose(db, alice);
    const approved = approveProposal(
        db,
        maint,
        id,
        {
            revision: seen(db, id),
            note: "x".repeat(NOTE_MAX + 50),
            checked: true,
            confirmChanged: false,
        },
        deps,
    );
    expect(approved.ok).toBe(true);
    expect(getProposal(db, id)?.reviewNote).toHaveLength(NOTE_MAX);
});

describe("the queue", () => {
    test("unchecked words put review before draft and count proposals", async () => {
        const { db, alice } = await setup();
        writeEntry(
            db,
            plain(
                makeEntry((e) => {
                    e.id = "bn:000002";
                    e.lemma = "কান";
                    e.review = { status: "review" };
                    for (const s of e.senses) s.id = s.id.replace("000001", "000002");
                }),
            ),
        );
        writeEntry(
            db,
            plain(
                makeEntry((e) => {
                    e.id = "bn:000003";
                    e.lemma = "চোখ";
                    e.review = { status: "approved" };
                    for (const s of e.senses) s.id = s.id.replace("000001", "000003");
                }),
            ),
        );
        propose(db, alice);
        const all = unchecked(db, { limit: 10, offset: 0 });
        expect(all.total).toBe(2);
        expect(all.rows).toEqual([
            { id: "bn:000002", lemma: "কান", status: "review", proposals: 0 },
            { id: "bn:000001", lemma: "মাথা", status: "draft", proposals: 1 },
        ]);
        expect(unchecked(db, { letter: "ম", limit: 10, offset: 0 }).total).toBe(1);
        expect(unchecked(db, { withProposal: true, limit: 10, offset: 0 }).rows).toHaveLength(1);
        expect(queueCounts(db)).toEqual({ proposals: 1, pages: 0, unchecked: 2 });
    });
});
