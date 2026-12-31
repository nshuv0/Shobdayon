import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { buildSchemaFiles, isCompiledModuleUrl, SCHEMA_DIR_PATH } from "../../src/schema/generate";
import { createSchemaValidators, defaultSchemaSource } from "../../src/validation/schema-validator";

type Path = (string | number)[];

const fixture = (name: string): unknown =>
    JSON.parse(readFileSync(`tests/fixtures/entries/${name}.json`, "utf8"));

const parent = (root: unknown, path: Path): Record<string, unknown> => {
    let cur: unknown = root;
    for (const key of path.slice(0, -1)) cur = Reflect.get(Object(cur), key);
    return Object(cur);
};
/** Returns a copy of the fixture with `path` set to `value` (or removed when undefined). */
const mutated = (name: string, path: Path, value: unknown): unknown => {
    const root = fixture(name);
    const last = path[path.length - 1] as string | number;
    const holder = parent(root, path);
    if (value === undefined) Reflect.deleteProperty(holder, last);
    else Reflect.set(holder, last, value);
    return root;
};

const validators = createSchemaValidators();

const SHOBDAYON_SOURCE = {
    id: "shobdayon",
    name: "Shobdayon",
    url: null,
    publisher: "The Shobdayon contributors",
    license: {
        name: "Creative Commons Attribution-ShareAlike 4.0 International",
        spdx: "CC-BY-SA-4.0",
        url: "https://creativecommons.org/licenses/by-sa/4.0/",
    },
    attribution_required: true,
    attribution_text: "Shobdayon, The Shobdayon contributors, CC BY-SA 4.0",
    share_alike: true,
    commercial_use: "allowed",
    redistribution: "allowed",
    category: "original",
    accessed_at: null,
    importer: null,
    notes: "Original contributions to Shobdayon.",
};

describe("entry schema", () => {
    test("valid fixtures pass", () => {
        for (const name of ["matha", "bhalo", "with-media"]) {
            expect(validators.entry(fixture(name))).toEqual([]);
        }
    });

    test("missing required field", () => {
        const issues = validators.entry(mutated("matha", ["lemma"], undefined));
        expect(issues.some((i) => i.message.includes("lemma"))).toBe(true);
    });

    test("wrong id format", () => {
        expect(validators.entry(mutated("matha", ["id"], "bn:1")).map((i) => i.path)).toContain(
            "/id",
        );
    });

    test("entry IDs: six digits, or more without a leading zero", () => {
        const idIssues = (id: string) =>
            validators.entry({ ...Object(fixture("matha")), id }).filter((i) => i.path === "/id");
        expect(idIssues("bn:000001")).toEqual([]);
        expect(idIssues("bn:999999")).toEqual([]);
        expect(idIssues("bn:1000000")).toEqual([]);
        expect(idIssues("bn:0000001")).toHaveLength(1);
        expect(idIssues("bn:0123456")).toHaveLength(1);
    });

    test("child and relation-target IDs use the same number rule", () => {
        const form = (id: string) => [
            { id, text: "x", type: "inflection", features: [], sources: [] },
        ];
        const example = (id: string) => [
            { id, text_bn: "x", translation_en: null, origin: "original", sources: [] },
        ];
        const cases: [unknown, string][] = [
            [mutated("with-media", ["senses", 0, "id"], "bn:0000003:s1"), "/senses/0/id"],
            [mutated("matha", ["forms"], form("bn:0000001:f1")), "/forms/0/id"],
            [
                mutated("with-media", ["pronunciations", 0, "id"], "bn:0000003:p1"),
                "/pronunciations/0/id",
            ],
            [
                mutated("matha", ["senses", 0, "examples"], example("bn:0000001:s1:e1")),
                "/senses/0/examples/0/id",
            ],
            [
                mutated("with-media", ["senses", 0, "images", 0, "id"], "bn:0000003:s1:i1"),
                "/senses/0/images/0/id",
            ],
        ];
        for (const [entry, pointer] of cases) {
            expect(
                validators.entry(entry).map((i) => i.path),
                pointer,
            ).toContain(pointer);
        }
        const ety = mutated(
            "matha",
            ["etymologies"],
            [{ id: "bn:0000001:y1", text_bn: "x", text_en: null, sources: [] }],
        );
        expect(validators.entry(ety).map((i) => i.path)).toContain("/etymologies/0/id");
        const rel = mutated(
            "matha",
            ["senses", 0, "relations"],
            [
                {
                    type: "synonym",
                    target: { entry: "bn:0000002", sense: "bn:0000002:s1" },
                    sources: [],
                },
            ],
        );
        const relPaths = validators.entry(rel).map((i) => i.path);
        expect(relPaths).toContain("/senses/0/relations/0/target/entry");
        expect(relPaths).toContain("/senses/0/relations/0/target/sense");
        const big = mutated(
            "matha",
            ["senses", 0, "relations"],
            [
                {
                    type: "synonym",
                    target: { entry: "bn:1000000", sense: "bn:1000000:s1" },
                    sources: [],
                },
            ],
        );
        expect(validators.entry(big)).toEqual([]);
    });

    test("form features must be slugs", () => {
        const features = (values: string[]) =>
            validators.entry(
                mutated(
                    "matha",
                    ["forms"],
                    [
                        {
                            id: "bn:000001:f1",
                            text: "x",
                            type: "inflection",
                            features: values,
                            sources: [],
                        },
                    ],
                ),
            );
        expect(features(["locative", "first-person", "pl2"])).toEqual([]);
        for (const bad of ["Locative", "first person", "", "-x", "x-"]) {
            expect(
                features([bad]).map((i) => i.path),
                JSON.stringify(bad),
            ).toContain("/forms/0/features/0");
        }
    });

    test("blank string rejected", () => {
        const e = mutated("matha", ["senses", 0, "definition_bn"], "   ");
        expect(validators.entry(e).map((i) => i.path)).toContain("/senses/0/definition_bn");
    });

    test("unknown part of speech", () => {
        const e = mutated("matha", ["senses", 0, "part_of_speech"], "noun-ish");
        const issues = validators.entry(e);
        expect(issues).toHaveLength(1);
        expect(issues[0]?.path).toBe("/senses/0/part_of_speech");
    });

    test("unknown property rejected", () => {
        const e = mutated("matha", ["senses", 0, "synonyms"], []);
        expect(validators.entry(e).length).toBeGreaterThan(0);
    });

    test("absent nullable field rejected", () => {
        const e = mutated("matha", ["senses", 0, "definition_en"], undefined);
        expect(validators.entry(e).length).toBeGreaterThan(0);
    });

    test("links are web addresses, never scripts", () => {
        const url = (value: string) =>
            validators.entry(mutated("matha", ["sources", 0, "url"], value)).map((i) => i.path);
        expect(url("https://example.org/a")).toEqual([]);
        expect(url("HTTP://example.org/a")).toEqual([]);
        for (const bad of [
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "data:text/html,x",
            "ftp://example.org/a",
        ]) {
            expect(url(bad)).toContain("/sources/0/url");
        }
    });

    test("extensions values unconstrained", () => {
        const e = mutated("matha", ["extensions"], {
            shobdayon: { raw: "\u09DF", x: [1, { y: null }] },
        });
        expect(validators.entry(e)).toEqual([]);
    });

    test("extensions key must be a source id", () => {
        const e = mutated("matha", ["extensions"], { "Bad Key": {} });
        expect(validators.entry(e).length).toBeGreaterThan(0);
    });

    test("relation target accepts resolved and unresolved forms", () => {
        const ok = mutated(
            "matha",
            ["senses", 0, "relations"],
            [
                {
                    type: "synonym",
                    target: { entry: "bn:000002", sense: "bn:000002:s1" },
                    sources: [],
                },
                { type: "related", target: { lemma: "\u09AE\u09BE\u09A5\u09BE" }, sources: [] },
            ],
        );
        expect(validators.entry(ok)).toEqual([]);
        const bad = mutated(
            "matha",
            ["senses", 0, "relations"],
            [{ type: "related", target: { lemma: "x", entry: "bn:000002" }, sources: [] }],
        );
        expect(validators.entry(bad).length).toBeGreaterThan(0);
    });
});

describe("registry schema", () => {
    test("accepts the shobdayon source record", () => {
        expect(validators.registry([SHOBDAYON_SOURCE])).toEqual([]);
    });

    test("rejects a bad source id", () => {
        expect(validators.registry([{ ...SHOBDAYON_SOURCE, id: "Bad Id" }]).length).toBeGreaterThan(
            0,
        );
    });
});

describe("fixtures", () => {
    test("fixture files are canonical JSON", () => {
        for (const name of ["matha", "bhalo", "with-media"]) {
            const text = readFileSync(`tests/fixtures/entries/${name}.json`, "utf8");
            expect(text).toBe(`${JSON.stringify(JSON.parse(text), null, 2)}\n`);
        }
    });
});

describe("generated files", () => {
    test("generated files are up to date", () => {
        const built = buildSchemaFiles();
        for (const [name, content] of Object.entries(built)) {
            expect(readFileSync(`${SCHEMA_DIR_PATH}/${name}`, "utf8")).toBe(content);
        }
    });

    test("generated files compile under Ajv strict", () => {
        expect(() => createSchemaValidators()).not.toThrow();
    });
});

describe("compiled-binary schema source", () => {
    test("recognises compiled module URLs", () => {
        expect(isCompiledModuleUrl("file:///$bunfs/root/shobdayon")).toBe(true);
        expect(isCompiledModuleUrl("file:///%24bunfs/root/shobdayon")).toBe(true);
        expect(isCompiledModuleUrl("file:///B:/~BUN/root/shobdayon.exe")).toBe(true);
        expect(isCompiledModuleUrl("file:///home/me/shobdayon/src/schema/generate.ts")).toBe(false);
        expect(isCompiledModuleUrl(import.meta.url)).toBe(false);
    });

    test("compiled mode always uses the in-memory schemas, even if the directory exists", () => {
        expect(existsSync(SCHEMA_DIR_PATH)).toBe(true);
        expect(defaultSchemaSource(true)).toEqual(buildSchemaFiles());
        expect(defaultSchemaSource(false)).toBe(SCHEMA_DIR_PATH);
        expect(defaultSchemaSource()).toBe(SCHEMA_DIR_PATH);
    });
});
