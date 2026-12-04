import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LexicalEntry } from "../../src/schema/entry";
import { canonicalizeEntry } from "../../src/store/canonical";
import { entryIdToPath, pathToEntryId } from "../../src/store/paths";
import { decodeEntry, listEntryFiles, readEntryFiles } from "../../src/store/read";

const FIXTURE = join(import.meta.dir, "../fixtures/entries/matha.json");

async function loadMatha(): Promise<{ text: string; entry: LexicalEntry }> {
    const text = await Bun.file(FIXTURE).text();
    return { text, entry: JSON.parse(text) as LexicalEntry };
}

describe("entryIdToPath", () => {
    test("maps ids to bucketed paths", () => {
        expect(entryIdToPath("bn:000001")).toBe("entries/000/bn-000001.json");
        expect(entryIdToPath("bn:123456")).toBe("entries/123/bn-123456.json");
        expect(entryIdToPath("bn:1234567")).toBe("entries/1234/bn-1234567.json");
    });
    test("throws on invalid id", () => {
        expect(() => entryIdToPath("bn:1")).toThrow();
        expect(() => entryIdToPath("xx:000001")).toThrow();
    });
    test("no extra leading zeros beyond six digits", () => {
        expect(() => entryIdToPath("bn:0000001")).toThrow();
        expect(() => entryIdToPath("bn:0123456")).toThrow();
        expect(entryIdToPath("bn:1000000")).toBe("entries/1000/bn-1000000.json");
        expect(entryIdToPath("bn:999999")).toBe("entries/999/bn-999999.json");
    });
});

describe("pathToEntryId", () => {
    test("round-trips", () => {
        for (const id of ["bn:000001", "bn:123456", "bn:999999", "bn:1000000", "bn:1234567"]) {
            expect(pathToEntryId(entryIdToPath(id))).toBe(id);
        }
    });
    test("rejects wrong bucket, wrong name, wrong case", () => {
        expect(pathToEntryId("entries/001/bn-000001.json")).toBeNull();
        expect(pathToEntryId("entries/000/README.md")).toBeNull();
        expect(pathToEntryId("entries/000/bn-000001.JSON")).toBeNull();
        expect(pathToEntryId("entries/000/bn-0000001.json")).toBeNull();
    });
});

describe("listEntryFiles / readEntryFiles", () => {
    test("lists everything except .gitkeep, sorted", async () => {
        const dir = await mkdtemp(join(tmpdir(), "shobdayon-store-"));
        try {
            await mkdir(join(dir, "entries/000"), { recursive: true });
            await writeFile(join(dir, "entries/.gitkeep"), "");
            await writeFile(join(dir, "entries/000/bn-000001.json"), "{}");
            await writeFile(join(dir, "entries/000/.DS_Store"), "x");
            expect(await listEntryFiles(dir)).toEqual([
                { file: "entries/000/.DS_Store", regular: true },
                { file: "entries/000/bn-000001.json", regular: true },
            ]);
            const seen: string[] = [];
            for await (const raw of readEntryFiles(dir)) {
                seen.push(`${raw.file}:${raw.bytes.length}`);
            }
            expect(seen).toEqual(["entries/000/.DS_Store:1", "entries/000/bn-000001.json:2"]);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
    test("surfaces symlinks, broken symlinks and FIFOs as non-regular files", async () => {
        const dir = await mkdtemp(join(tmpdir(), "shobdayon-store-"));
        try {
            await mkdir(join(dir, "entries/000"), { recursive: true });
            await mkdir(join(dir, "elsewhere"), { recursive: true });
            await writeFile(join(dir, "elsewhere/real.json"), "{}");
            await symlink(
                join(dir, "elsewhere/real.json"),
                join(dir, "entries/000/bn-000001.json"),
            );
            await symlink(join(dir, "nowhere.json"), join(dir, "entries/000/bn-000002.json"));
            await symlink(join(dir, "elsewhere"), join(dir, "entries/001"));
            await symlink(join(dir, "elsewhere/real.json"), join(dir, "entries/.gitkeep"));
            const fifo = Bun.spawnSync(["mkfifo", join(dir, "entries/000/bn-000003.json")]);
            const expected = [
                { file: "entries/.gitkeep", regular: false },
                { file: "entries/000/bn-000001.json", regular: false },
                { file: "entries/000/bn-000002.json", regular: false },
                ...(fifo.success ? [{ file: "entries/000/bn-000003.json", regular: false }] : []),
                { file: "entries/001", regular: false },
            ];
            expect(await listEntryFiles(dir)).toEqual(expected);
            const seen: string[] = [];
            for await (const raw of readEntryFiles(dir)) seen.push(raw.file);
            expect(seen).toEqual([]);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
    test("missing entries dir yields empty list", async () => {
        const dir = await mkdtemp(join(tmpdir(), "shobdayon-store-"));
        try {
            expect(await listEntryFiles(dir)).toEqual([]);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});

describe("decodeEntry", () => {
    const enc = new TextEncoder();
    test("BOM-prefixed JSON", () => {
        const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('{"a":1}')]);
        const r = decodeEntry(bytes);
        expect(r).toEqual({ ok: true, value: { a: 1 }, hadBom: true });
    });
    test("plain JSON has no BOM", () => {
        expect(decodeEntry(enc.encode("[1]"))).toEqual({ ok: true, value: [1], hadBom: false });
    });
    test("invalid UTF-8 fails", () => {
        expect(decodeEntry(new Uint8Array([0xff, 0xfe, 0x7b])).ok).toBe(false);
    });
    test("invalid JSON fails", () => {
        expect(decodeEntry(enc.encode("{")).ok).toBe(false);
    });
    test("duplicate key is reported with its pointer", () => {
        const text = '{"senses":[{"definition_en":"head","definition_en":null}]}';
        expect(decodeEntry(enc.encode(text))).toEqual({
            ok: false,
            issues: [
                {
                    path: "/senses/0/definition_en",
                    message: 'Duplicate key "definition_en" at /senses/0.',
                },
            ],
        });
    });
    test("duplicate keys are found at the root, deep, and through escapes", () => {
        const text = '{"a":1,"x":[[{"k~/":1,"k~\\/":2}]],"\\u0061":3}';
        const r = decodeEntry(enc.encode(text));
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.issues).toEqual([
            { path: "/x/0/0/k~0~1", message: 'Duplicate key "k~/" at /x/0/0.' },
            { path: "/a", message: 'Duplicate key "a" at the document root.' },
        ]);
    });
    test("equal keys in different objects are fine", () => {
        const text = '{"a":{"k":1},"b":{"k":1},"c":[{"k":1},{"k":2}]}';
        expect(decodeEntry(enc.encode(text)).ok).toBe(true);
    });
    test("numbers that cannot be represented exactly are reported", () => {
        const text = '{"extensions":{"x":{"n":12345678901234567890,"m":[1e400]}}}';
        const r = decodeEntry(enc.encode(text));
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.issues).toEqual([
            {
                path: "/extensions/x/n",
                message:
                    "Number 12345678901234567890 at /extensions/x/n cannot be represented exactly; store it as a string.",
            },
            {
                path: "/extensions/x/m/0",
                message:
                    "Number 1e400 at /extensions/x/m/0 cannot be represented exactly; store it as a string.",
            },
        ]);
    });
    test("integers beyond the safe range and lossy decimals are reported", () => {
        for (const n of [
            "9007199254740992",
            "-9007199254740993",
            "0.30000000000000001",
            "1e-400",
        ]) {
            expect(decodeEntry(enc.encode(`[${n}]`)).ok, n).toBe(false);
        }
    });
    test("value-equal re-spellings are not reported", () => {
        for (const n of [
            "1.0",
            "1e2",
            "0.1",
            "-0",
            "1E+2",
            "9007199254740991",
            "-12.50",
            "2.5e-3",
        ]) {
            expect(decodeEntry(enc.encode(`[${n}]`)).ok, n).toBe(true);
        }
    });
});

describe("canonicalizeEntry", () => {
    test("canonical output is stable", async () => {
        const { text, entry } = await loadMatha();
        expect(canonicalizeEntry(entry)).toBe(text);
    });
    test("idempotent", async () => {
        const { entry } = await loadMatha();
        const once = canonicalizeEntry(entry);
        expect(canonicalizeEntry(JSON.parse(once) as LexicalEntry)).toBe(once);
    });
    test("reorders keys", async () => {
        const { entry } = await loadMatha();
        const { review, ...rest } = entry;
        const shuffled = { review, ...rest } as LexicalEntry;
        const out = canonicalizeEntry(shuffled);
        expect(out.indexOf('"id"')).toBeLessThan(out.indexOf('"lemma"'));
        expect(out.indexOf('"lemma"')).toBeLessThan(out.indexOf('"review"'));
    });
    test("reorders keys inside nullable and union branches", async () => {
        const { entry } = await loadMatha();
        const sense = entry.senses[0];
        if (!sense) throw new Error("fixture has no sense");
        const rel = {
            sources: [],
            target: { sense: "bn:000002:s1", entry: "bn:000002" },
            type: "synonym",
        };
        const e = { ...entry, senses: [{ ...sense, relations: [rel] }] } as unknown as LexicalEntry;
        const out = canonicalizeEntry(e);
        expect(out.indexOf('"type"')).toBeLessThan(out.indexOf('"target"'));
        expect(out.indexOf('"target"')).toBeLessThan(
            out.indexOf('"sources": []', out.indexOf('"target"')),
        );
        expect(out.indexOf('"entry": "bn:000002"')).toBeLessThan(
            out.indexOf('"sense": "bn:000002:s1"'),
        );
    });
    test("union and nullable branches keep all data and schema order", async () => {
        const { entry } = await loadMatha();
        const sense = entry.senses[0];
        if (!sense) throw new Error("fixture has no sense");
        const lemma = "\u09AE\u09BE\u09A5\u09BE";
        const relations = [
            { type: "synonym", target: { lemma }, sources: [] },
            { type: "synonym", target: { entry: "bn:000002" }, sources: [] },
        ];
        const pron = {
            sources: [],
            audio: { sources: [], contributor: null, file: "000/bn-000001-p1.opus" },
            region: null,
            phonetic_bn: null,
            ipa: "x",
            id: "bn:000001:p1",
        };
        const e = {
            ...entry,
            senses: [{ ...sense, relations }],
            pronunciations: [pron],
        } as unknown as LexicalEntry;
        const parsed = JSON.parse(canonicalizeEntry(e));
        expect(parsed.senses[0].relations[0].target).toEqual({ lemma });
        expect(parsed.senses[0].relations[1].target).toEqual({ entry: "bn:000002" });
        expect(Object.keys(parsed.pronunciations[0])).toEqual([
            "id",
            "ipa",
            "phonetic_bn",
            "region",
            "audio",
            "sources",
        ]);
        expect(Object.keys(parsed.pronunciations[0].audio)).toEqual([
            "file",
            "contributor",
            "sources",
        ]);
    });
    test("NFC applied outside extensions", async () => {
        const { entry } = await loadMatha();
        const out = canonicalizeEntry({ ...entry, lemma: "ময়" });
        expect(JSON.parse(out).lemma).toBe("ময়");
    });
    test("extensions untouched", async () => {
        const { entry } = await loadMatha();
        const out = canonicalizeEntry({
            ...entry,
            extensions: { shobdayon: { z: "য়", a: 1 } },
        });
        expect(out.indexOf('"z"')).toBeLessThan(out.indexOf('"a"'));
        expect(out).toContain("য়");
        expect(JSON.parse(out).extensions.shobdayon.z).toBe("য়");
    });
    test("text preserved (ZWJ)", async () => {
        const { entry } = await loadMatha();
        const lemma = "র\u200D্যাব";
        expect(JSON.parse(canonicalizeEntry({ ...entry, lemma })).lemma).toBe(lemma);
    });
    test("ends with single LF, no BOM", async () => {
        const { entry } = await loadMatha();
        const out = canonicalizeEntry(entry);
        expect(out.endsWith("}\n")).toBe(true);
        expect(out.charCodeAt(0)).toBe(0x7b);
    });
});
