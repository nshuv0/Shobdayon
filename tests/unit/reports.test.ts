import { describe, expect, test } from "bun:test";
import { deleteAccount, type User } from "../../src/auth/users";
import { writeEntry } from "../../src/db/entries";
import type { Connection } from "../../src/db/open";
import {
    addReply,
    approveReport,
    closeReport,
    createReport,
    editReport,
    getReport,
    linkText,
    listReplies,
    listReports,
    openReportsFor,
    type ReportInput,
    reopenReport,
    reportCounts,
    setReplyHidden,
    setReportHidden,
} from "../../src/reports/reports";
import { editDb, makeUser, PASSWORD, plain } from "../helpers/edit";
import { first, makeEntry } from "../helpers/factory";

const PAGE = { limit: 50, offset: 0 };

type People = { db: Connection; alice: User; bob: User; maint: User };

async function setup(): Promise<People> {
    const db = editDb();
    writeEntry(db, plain(makeEntry()));
    return {
        db,
        alice: await makeUser(db, "alice"),
        bob: await makeUser(db, "bob"),
        maint: await makeUser(db, "maint", "maintainer"),
    };
}

function input(over: Partial<ReportInput> = {}): ReportInput {
    return { type: "word", title: "Wrong meaning", body: "It means head.", entryId: null, ...over };
}

function create(db: Connection, author: User | null, over: Partial<ReportInput> = {}): number {
    const r = createReport(db, author, input(over));
    if (!r.ok) throw new Error(r.problems.join());
    return r.id;
}

const titles = (db: Connection, viewer: User | null, opts: object = {}) =>
    listReports(db, viewer, { view: "open", ...PAGE, ...opts }).reports.map((r) => r.title);

describe("createReport", () => {
    test("a signed-in person's report is public at once, with their name", async () => {
        const { db, alice } = await setup();
        const id = create(db, alice, { entryId: "bn:000001" });
        const report = getReport(db, null, id);
        expect(report?.state).toBe("open");
        expect(report?.authorName).toBe("alice");
        expect(report?.entryId).toBe("bn:000001");
        expect(titles(db, null)).toEqual(["Wrong meaning"]);
    });

    test("a visitor's report is seen only by maintainers until one approves it", async () => {
        const { db, alice, maint } = await setup();
        const id = create(db, null);
        for (const viewer of [null, alice]) {
            expect(getReport(db, viewer, id)).toBeNull();
            expect(titles(db, viewer)).toEqual([]);
            expect(titles(db, viewer, { view: "waiting" })).toEqual([]);
        }
        expect(getReport(db, maint, id)?.state).toBe("waiting");
        expect(titles(db, maint, { view: "waiting" })).toEqual(["Wrong meaning"]);

        expect(approveReport(db, alice, id)).toBe(false);
        expect(approveReport(db, maint, id)).toBe(true);
        const report = getReport(db, null, id);
        expect(report?.state).toBe("open");
        expect(report?.visitor).toBe(true);
        expect(report?.authorName).toBeNull();
    });

    test("a public link is optional, editable and removable", async () => {
        const { db, alice } = await setup();
        const id = create(db, alice, { url: " https://example.org/word " });
        expect(getReport(db, null, id)?.url).toBe("https://example.org/word");
        expect(editReport(db, alice, id, input({ url: "http://example.org/source" })).ok).toBe(
            true,
        );
        expect(getReport(db, null, id)?.url).toBe("http://example.org/source");
        expect(editReport(db, alice, id, input({ url: " " })).ok).toBe(true);
        expect(getReport(db, null, id)?.url).toBeNull();
    });

    test("rejects unsupported, misleading and oversized links", async () => {
        const { db, alice } = await setup();
        for (const url of [
            "/word/1/",
            "javascript:alert(1)",
            "https://",
            "https://user:pass@example.org",
            "https://example.org/\u202e",
            `https://example.org/${"a".repeat(2048)}`,
        ]) {
            expect(createReport(db, alice, input({ url }))).toEqual({
                ok: false,
                problems: ["url"],
            });
        }
    });

    test("names every problem with what was typed", async () => {
        const { db, alice } = await setup();
        const problems = (over: Partial<ReportInput>) => {
            const r = createReport(db, alice, input(over));
            return r.ok ? [] : r.problems;
        };
        expect(problems({ type: "nonsense", title: " ", body: "\u200c" })).toEqual([
            "type",
            "title",
            "body",
        ]);
        expect(problems({ title: "x".repeat(121) })).toEqual(["titleLong"]);
        expect(problems({ body: "x".repeat(4001) })).toEqual(["bodyLong"]);
        expect(problems({ entryId: "bn:999999" })).toEqual(["word"]);
    });

    test("cleans text: NFC, one-line title, no hidden direction changes, ZWNJ kept", async () => {
        const { db, alice } = await setup();
        const id = create(db, alice, {
            title: "  \u09af\u09bc \n two\u202e ",
            body: "a\r\nb\u0007\u200cc",
        });
        const report = getReport(db, null, id);
        expect(report?.title).toBe("\u09af\u09bc two");
        expect(report?.body).toBe("a\nb\u200cc");
    });
});

describe("editReport", () => {
    test("only the author edits, and only while it is open", async () => {
        const { db, alice, bob, maint } = await setup();
        const id = create(db, alice);
        const next = input({ title: "Better title" });
        expect(editReport(db, bob, id, next)).toEqual({ ok: false, problems: [] });
        expect(editReport(db, maint, id, next)).toEqual({ ok: false, problems: [] });
        expect(editReport(db, alice, id, input({ title: "" }))).toEqual({
            ok: false,
            problems: ["title"],
        });
        expect(editReport(db, alice, id, next)).toEqual({ ok: true, id });
        expect(getReport(db, null, id)?.title).toBe("Better title");
        closeReport(db, maint, id, "fixed");
        expect(editReport(db, alice, id, input())).toEqual({ ok: false, problems: [] });
    });

    test("nobody owns a visitor's report", async () => {
        const { db, alice, maint } = await setup();
        const id = create(db, null);
        approveReport(db, maint, id);
        expect(editReport(db, alice, id, input({ title: "Mine now" })).ok).toBe(false);
        expect(closeReport(db, alice, id, "withdrawn")).toBe(false);
    });
});

describe("closing", () => {
    test("the outcome must match the current category", async () => {
        const { db, alice, maint } = await setup();
        for (const type of ["idea", "missing"]) {
            const id = create(db, alice, { type });
            expect(closeReport(db, maint, id, "fixed")).toBe(false);
            expect(closeReport(db, maint, id, "unconfirmed")).toBe(false);
            expect(closeReport(db, maint, id, "implemented")).toBe(true);
            expect(getReport(db, null, id)?.closeReason).toBe("implemented");
        }
        const id = create(db, alice, { type: "site" });
        expect(closeReport(db, maint, id, "implemented")).toBe(false);
        expect(closeReport(db, maint, id, "unconfirmed")).toBe(true);
    });

    test("maintainers close with a reason and reopen", async () => {
        const { db, alice, maint } = await setup();
        const id = create(db, alice);
        expect(closeReport(db, maint, id, "nonsense")).toBe(false);
        expect(closeReport(db, maint, id, "duplicate")).toBe(true);
        const closed = getReport(db, null, id);
        expect(closed?.state).toBe("closed");
        expect(closed?.closeReason).toBe("duplicate");
        expect(closed?.closedByName).toBe("maint");
        expect(titles(db, null)).toEqual([]);
        expect(titles(db, null, { view: "closed" })).toEqual(["Wrong meaning"]);
        expect(reopenReport(db, alice, id)).toBe(false);
        expect(reopenReport(db, maint, id)).toBe(true);
        expect(getReport(db, null, id)?.closeReason).toBeNull();
    });

    test("an author may only withdraw their own; others may not close it", async () => {
        const { db, alice, bob } = await setup();
        const id = create(db, alice);
        expect(closeReport(db, bob, id, "withdrawn")).toBe(false);
        expect(closeReport(db, alice, id, "fixed")).toBe(false);
        expect(closeReport(db, alice, id, "withdrawn")).toBe(true);
        expect(getReport(db, null, id)?.closeReason).toBe("withdrawn");
    });

    test("a waiting report cannot be closed, which would publish it", async () => {
        const { db, maint } = await setup();
        const id = create(db, null);
        expect(closeReport(db, maint, id, "fixed")).toBe(false);
        expect(getReport(db, null, id)).toBeNull();
    });
});

describe("replies", () => {
    test("signed-in people reply, oldest first, and the list counts them", async () => {
        const { db, alice, bob } = await setup();
        const id = create(db, alice);
        expect(addReply(db, bob, id, "  Same here. ")).toBe(true);
        expect(addReply(db, alice, id, "Thanks")).toBe(true);
        expect(addReply(db, bob, id, "  ")).toBe(false);
        expect(addReply(db, bob, id, "x".repeat(4001))).toBe(false);
        expect(listReplies(db, null, id).map((r) => [r.authorName, r.body])).toEqual([
            ["bob", "Same here."],
            ["alice", "Thanks"],
        ]);
        expect(first(listReports(db, null, { view: "open", ...PAGE }).reports).replies).toBe(2);
    });

    test("nobody replies to or reads replies of a report they cannot see", async () => {
        const { db, alice, maint } = await setup();
        const id = create(db, null);
        expect(addReply(db, alice, id, "hello")).toBe(false);
        expect(addReply(db, maint, id, "Checking this")).toBe(true);
        expect(listReplies(db, alice, id)).toEqual([]);
    });
});

describe("hiding", () => {
    test("a hidden report disappears for everyone but maintainers, who can restore it", async () => {
        const { db, alice, maint } = await setup();
        const id = create(db, alice, { entryId: "bn:000001" });
        expect(setReportHidden(db, alice, id, true)).toBe(false);
        expect(setReportHidden(db, maint, id, true)).toBe(true);
        expect(getReport(db, null, id)).toBeNull();
        expect(getReport(db, alice, id)).toBeNull();
        expect(titles(db, null)).toEqual([]);
        expect(titles(db, alice, { view: "hidden" })).toEqual([]);
        expect(openReportsFor(db, "bn:000001")).toEqual([]);
        expect(titles(db, maint)).toEqual([]);
        expect(titles(db, maint, { view: "hidden" })).toEqual(["Wrong meaning"]);
        expect(setReportHidden(db, maint, id, false)).toBe(true);
        expect(titles(db, null)).toEqual(["Wrong meaning"]);
    });

    test("restoring a hidden visitor report does not publish it", async () => {
        const { db, maint } = await setup();
        const id = create(db, null);
        setReportHidden(db, maint, id, true);
        setReportHidden(db, maint, id, false);
        expect(getReport(db, null, id)).toBeNull();
    });

    test("a hidden reply is neither shown nor counted, except to maintainers", async () => {
        const { db, alice, bob, maint } = await setup();
        const id = create(db, alice);
        addReply(db, bob, id, "spam");
        const reply = first(listReplies(db, maint, id));
        expect(setReplyHidden(db, alice, id, reply.id, true)).toBe(false);
        expect(setReplyHidden(db, maint, id + 1, reply.id, true)).toBe(false);
        expect(setReplyHidden(db, maint, id, reply.id, true)).toBe(true);
        expect(listReplies(db, null, id)).toEqual([]);
        expect(listReplies(db, maint, id).map((r) => r.hidden)).toEqual([true]);
        expect(first(listReports(db, null, { view: "open", ...PAGE }).reports).replies).toBe(0);
    });
});

describe("linkText", () => {
    test("shows Bangla addresses readable and leaves out the scheme", () => {
        const url = new URL("https://bn.wiktionary.org/wiki/\u0985\u0993\u09b8\u09ce").href;
        expect(linkText(url)).toBe("bn.wiktionary.org/wiki/\u0985\u0993\u09b8\u09ce");
        expect(linkText("http://example.org/")).toBe("example.org");
        expect(linkText("https://example.org/a/?q=1#b")).toBe("example.org/a/?q=1#b");
    });

    test("keeps spaces, separators, invisible characters and broken codes encoded", () => {
        for (const path of ["a%20b", "a%2Fb", "a%E2%80%AEb", "a%FFb", "100%"]) {
            expect(linkText(`https://example.org/${path}`)).toBe(`example.org/${path}`);
        }
        expect(linkText("https://example.org/%E0%A6%95%20%E0%A6%96")).toBe(
            "example.org/\u0995%20\u0996",
        );
    });
});

describe("lists", () => {
    test("newest first, by type and by text, where % and _ are ordinary characters", async () => {
        const { db, alice } = await setup();
        create(db, alice, { title: "First 100%" });
        create(db, alice, { title: "Second", body: "about 1000 things", type: "idea" });
        expect(titles(db, null)).toEqual(["Second", "First 100%"]);
        expect(titles(db, null, { type: "idea" })).toEqual(["Second"]);
        expect(titles(db, null, { q: "100%" })).toEqual(["First 100%"]);
        expect(titles(db, null, { q: "ABOUT" })).toEqual(["Second"]);
        expect(listReports(db, null, { view: "open", limit: 1, offset: 0 }).total).toBe(2);
    });

    test("counts leave hidden reports out", async () => {
        const { db, alice, maint } = await setup();
        create(db, alice);
        setReportHidden(db, maint, create(db, alice), true);
        closeReport(db, maint, create(db, alice), "fixed");
        create(db, null);
        expect(reportCounts(db)).toEqual({ open: 1, closed: 1, waiting: 1 });
    });

    test("a word names its open reports only", async () => {
        const { db, alice, maint } = await setup();
        const open = create(db, alice, { entryId: "bn:000001", title: "Open one" });
        closeReport(db, maint, create(db, alice, { entryId: "bn:000001" }), "fixed");
        create(db, null, { entryId: "bn:000001" });
        create(db, alice);
        expect(openReportsFor(db, "bn:000001")).toEqual([{ id: open, title: "Open one" }]);
    });

    test("a deleted account's report stays, without the name, and is not a visitor's", async () => {
        const { db, alice } = await setup();
        const id = create(db, alice);
        expect(await deleteAccount(db, alice, PASSWORD)).toBeNull();
        const report = getReport(db, null, id);
        expect(report?.authorName).toBeNull();
        expect(report?.visitor).toBe(false);
    });
});
