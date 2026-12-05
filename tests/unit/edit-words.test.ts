import { describe, expect, test } from "bun:test";
import { listAudit } from "../../src/auth/audit";
import type { User } from "../../src/auth/users";
import { readEntry, writeEntry } from "../../src/db/entries";
import type { Connection } from "../../src/db/open";
import { currentVersion, getVersion, listRemoved } from "../../src/edit/history";
import { getProposal, saveProposal } from "../../src/edit/proposals";
import { isRemoved, publishEdit, removeWord, restoreWord, revertWord } from "../../src/edit/words";
import type { LexicalEntry } from "../../src/schema/entry";
import { editDb, editDeps, makeUser, plain } from "../helpers/edit";
import { first, makeEntry } from "../helpers/factory";

const deps = editDeps();

async function setup(status: "draft" | "approved" = "draft"): Promise<{
    db: Connection;
    alice: User;
    trusted: User;
    maint: User;
}> {
    const db = editDb();
    writeEntry(
        db,
        plain(
            makeEntry((e) => {
                e.review =
                    status === "approved"
                        ? {
                              status: "approved",
                              reviewed_by: "someone",
                              reviewed_at: "2026-12-01T00:00:00Z",
                          }
                        : { status: "draft" };
            }),
        ),
    );
    return {
        db,
        alice: await makeUser(db, "alice"),
        trusted: await makeUser(db, "trusted", "trusted"),
        maint: await makeUser(db, "maint", "maintainer"),
    };
}

function edited(): LexicalEntry {
    return makeEntry((e) => {
        first(e.senses).definition_bn = "নতুন সংজ্ঞা।";
    });
}

function publish(db: Connection, user: User, opts: { checked?: boolean; baseN?: number } = {}) {
    return publishEdit(db, deps, user, {
        entryId: "bn:000001",
        baseN: opts.baseN ?? 0,
        entry: edited(),
        summary: "fix",
        checked: opts.checked ?? false,
    });
}

describe("publishEdit", () => {
    test("a trusted edit of an approved word puts it back in review", async () => {
        const { db, trusted } = await setup("approved");
        expect(publish(db, trusted)).toEqual({ ok: true, n: 2, entryId: "bn:000001" });
        expect(readEntry(db, "bn:000001")?.review).toEqual({ status: "review" });
        expect(getVersion(db, "bn:000001", 2)?.kind).toBe("edit");
        expect(getVersion(db, "bn:000001", 2)?.reason).toBe("fix");
    });

    test("a maintainer's edit keeps the word approved", async () => {
        const { db, maint } = await setup("approved");
        publish(db, maint);
        expect(readEntry(db, "bn:000001")?.review.status).toBe("approved");
    });

    test("checked marks the word approved as a check version", async () => {
        const { db, maint } = await setup();
        const now = new Date("2026-12-05T10:00:00Z");
        const r = publishEdit(
            db,
            deps,
            maint,
            { entryId: "bn:000001", baseN: 0, entry: edited(), summary: "ok", checked: true },
            now,
        );
        expect(r.ok).toBe(true);
        expect(readEntry(db, "bn:000001")?.review).toEqual({
            status: "approved",
            reviewed_by: "maint",
            reviewed_at: "2026-12-05T10:00:00.000Z",
        });
        expect(getVersion(db, "bn:000001", 2)?.kind).toBe("check");
    });

    test("a trusted user cannot mark a word checked", async () => {
        const { db, trusted } = await setup();
        publish(db, trusted, { checked: true });
        expect(readEntry(db, "bn:000001")?.review.status).toBe("draft");
        expect(getVersion(db, "bn:000001", 2)?.kind).toBe("edit");
    });

    test("contributors cannot publish", async () => {
        const { db, alice } = await setup();
        expect(publish(db, alice)).toEqual({ ok: false, reason: "forbidden" });
    });

    test("a second save from the same start is stale", async () => {
        const { db, trusted } = await setup();
        publish(db, trusted);
        expect(publish(db, trusted)).toEqual({ ok: false, reason: "stale" });
        expect(currentVersion(db, "bn:000001")).toBe(2);
    });

    test("errors block the save", async () => {
        const { db, trusted } = await setup();
        const r = publishEdit(db, deps, trusted, {
            entryId: "bn:000001",
            baseN: 0,
            entry: makeEntry((e) => {
                const s = first(e.senses);
                s.definition_bn = null;
                s.glosses_en = [];
            }),
            summary: "x",
        });
        expect(r.ok).toBe(false);
        if (r.ok || !("findings" in r)) throw new Error("expected findings");
        expect(r.findings.map((f) => f.code)).toContain("empty-meaning");
    });

    test("a new word gets the next number", async () => {
        const { db, trusted } = await setup();
        const entry = makeEntry((e) => {
            e.id = "bn:000000";
            e.lemma = "নতুন";
            for (const s of e.senses) s.id = "";
        });
        const r = publishEdit(db, deps, trusted, {
            entryId: null,
            baseN: 0,
            entry,
            summary: "new",
        });
        expect(r).toEqual({ ok: true, n: 1, entryId: "bn:000002" });
        expect(readEntry(db, "bn:000002")?.review.status).toBe("review");
    });
});

describe("remove, restore and revert", () => {
    test("remove withdraws pending proposals and restore brings the word back", async () => {
        const { db, alice, maint } = await setup();
        const p = saveProposal(db, deps, alice, {
            entryId: "bn:000001",
            baseN: 0,
            entry: edited(),
            summary: "fix",
        });
        if (!p.ok) throw new Error("expected ok");
        expect(removeWord(db, maint, "bn:000001", 0, "duplicate")).toBeNull();
        expect(isRemoved(db, "bn:000001")).toBe(true);
        expect(getProposal(db, p.proposal.id)?.status).toBe("withdrawn");
        expect(getProposal(db, p.proposal.id)?.reviewNote).toBe("word removed");
        expect(restoreWord(db, maint, "bn:000001", "not a duplicate")).toBeNull();
        expect(isRemoved(db, "bn:000001")).toBe(false);
        expect(readEntry(db, "bn:000001")).toEqual(plain(makeEntry()));
        expect(getVersion(db, "bn:000001", 3)?.kind).toBe("restore");
        expect(listAudit(db, { limit: 10, offset: 0 }).entries.map((e) => e.action)).toEqual(
            expect.arrayContaining(["entry.remove", "entry.restore"]),
        );
    });

    test("listRemoved shows removed words until they are restored, whoever removed them", async () => {
        const { db, maint } = await setup();
        expect(listRemoved(db, { limit: 10, offset: 0 }).total).toBe(0);
        expect(removeWord(db, maint, "bn:000001", 0, "duplicate")).toBeNull();
        const gone = listRemoved(db, { limit: 10, offset: 0 });
        expect(gone.total).toBe(1);
        expect(gone.versions[0]?.entryId).toBe("bn:000001");
        expect(gone.versions[0]?.kind).toBe("remove");
        expect(gone.versions[0]?.reason).toBe("duplicate");
        expect(restoreWord(db, maint, "bn:000001", "mistake")).toBeNull();
        expect(listRemoved(db, { limit: 10, offset: 0 }).total).toBe(0);
    });

    test("revert writes an earlier version as a new one", async () => {
        const { db, trusted, maint } = await setup();
        publish(db, trusted);
        expect(revertWord(db, maint, "bn:000001", 1, 2, "vandalism")).toBeNull();
        expect(first(readEntry(db, "bn:000001")?.senses ?? []).definition_bn).toBe(
            first(makeEntry().senses).definition_bn,
        );
        expect(getVersion(db, "bn:000001", 3)?.kind).toBe("revert");
        expect(getVersion(db, "bn:000001", 3)?.reason).toBe("vandalism");
    });

    test("refusals", async () => {
        const { db, trusted, maint } = await setup();
        expect(removeWord(db, maint, "bn:000001", 0, " ")).toBe("reason");
        expect(removeWord(db, trusted, "bn:000001", 0, "x")).toBe("forbidden");
        expect(removeWord(db, maint, "bn:000001", 5, "x")).toBe("stale");
        expect(removeWord(db, maint, "bn:000009", 0, "x")).toBe("not-found");
        expect(restoreWord(db, maint, "bn:000001", "x")).toBe("not-found");
        expect(revertWord(db, maint, "bn:000001", 7, 0, "x")).toBe("not-found");
    });
});
