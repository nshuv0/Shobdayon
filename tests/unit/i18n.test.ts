import { describe, expect, test } from "bun:test";
import { listAudit } from "../../src/auth/audit";
import { registerUser, type User } from "../../src/auth/users";
import { type Connection, openDatabase } from "../../src/db/open";
import {
    applyImport,
    exportTexts,
    type Lang,
    placeholders,
    planImport,
    setText,
    setTexts,
    TextStore,
} from "../../src/text/i18n";

async function setup(): Promise<{ db: Connection; user: User }> {
    const db = openDatabase(":memory:");
    const r = await registerUser(db, {
        username: "editor",
        email: "editor@example.org",
        password: "correct horse battery",
    });
    if (!r.ok) throw new Error("user");
    return { db, user: r.user };
}

function load(db: Connection, lang: Lang, json: unknown, user: User | null = null): TextStore {
    const planned = planImport(db, lang, json);
    if (!planned.ok) throw new Error(JSON.stringify(planned.errors));
    applyImport(db, null, planned.plan, user);
    return TextStore.load(db, { strict: true });
}

describe("import and lookup", () => {
    test("nested files flatten to dotted keys and placeholders are filled", async () => {
        const { db } = await setup();
        const store = load(db, "en", { search: { count: "{count} words", title: "Search" } });
        expect(store.get("en", "search.title")).toBe("Search");
        expect(store.get("en", "search.count", { count: "12" })).toBe("12 words");
        expect(store.keys()).toEqual(["search.count", "search.title"]);
    });

    test("files that are not nested text are refused with the path", async () => {
        const { db } = await setup();
        expect(planImport(db, "en", { a: 1 })).toEqual({
            ok: false,
            errors: [{ path: "/a", problem: "not-text" }],
        });
        expect(planImport(db, "en", { a: { b: " " } })).toEqual({
            ok: false,
            errors: [{ path: "/a/b", problem: "blank" }],
        });
        expect(planImport(db, "en", [])).toEqual({
            ok: false,
            errors: [{ path: "", problem: "not-object" }],
        });
    });

    test("the file wins: keys missing from it are removed, changed texts updated", async () => {
        const { db } = await setup();
        load(db, "en", { a: "A", b: "B", c: "C" });
        const planned = planImport(db, "en", { a: "A", b: "B2", d: "D" });
        if (!planned.ok) throw new Error("plan");
        expect(planned.plan.added).toEqual(["d"]);
        expect(planned.plan.changed).toEqual(["b"]);
        expect(planned.plan.removed).toEqual(["c"]);
        applyImport(db, null, planned.plan, null);
        const store = TextStore.load(db, { strict: true });
        expect(store.keys()).toEqual(["a", "b", "d"]);
        expect(store.get("en", "b")).toBe("B2");
    });

    test("placeholder differences between languages are reported", async () => {
        const { db } = await setup();
        load(db, "en", { n: "{count} words" });
        const planned = planImport(db, "bn", { n: "শব্দ" });
        if (!planned.ok) throw new Error("plan");
        expect(applyImport(db, null, planned.plan, null).placeholderWarnings).toEqual(["n"]);
    });

    test("a missing key shows the key, or throws when strict", async () => {
        const { db } = await setup();
        load(db, "en", { a: "A" });
        expect(TextStore.load(db, { strict: false }).get("bn", "a")).toBe("a");
        expect(() => TextStore.load(db, { strict: true }).get("bn", "a")).toThrow();
    });

    test("export round-trips through import with no changes", async () => {
        const { db } = await setup();
        load(db, "bn", { z: "শেষ", a: { b: "খ", a: "ক" } });
        const text = exportTexts(db, "bn");
        expect(text).toBe(
            '{\n    "a": {\n        "a": "ক",\n        "b": "খ"\n    },\n    "z": "শেষ"\n}\n',
        );
        const again = planImport(db, "bn", JSON.parse(text));
        if (!again.ok) throw new Error("plan");
        expect([again.plan.added, again.plan.changed, again.plan.removed]).toEqual([[], [], []]);
    });
});

describe("setText", () => {
    test("saves, updates memory and is logged", async () => {
        const { db, user } = await setup();
        const store = load(db, "en", { n: "{count} words" });
        const base = store.row("n", "en")?.updatedAt ?? "";
        const later = new Date(Date.now() + 1000);
        expect(
            setText(
                db,
                store,
                user,
                { key: "n", lang: "en", text: "{count} entries", baseUpdatedAt: base },
                later,
            ),
        ).toBeNull();
        expect(store.get("en", "n", { count: "3" })).toBe("3 entries");
        expect(TextStore.load(db).get("en", "n", { count: "3" })).toBe("3 entries");
        const { entries } = listAudit(db, { action: "text.change", limit: 5, offset: 0 });
        expect(entries[0]?.details).toEqual({
            key: "n",
            lang: "en",
            before: "{count} words",
            after: "{count} entries",
        });
    });

    test("refuses lost placeholders, blank text, unknown keys and stale saves", async () => {
        const { db, user } = await setup();
        const store = load(db, "en", { n: "{count} words" });
        const base = store.row("n", "en")?.updatedAt ?? "";
        const save = (key: string, text: string, baseUpdatedAt = base) =>
            setText(db, store, user, { key, lang: "en", text, baseUpdatedAt });
        expect(save("n", "words")).toBe("placeholders");
        expect(save("n", "  ")).toBe("blank");
        expect(save("nope", "x")).toBe("unknown-key");
        expect(save("n", "{count} items", "2000-01-01T00:00:00.000Z")).toBe("stale");
    });
});

describe("setTexts", () => {
    async function both() {
        const { db, user } = await setup();
        load(db, "en", { n: "{count} words", m: "Line one\nLine two" });
        const store = load(db, "bn", { n: "{count}টি শব্দ", m: "এক\nদুই" });
        const at = (key: string, lang: Lang) => store.row(key, lang)?.updatedAt ?? "";
        const cells = (key: string, bn: string, en: string) => [
            { lang: "bn" as const, text: bn, baseUpdatedAt: at(key, "bn") },
            { lang: "en" as const, text: en, baseUpdatedAt: at(key, "en") },
        ];
        return { db, user, store, cells };
    }

    test("saves only the language that changed", async () => {
        const { db, user, store, cells } = await both();
        const r = setTexts(db, store, user, "n", cells("n", "{count}টি শব্দ", "{count} entries"));
        expect([...r]).toEqual([
            ["bn", "unchanged"],
            ["en", null],
        ]);
        expect(store.get("en", "n")).toBe("{count} entries");
        const { entries } = listAudit(db, { action: "text.change", limit: 5, offset: 0 });
        expect(entries).toHaveLength(1);
    });

    test("a browser's CR LF line breaks are not a change, and are stored as LF", async () => {
        const { db, user, store, cells } = await both();
        const same = setTexts(db, store, user, "m", cells("m", "এক\r\nদুই", "Line one\r\nLine two"));
        expect([...same.values()]).toEqual(["unchanged", "unchanged"]);
        setTexts(db, store, user, "m", cells("m", "এক\r\nতিন", "Line one\r\nLine two"));
        expect(store.get("bn", "m")).toBe("এক\nতিন");
    });

    test("one language can be refused while the other is saved", async () => {
        const { db, user, store, cells } = await both();
        const r = setTexts(db, store, user, "n", cells("n", "শব্দ", "{count} entries"));
        expect([...r]).toEqual([
            ["bn", "placeholders"],
            ["en", null],
        ]);
        expect(store.get("bn", "n")).toBe("{count}টি শব্দ");
    });
});

test("placeholders lists names once, sorted", () => {
    expect(placeholders("{b} and {a} and {b}")).toEqual(["a", "b"]);
});
