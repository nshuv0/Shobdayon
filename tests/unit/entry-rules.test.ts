import { describe, expect, test } from "bun:test";
import type {
    Citation,
    Example,
    Form,
    Image,
    LexicalEntry,
    Pronunciation,
    Usage,
} from "../../src/schema/entry";
import { checkEntry, type EntryContext } from "../../src/validation/entry-rules";
import { walkTextFields } from "../../src/validation/text-fields";
import type { Finding } from "../../src/validation/types";
import { FINDING_CODES, FINDING_SEVERITY } from "../../src/validation/types";
import {
    defaultSources,
    externalSource,
    first,
    loadFixture,
    makeEntry,
    restrictedSource,
} from "../helpers/factory";

function makeCtx(over: Partial<EntryContext> = {}): EntryContext {
    const sources = defaultSources();
    sources.set(restrictedSource.id, restrictedSource);
    sources.set(externalSource.id, externalSource);
    return { file: "000/bn-000001.json", sources, mediaExists: () => true, ...over };
}

const codes = (findings: Finding[]) => findings.map((f) => f.code);
const find = (findings: Finding[], code: string) => findings.find((f) => f.code === code);

const shobdayon = { source: "shobdayon" };
const book = { source: "test-book" };

function makeExample(over: Partial<Example> = {}): Example {
    return {
        id: "bn:000001:s1:e1",
        text_bn: "আমার মাথা ব্যথা করছে।",
        translation_en: null,
        origin: "original",
        sources: [],
        ...over,
    };
}

function makeImage(over: Partial<Image> = {}): Image {
    return {
        id: "bn:000001:s1:i1",
        file: "000/bn-000001-i1.webp",
        caption_bn: null,
        author: null,
        license: { name: "CC BY-SA 4.0", spdx: "CC-BY-SA-4.0", url: null },
        original_url: null,
        sources: [shobdayon],
        ...over,
    };
}

function makePron(over: Partial<Pronunciation> = {}): Pronunciation {
    return {
        id: "bn:000001:p1",
        ipa: null,
        phonetic_bn: null,
        region: null,
        audio: { file: "000/bn-000001-p1.opus", contributor: null, sources: [shobdayon] },
        sources: [],
        ...over,
    };
}

function withSense(e: LexicalEntry, patch: (s: LexicalEntry["senses"][number]) => void): void {
    patch(first(e.senses));
}

describe("checkEntry: clean entries", () => {
    test("valid মাথা has no findings", () => {
        expect(checkEntry(makeEntry(), makeCtx())).toEqual([]);
    });
    test("multi-POS ভালো fixture has no findings", () => {
        expect(checkEntry(loadFixture("bhalo.json"), makeCtx())).toEqual([]);
    });
    test("media fixture has no findings", () => {
        expect(checkEntry(loadFixture("with-media.json"), makeCtx())).toEqual([]);
    });
});

describe("checkEntry: provenance", () => {
    test("example inherits provenance from sense", () => {
        const e = makeEntry((e) => {
            e.sources = [];
            withSense(e, (s) => {
                s.sources = [shobdayon];
                s.examples = [makeExample()];
            });
        });
        const paths = checkEntry(e, makeCtx())
            .filter((f) => f.code === "missing-provenance")
            .map((f) => f.path);
        expect(paths.filter((p) => p.startsWith("/senses/0"))).toEqual([]);
    });
    test("example inherits from entry", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.sources = [];
                s.examples = [makeExample()];
            });
        });
        expect(checkEntry(e, makeCtx())).toEqual([]);
    });
    test("no provenance anywhere", () => {
        const e = makeEntry((e) => {
            e.sources = [];
        });
        const f = find(checkEntry(e, makeCtx()), "missing-provenance");
        expect(f?.path).toBe("/senses/0");
        expect(f?.severity).toBe("error");
    });
    test("relation inherits", () => {
        const e = makeEntry((e) => {
            e.sources = [];
            withSense(e, (s) => {
                s.sources = [shobdayon];
                s.relations = [{ type: "related", target: { lemma: "x" }, sources: [] }];
            });
        });
        const paths = checkEntry(e, makeCtx())
            .filter((f) => f.code === "missing-provenance")
            .map((f) => f.path);
        expect(paths.filter((p) => p.startsWith("/senses/0"))).toEqual([]);
    });
    test("form, pronunciation and etymology need an effective citation", () => {
        const e = makeEntry((e) => {
            e.sources = [];
            withSense(e, (s) => {
                s.sources = [shobdayon];
            });
            e.forms = [
                {
                    id: "bn:000001:f1",
                    text: "মাথা\u09DF",
                    type: "inflection",
                    features: [],
                    sources: [],
                },
            ];
            e.etymologies = [{ id: "bn:000001:y1", text_bn: "x", text_en: null, sources: [] }];
        });
        const paths = checkEntry(e, makeCtx())
            .filter((f) => f.code === "missing-provenance")
            .map((f) => f.path);
        expect(paths).toContain("/forms/0");
        expect(paths).toContain("/etymologies/0/sources");
    });
    test("etymology needs its own citation; it does not inherit from the entry", () => {
        const e = makeEntry((e) => {
            e.sources = [shobdayon];
            e.etymologies = [
                { id: "bn:000001:y1", text_bn: "x", text_en: null, sources: [] },
                { id: "bn:000001:y2", text_bn: "y", text_en: null, sources: [book] },
            ];
        });
        expect(checkEntry(e, makeCtx()).filter((f) => f.code === "missing-provenance")).toEqual([
            {
                code: "missing-provenance",
                severity: "error",
                file: "000/bn-000001.json",
                entry_id: "bn:000001",
                path: "/etymologies/0/sources",
                message: "Etymology needs its own citation; etymologies do not inherit provenance.",
            },
        ]);
    });
    test("quoted example needs own external citation", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.sources = [book];
                s.examples = [makeExample({ origin: "quoted", sources: [shobdayon] })];
            });
        });
        const f = find(checkEntry(e, makeCtx()), "example-citation");
        expect(f?.path).toBe("/senses/0/examples/0");
    });
    test("quoted example with own external citation passes", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.examples = [makeExample({ origin: "quoted", sources: [book] })];
            });
        });
        expect(checkEntry(e, makeCtx())).toEqual([]);
    });
});

describe("checkEntry: media", () => {
    test("audio without own sources", () => {
        const e = makeEntry((e) => {
            e.pronunciations = [
                makePron({ audio: { file: "a.opus", contributor: null, sources: [] } }),
            ];
        });
        expect(find(checkEntry(e, makeCtx()), "missing-provenance")?.path).toBe(
            "/pronunciations/0/audio/sources",
        );
    });
    test("image without own sources", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.images = [makeImage({ sources: [] })];
            });
        });
        expect(find(checkEntry(e, makeCtx()), "missing-provenance")?.path).toBe(
            "/senses/0/images/0/sources",
        );
    });
    test("image licence not compatible", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.images = [
                    makeImage({ license: { name: "NC", spdx: "CC-BY-NC-SA-4.0", url: null } }),
                ];
            });
        });
        const f = find(checkEntry(e, makeCtx()), "image-license");
        expect(f?.severity).toBe("warning");
    });
    test("image null spdx", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.images = [makeImage({ license: { name: "?", spdx: null, url: null } })];
            });
        });
        expect(codes(checkEntry(e, makeCtx()))).toContain("image-license");
    });
    const audioWith = (file: string) =>
        makeEntry((e) => {
            e.pronunciations = [
                makePron({ audio: { file, contributor: null, sources: [shobdayon] } }),
            ];
        });
    test("audio path traversal", () => {
        expect(codes(checkEntry(audioWith("../x.opus"), makeCtx()))).toContain("audio-path");
    });
    test("audio absolute, backslash, wrong extension", () => {
        for (const file of ["/x.opus", "a\\b.opus", "x.mp3"]) {
            expect(codes(checkEntry(audioWith(file), makeCtx()))).toContain("audio-path");
        }
    });
    test("audio extension is case-insensitive", () => {
        expect(checkEntry(audioWith("000/X.OGG"), makeCtx())).toEqual([]);
    });
    test("audio missing file", () => {
        const ctx = makeCtx({ mediaExists: () => false });
        expect(codes(checkEntry(audioWith("000/x.opus"), ctx))).toContain("audio-missing");
    });
    test("invalid audio path does not consult mediaExists", () => {
        const ctx = makeCtx({ mediaExists: () => false });
        expect(codes(checkEntry(audioWith("x.mp3"), ctx))).not.toContain("audio-missing");
    });
    test("image missing file", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.images = [makeImage()];
            });
        });
        const ctx = makeCtx({ mediaExists: () => false });
        expect(codes(checkEntry(e, ctx))).toContain("image-missing");
    });
    test("image bad path", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.images = [makeImage({ file: "a/../b.gif" })];
            });
        });
        expect(codes(checkEntry(e, makeCtx()))).toContain("image-path");
    });
});

describe("checkEntry: structure", () => {
    test("child id out of scope", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.id = "bn:000009:s1";
            });
        });
        expect(codes(checkEntry(e, makeCtx()))).toContain("child-id-scope");
    });
    test("example id must sit under its sense", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.examples = [makeExample({ id: "bn:000001:s2:e1" })];
            });
        });
        expect(codes(checkEntry(e, makeCtx()))).toContain("child-id-scope");
    });
    test("empty meaning", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.definition_bn = null;
                s.glosses_en = [];
            });
        });
        expect(find(checkEntry(e, makeCtx()), "empty-meaning")?.path).toBe("/senses/0");
    });
    test("approved entry with no senses", () => {
        const e = makeEntry((e) => {
            e.senses = [];
            e.review = {
                status: "approved",
                reviewed_by: "x",
                reviewed_at: "2026-01-01T00:00:00Z",
            };
        });
        expect(codes(checkEntry(e, makeCtx()))).toContain("no-senses");
    });
    test("draft entry with no senses ok", () => {
        const e = makeEntry((e) => {
            e.senses = [];
        });
        expect(codes(checkEntry(e, makeCtx()))).not.toContain("no-senses");
    });
    test("pronunciation with nothing", () => {
        const e = makeEntry((e) => {
            e.pronunciations = [makePron({ audio: null, sources: [shobdayon] })];
        });
        expect(find(checkEntry(e, makeCtx()), "schema")?.path).toBe("/pronunciations/0");
    });
    test("etymology with no text", () => {
        const e = makeEntry((e) => {
            e.etymologies = [
                { id: "bn:000001:y1", text_bn: null, text_en: null, sources: [shobdayon] },
            ];
        });
        expect(find(checkEntry(e, makeCtx()), "schema")?.path).toBe("/etymologies/0");
    });
});

describe("checkEntry: sources and review", () => {
    test("unknown source", () => {
        const e = makeEntry((e) => {
            e.sources = [{ source: "nope" }];
        });
        const f = find(checkEntry(e, makeCtx()), "unknown-source");
        expect(f?.path).toBe("/sources/0/source");
    });
    test("unknown source inside audio", () => {
        const e = makeEntry((e) => {
            e.pronunciations = [
                makePron({
                    audio: { file: "a.opus", contributor: null, sources: [{ source: "nope" }] },
                }),
            ];
        });
        expect(find(checkEntry(e, makeCtx()), "unknown-source")?.path).toBe(
            "/pronunciations/0/audio/sources/0/source",
        );
    });
    test("unknown extensions key", () => {
        const e = makeEntry((e) => {
            e.extensions = { nope: { a: 1 } };
        });
        expect(find(checkEntry(e, makeCtx()), "unknown-source")?.path).toBe("/extensions/nope");
    });
    test("restricted source warns", () => {
        const e = makeEntry((e) => {
            e.sources = [{ source: "test-restricted" }];
        });
        expect(find(checkEntry(e, makeCtx()), "restricted-source")?.severity).toBe("warning");
    });
    test("approved without reviewer", () => {
        const e = makeEntry((e) => {
            e.review = { status: "approved" };
        });
        const f = find(checkEntry(e, makeCtx()), "review-incomplete");
        expect(f?.severity).toBe("warning");
    });
    test("unknown label warns", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.labels = ["made-up"];
            });
        });
        const f = find(checkEntry(e, makeCtx()), "unknown-label");
        expect(f?.severity).toBe("warning");
        expect(f?.path).toBe("/senses/0/labels/0");
    });
    test("non-Bengali lemma warns", () => {
        const e = makeEntry((e) => {
            e.lemma = "head";
        });
        expect(codes(checkEntry(e, makeCtx()))).toContain("lemma-script");
    });
});

describe("checkEntry: Unicode", () => {
    test("precomposed \u09DF is not NFC", () => {
        const e = makeEntry((e) => {
            e.lemma = "ম\u09DF";
        });
        expect(find(checkEntry(e, makeCtx()), "not-nfc")?.path).toBe("/lemma");
    });
    test("decomposed ো is not NFC", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.definition_bn = "\u0995\u09C7\u09BE";
            });
        });
        expect(codes(checkEntry(e, makeCtx()))).toContain("not-nfc");
    });
    test("র\u200D্যাব with ZWJ passes", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.definition_bn = "র\u200D্যাব";
            });
        });
        expect(checkEntry(e, makeCtx())).toEqual([]);
    });
    test("stray ZWSP warns", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.definition_bn = "ক\u200Bখ";
            });
        });
        const f = find(checkEntry(e, makeCtx()), "unicode-suspicious");
        expect(f?.severity).toBe("warning");
    });
    test("a lemma of only U+200B is flagged", () => {
        const e = makeEntry((e) => {
            e.lemma = "\u200B";
        });
        expect(codes(checkEntry(e, makeCtx()))).toContain("unicode-suspicious");
    });
    test("replacement char errors", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.definition_bn = "ক�";
            });
        });
        expect(find(checkEntry(e, makeCtx()), "unicode-invalid")?.severity).toBe("error");
    });
    test("newline allowed only in notes", () => {
        const ok = makeEntry((e) => {
            e.editorial_note = "a\nb";
        });
        expect(codes(checkEntry(ok, makeCtx()))).not.toContain("unicode-invalid");
        const bad = makeEntry((e) => {
            withSense(e, (s) => {
                s.definition_bn = "a\nb";
            });
        });
        expect(codes(checkEntry(bad, makeCtx()))).toContain("unicode-invalid");
    });
    test("paragraph break in a note is clean; double space still warns", () => {
        const ok = makeEntry((e) => {
            e.editorial_note = "First paragraph.\n\nSecond paragraph.";
        });
        expect(checkEntry(ok, makeCtx())).toEqual([]);
        const spaced = makeEntry((e) => {
            e.editorial_note = "First  paragraph.";
        });
        expect(checkEntry(spaced, makeCtx())).toEqual([
            {
                code: "unicode-suspicious",
                severity: "warning",
                file: "000/bn-000001.json",
                entry_id: "bn:000001",
                path: "/editorial_note",
                message: "Text contains suspicious characters (repeated-spaces).",
            },
        ]);
    });
    test("extensions content exempt", () => {
        const e = makeEntry((e) => {
            e.extensions = { shobdayon: { raw: "\u09DF\u200B" } };
        });
        const c = codes(checkEntry(e, makeCtx()));
        expect(c).not.toContain("unicode-suspicious");
        expect(c).not.toContain("not-nfc");
        expect(c).not.toContain("unicode-invalid");
    });
});

describe("walkTextFields", () => {
    test("skips $schema and extensions, flags multiline notes", () => {
        const e = makeEntry((e) => {
            e.extensions = { shobdayon: { raw: "x" } };
        });
        const fields = [...walkTextFields(e)];
        expect(fields.some((f) => f.path === "/$schema")).toBe(false);
        expect(fields.some((f) => f.path.startsWith("/extensions"))).toBe(false);
        expect(fields.find((f) => f.path === "/editorial_note")?.multiline).toBe(true);
        expect(fields.find((f) => f.path === "/lemma")?.multiline).toBe(false);
        expect(fields.some((f) => f.path === "/senses/0/glosses_en/0")).toBe(true);
    });
});

describe("FINDING_CODES", () => {
    test("covers every finding code once", () => {
        expect(FINDING_CODES.length).toBe(26);
        expect(new Set(FINDING_CODES).size).toBe(26);
    });
});

const where = (findings: Finding[], code: string, path: string) =>
    findings.filter((f) => f.code === code && f.path === path);

describe("checkEntry: regression guards", () => {
    const noProv = (e: LexicalEntry) => {
        e.sources = [];
        for (const s of e.senses) s.sources = [];
    };
    test("example with no provenance anywhere", () => {
        const e = makeEntry((e) => {
            noProv(e);
            withSense(e, (s) => {
                s.examples = [makeExample()];
            });
        });
        const f = where(checkEntry(e, makeCtx()), "missing-provenance", "/senses/0/examples/0");
        expect(f.length).toBe(1);
        expect(f[0]?.severity).toBe("error");
    });
    test("relation with no provenance anywhere", () => {
        const e = makeEntry((e) => {
            noProv(e);
            withSense(e, (s) => {
                s.relations = [{ type: "related", target: { lemma: "x" }, sources: [] }];
            });
        });
        const f = where(checkEntry(e, makeCtx()), "missing-provenance", "/senses/0/relations/0");
        expect(f.length).toBe(1);
        expect(f[0]?.severity).toBe("error");
    });
    test("pronunciation with no provenance anywhere", () => {
        const e = makeEntry((e) => {
            noProv(e);
            e.pronunciations = [makePron({ ipa: "x" })];
        });
        const f = where(checkEntry(e, makeCtx()), "missing-provenance", "/pronunciations/0");
        expect(f.length).toBe(1);
        expect(f[0]?.severity).toBe("error");
    });
    test("example does not inherit from an uncited sense when a sibling sense is cited", () => {
        const e = makeEntry((e) => {
            e.sources = [];
            const [s1, s2] = e.senses;
            if (s1 === undefined || s2 === undefined) throw new Error("fixture changed");
            s1.sources = [];
            s1.examples = [makeExample()];
            s2.sources = [shobdayon];
        });
        expect(
            where(checkEntry(e, makeCtx()), "missing-provenance", "/senses/0/examples/0").length,
        ).toBe(1);
        expect(where(checkEntry(e, makeCtx()), "missing-provenance", "/senses/0").length).toBe(1);
    });
    test("adapted example citing only shobdayon", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.examples = [makeExample({ origin: "adapted", sources: [shobdayon] })];
            });
        });
        const f = where(checkEntry(e, makeCtx()), "example-citation", "/senses/0/examples/0");
        expect(f.length).toBe(1);
        expect(f[0]?.severity).toBe("error");
    });
    test("rejected entry without reviewer", () => {
        const e = makeEntry((e) => {
            e.review = { status: "rejected" };
        });
        const f = where(checkEntry(e, makeCtx()), "review-incomplete", "/review");
        expect(f.length).toBe(1);
        expect(f[0]?.severity).toBe("warning");
    });
    test("approved entry missing only reviewed_at", () => {
        const e = makeEntry((e) => {
            e.review = { status: "approved", reviewed_by: "someone" };
        });
        expect(where(checkEntry(e, makeCtx()), "review-incomplete", "/review").length).toBe(1);
    });
    test("approved entry with full review is clean", () => {
        const e = makeEntry((e) => {
            e.review = {
                status: "approved",
                reviewed_by: "someone",
                reviewed_at: "2026-01-01T00:00:00Z",
            };
        });
        expect(codes(checkEntry(e, makeCtx()))).not.toContain("review-incomplete");
    });
    test("prohibited source is restricted", () => {
        const banned = {
            ...restrictedSource,
            id: "test-banned",
            redistribution: "prohibited" as const,
        };
        const ctx = makeCtx({ sources: new Map([...makeCtx().sources, [banned.id, banned]]) });
        const e = makeEntry((e) => {
            e.sources = [{ source: "test-banned" }];
        });
        const f = where(checkEntry(e, ctx), "restricted-source", "/sources/0/source");
        expect(f.length).toBe(1);
        expect(f[0]?.severity).toBe("warning");
    });
    test("restricted source in extensions", () => {
        const e = makeEntry((e) => {
            e.extensions = { "test-restricted": { raw: "x" } };
        });
        const f = where(
            checkEntry(e, makeCtx()),
            "restricted-source",
            "/extensions/test-restricted",
        );
        expect(f.length).toBe(1);
        expect(f[0]?.severity).toBe("warning");
    });
    test("allowed source in extensions is clean", () => {
        const e = makeEntry((e) => {
            e.extensions = { "test-book": { raw: "x" } };
        });
        expect(checkEntry(e, makeCtx())).toEqual([]);
    });
    test("out-of-scope image id", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.images = [makeImage({ id: "bn:000001:s2:i1" })];
            });
        });
        const f = where(checkEntry(e, makeCtx()), "child-id-scope", "/senses/0/images/0/id");
        expect(f.length).toBe(1);
        expect(f[0]?.severity).toBe("error");
    });
    test("out-of-scope pronunciation id", () => {
        const e = makeEntry((e) => {
            e.pronunciations = [makePron({ id: "bn:000009:p1" })];
        });
        expect(
            where(checkEntry(e, makeCtx()), "child-id-scope", "/pronunciations/0/id").length,
        ).toBe(1);
    });
    test("sense with only definition_en has meaning", () => {
        const e = makeEntry((e) => {
            withSense(e, (s) => {
                s.definition_bn = null;
                s.definition_en = "head";
                s.glosses_en = [];
            });
        });
        expect(codes(checkEntry(e, makeCtx()))).not.toContain("empty-meaning");
    });
    test("path and severity of code-only cases", () => {
        const ctx = makeCtx();
        const img = (file: string, license?: Image["license"]) =>
            makeEntry((e) => {
                withSense(e, (s) => {
                    s.images = [makeImage({ file, ...(license ? { license } : {}) })];
                });
            });
        const nullSpdx = checkEntry(img("000/a.webp", { name: "?", spdx: null, url: null }), ctx);
        expect(
            where(nullSpdx, "image-license", "/senses/0/images/0/license/spdx")[0]?.severity,
        ).toBe("warning");
        expect(
            where(checkEntry(img("../a.webp"), ctx), "image-path", "/senses/0/images/0/file")[0]
                ?.severity,
        ).toBe("error");
        const audio = makeEntry((e) => {
            e.pronunciations = [
                makePron({ audio: { file: "x.mp3", contributor: null, sources: [shobdayon] } }),
            ];
        });
        expect(
            where(checkEntry(audio, ctx), "audio-path", "/pronunciations/0/audio/file")[0]
                ?.severity,
        ).toBe("error");
        const ns = makeEntry((e) => {
            e.senses = [];
            e.review = { status: "review" };
        });
        expect(where(checkEntry(ns, ctx), "no-senses", "/senses")[0]?.severity).toBe("error");
        const lemma = makeEntry((e) => {
            e.lemma = "head";
        });
        expect(where(checkEntry(lemma, ctx), "lemma-script", "/lemma")[0]?.severity).toBe(
            "warning",
        );
    });
});

describe("FINDING_SEVERITY", () => {
    test("matches the documented severities", () => {
        const errors = [
            "json-parse",
            "schema",
            "duplicate-id",
            "child-id-scope",
            "unknown-source",
            "missing-provenance",
            "empty-meaning",
            "no-senses",
            "example-citation",
            "relation-target",
            "relation-self",
            "audio-missing",
            "audio-path",
            "image-missing",
            "image-path",
            "unicode-invalid",
            "not-nfc",
        ];
        const warnings = [
            "duplicate-lemma",
            "possible-duplicate",
            "unicode-suspicious",
            "lemma-script",
            "unresolved-relation",
            "restricted-source",
            "image-license",
            "review-incomplete",
            "unknown-label",
        ];
        expect(errors.length).toBe(17);
        expect(warnings.length).toBe(9);
        for (const c of errors) expect(Reflect.get(FINDING_SEVERITY, c)).toBe("error");
        for (const c of warnings) expect(Reflect.get(FINDING_SEVERITY, c)).toBe("warning");
        expect(Object.keys(FINDING_SEVERITY).sort()).toEqual([...errors, ...warnings].sort());
    });
});

describe("usage", () => {
    const usageCtx = makeCtx({
        sources: new Map([...defaultSources(), [externalSource.id, externalSource]]),
    });
    const S1 = "bn:000001:s1";
    const form = (usage: Usage, id = "bn:000001:f1"): Form => ({
        id,
        text: "মাতা",
        type: "alternative",
        features: [],
        usage,
        sources: [],
    });
    const check = (patch: (e: LexicalEntry) => void) => checkEntry(makeEntry(patch), usageCtx);

    test("a form may name a meaning, and an example or pronunciation that form", () => {
        const found = check((e) => {
            e.forms = [form({ sense_id: S1, example_bn: "মাতা ঘোরে।" })];
            first(e.senses).examples = [makeExample({ usage: { form_id: "bn:000001:f1" } })];
            e.pronunciations = [makePron({ usage: { form_id: "bn:000001:f1", sense_id: S1 } })];
        });
        expect(found).toEqual([]);
    });

    test("links to a removed meaning or form, or to a form of another meaning, are errors", () => {
        const found = check((e) => {
            e.forms = [
                form({ sense_id: "bn:000001:s9" }),
                form({ sense_id: "bn:000001:s2" }, "bn:000001:f2"),
            ];
            first(e.senses).examples = [
                makeExample({ usage: { form_id: "bn:000001:f9" } }),
                makeExample({ id: `${S1}:e2`, usage: { form_id: "bn:000001:f2" } }),
            ];
        });
        expect(found.map((f) => [f.code, f.severity, f.path])).toEqual([
            ["schema", "error", "/senses/0/examples/0/usage/form_id"],
            ["schema", "error", "/senses/0/examples/1/usage/form_id"],
            ["schema", "error", "/forms/0/usage/sense_id"],
        ]);
    });

    test("fields that do not belong to the item are errors", () => {
        const found = check((e) => {
            first(e.senses).usage = { sense_id: S1, example_bn: "ক" };
            e.forms = [form({ form_id: "bn:000001:f1" })];
        });
        expect(found.map((f) => f.path)).toEqual([
            "/senses/0/usage/sense_id",
            "/senses/0/usage/example_bn",
            "/forms/0/usage/form_id",
        ]);
    });

    test("published usage needs its own reusable source", () => {
        const published = (sources: Citation[]) =>
            check((e) => {
                e.forms = [{ ...form({ evidence: "published" }), sources }];
            });
        const found = published([shobdayon]);
        expect(found.map((f) => [f.code, f.severity, f.path])).toEqual([
            ["missing-provenance", "error", "/forms/0/sources"],
        ]);
        expect(published([book])).toEqual([]);
    });
});
