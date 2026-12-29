import { describe, expect, test } from "bun:test";
import { deleteEntry, readEntry, writeEntry } from "../../src/db/entries";
import type { Connection } from "../../src/db/open";
import { search_uses } from "../../src/db/schema";
import {
    approveWord,
    clearSkips,
    nextUnchecked,
    skipWord,
    undoApproval,
} from "../../src/edit/checking";
import { currentVersion, getVersion } from "../../src/edit/history";
import { saveProposal } from "../../src/edit/proposals";
import { publishEdit } from "../../src/edit/words";
import type { LexicalEntry } from "../../src/schema/entry";
import { searchKey } from "../../src/text/unicode";
import { editDb, editDeps, makeUser, plain } from "../helpers/edit";
import { first, makeEntry } from "../helpers/factory";

const deps = editDeps();
const RARE = "bn:000001";
const COMMON = "bn:000002";
const OTHER = "bn:000003";

function word(id: string, lemma: string, change: (e: LexicalEntry) => void = () => {}) {
    const text = JSON.stringify(makeEntry()).replaceAll("bn:000001", id);
    const entry = plain(JSON.parse(text) as LexicalEntry);
    entry.lemma = lemma;
    entry.review = { status: "draft" };
    change(entry);
    return entry;
}

/** Three unchecked words; the dictionary's own text uses the second most. */
async function setup() {
    const db = editDb();
    for (const e of [word(RARE, "অংশ"), word(COMMON, "কথা"), word(OTHER, "আকাশ")]) writeEntry(db, e);
    db.insert(search_uses)
        .values([
            { word: searchKey("কথা"), uses: 90 },
            { word: searchKey("আকাশ"), uses: 5 },
        ])
        .run();
    return {
        db,
        maint: await makeUser(db, "maint", "maintainer"),
        second: await makeUser(db, "second", "maintainer"),
        trusted: await makeUser(db, "trusted", "trusted"),
        alice: await makeUser(db, "alice"),
    };
}

function approve(db: Connection, user: Parameters<typeof approveWord>[2], id: string) {
    return approveWord(db, deps, user, id, currentVersion(db, id));
}

describe("nextUnchecked", () => {
    test("the words the dictionary uses most come first, then alphabetical order", async () => {
        const { db, maint } = await setup();
        const seen: (string | null)[] = [];
        for (let i = 0; i < 4; i++) {
            const { entryId } = nextUnchecked(db, maint.id);
            seen.push(entryId);
            if (entryId !== null) approve(db, maint, entryId);
        }
        expect(seen).toEqual([COMMON, OTHER, RARE, null]);
    });

    test("words that wait after an edit come before imported drafts", async () => {
        const { db, maint } = await setup();
        writeEntry(
            db,
            word(RARE, "অংশ", (e) => {
                e.review = { status: "review" };
            }),
        );
        expect(nextUnchecked(db, maint.id).entryId).toBe(RARE);
    });

    test("can be limited to one first letter", async () => {
        const { db, maint } = await setup();
        expect(nextUnchecked(db, maint.id, "আ")).toEqual({ entryId: OTHER, left: 1, skipped: 0 });
        expect(nextUnchecked(db, maint.id, "ৎ")).toEqual({ entryId: null, left: 0, skipped: 0 });
    });

    test("leaves out words with a pending suggestion: they are in the proposals queue", async () => {
        const { db, maint, alice } = await setup();
        const entry = word(COMMON, "কথা", (e) => {
            first(e.senses).definition_bn = "নতুন সংজ্ঞা।";
        });
        const sent = saveProposal(db, deps, alice, {
            entryId: COMMON,
            baseN: 0,
            entry,
            summary: "better",
        });
        expect(sent.ok).toBe(true);
        expect(nextUnchecked(db, maint.id)).toEqual({ entryId: OTHER, left: 2, skipped: 0 });
    });
});

describe("skipping", () => {
    test("a skipped word is out of that person's way until they ask for it again", async () => {
        const { db, maint, second } = await setup();
        expect(skipWord(db, maint, COMMON)).toBe(true);
        expect(skipWord(db, maint, COMMON)).toBe(true);
        expect(nextUnchecked(db, maint.id)).toEqual({ entryId: OTHER, left: 2, skipped: 1 });
        expect(nextUnchecked(db, second.id)).toEqual({ entryId: COMMON, left: 3, skipped: 0 });
        clearSkips(db, maint);
        expect(nextUnchecked(db, maint.id)).toEqual({ entryId: COMMON, left: 3, skipped: 0 });
    });

    test("a skipped word that someone else approved is no longer counted", async () => {
        const { db, maint, second } = await setup();
        skipWord(db, maint, COMMON);
        approve(db, second, COMMON);
        expect(nextUnchecked(db, maint.id)).toEqual({ entryId: OTHER, left: 2, skipped: 0 });
    });

    test("refuses words that do not exist and people who may not review", async () => {
        const { db, maint, trusted } = await setup();
        expect(skipWord(db, maint, "bn:999999")).toBe(false);
        expect(skipWord(db, trusted, COMMON)).toBe(false);
        expect(nextUnchecked(db, trusted.id).skipped).toBe(0);
    });

    test("a skipped word can still be deleted", async () => {
        const { db, maint } = await setup();
        skipWord(db, maint, COMMON);
        deleteEntry(db, COMMON);
        expect(nextUnchecked(db, maint.id)).toEqual({ entryId: OTHER, left: 2, skipped: 0 });
    });
});

describe("approveWord", () => {
    test("marks the word checked and changes nothing else", async () => {
        const { db, maint } = await setup();
        const before = readEntry(db, COMMON);
        const now = new Date("2026-12-29T10:00:00Z");
        expect(approveWord(db, deps, maint, COMMON, 0, now)).toEqual({
            ok: true,
            n: 2,
            entryId: COMMON,
        });
        const { review, ...rest } = readEntry(db, COMMON) ?? word(COMMON, "");
        const { review: _, ...was } = before ?? word(COMMON, "");
        expect(rest).toEqual(was);
        expect(review).toEqual({
            status: "approved",
            reviewed_by: "maint",
            reviewed_at: now.toISOString(),
        });
        expect(getVersion(db, COMMON, 2)?.kind).toBe("check");
    });

    test("refuses a word that changed after it was shown", async () => {
        const { db, maint, trusted } = await setup();
        const entry = word(COMMON, "কথা", (e) => {
            first(e.senses).definition_bn = "ভুল সংজ্ঞা।";
        });
        publishEdit(db, deps, trusted, { entryId: COMMON, baseN: 0, entry, summary: "oops" });
        expect(approveWord(db, deps, maint, COMMON, 0)).toEqual({ ok: false, reason: "stale" });
        expect(readEntry(db, COMMON)?.review.status).toBe("draft");
    });

    test("refuses people who may not review, and says when the word is gone", async () => {
        const { db, maint, trusted } = await setup();
        expect(approve(db, trusted, COMMON)).toEqual({ ok: false, reason: "forbidden" });
        expect(currentVersion(db, COMMON)).toBe(0);
        expect(approve(db, maint, "bn:999999")).toEqual({ ok: false, reason: "not-found" });
    });
});

describe("undoApproval", () => {
    test("puts the word back as it was, and it comes up again", async () => {
        const { db, maint } = await setup();
        const before = readEntry(db, COMMON);
        approve(db, maint, COMMON);
        expect(undoApproval(db, maint, COMMON)).toBe(true);
        expect(readEntry(db, COMMON)).toEqual(before);
        expect(nextUnchecked(db, maint.id).entryId).toBe(COMMON);
        expect(getVersion(db, COMMON, 3)?.kind).toBe("revert");
    });

    test("only undoes one's own approval, once, and never a later edit", async () => {
        const { db, maint, second } = await setup();
        expect(undoApproval(db, maint, COMMON)).toBe(false);
        approve(db, maint, COMMON);
        expect(undoApproval(db, second, COMMON)).toBe(false);
        expect(undoApproval(db, maint, COMMON)).toBe(true);
        expect(undoApproval(db, maint, COMMON)).toBe(false);

        approve(db, maint, OTHER);
        const entry = word(OTHER, "আকাশ", (e) => {
            first(e.senses).definition_bn = "ঠিক করা সংজ্ঞা।";
        });
        publishEdit(db, deps, second, { entryId: OTHER, baseN: 2, entry, summary: "fix" });
        expect(undoApproval(db, maint, OTHER)).toBe(false);
        expect(readEntry(db, OTHER)?.review.status).toBe("approved");
    });

    test("an approval that came with changes is not undone here: it would lose the changes", async () => {
        const { db, maint } = await setup();
        const entry = word(COMMON, "কথা", (e) => {
            first(e.senses).definition_bn = "ঠিক করা সংজ্ঞা।";
        });
        publishEdit(db, deps, maint, {
            entryId: COMMON,
            baseN: 0,
            entry,
            summary: "fix",
            checked: true,
        });
        expect(undoApproval(db, maint, COMMON)).toBe(false);
    });
});
