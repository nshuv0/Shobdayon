import { describe, expect, test } from "bun:test";
import { writeEntry } from "../../src/db/entries";
import { entryFromForm, formFromEntry } from "../../src/edit/form";
import {
    GUIDE_FIELDS,
    GUIDE_TASKS,
    type GuideInput,
    type GuideTask,
    guidedEntry,
    guideTasks,
} from "../../src/edit/guide";
import { approveProposal, saveProposal } from "../../src/edit/proposals";
import { reviewRevision } from "../../src/edit/revision";
import { publishEdit } from "../../src/edit/words";
import type { LexicalEntry } from "../../src/schema/entry";
import { editDb, editDeps, makeUser, plain } from "../helpers/edit";
import { first, loadFixture } from "../helpers/factory";

const ADDED = { source: "shobdayon", note: "Added by alice" };
const S1 = "bn:000001:s1";

const base = (): LexicalEntry => plain(loadFixture("matha.json"));

function input(over: Partial<GuideInput> = {}): GuideInput {
    const blank = Object.fromEntries(GUIDE_FIELDS.map((k) => [k, ""])) as GuideInput;
    return { ...blank, evidence: "personal", form_type: "alternative", ...over };
}

/** The entry a task makes; fails the test when it is refused. */
function made(task: GuideTask, over: Partial<GuideInput>, from: LexicalEntry | null = base()) {
    const r = guidedEntry(from, task, input(over), "alice");
    if (!r.ok) throw new Error(r.problem);
    return r.entry;
}

function problem(task: GuideTask, over: Partial<GuideInput>, from: LexicalEntry | null = base()) {
    const r = guidedEntry(from, task, input(over), "alice");
    return r.ok ? null : r.problem;
}

describe("guidedEntry", () => {
    test("a variant is a form of one meaning, with where and how it is said", () => {
        const e = made("variant", {
            value: " মাতা ",
            sense: S1,
            example: "আমার মাতা ব্যথা করে।",
            area: "ঢাকা",
            register: "colloquial",
        });
        expect(e.forms).toEqual([
            {
                id: "",
                text: "মাতা",
                type: "alternative",
                features: [],
                usage: {
                    evidence: "personal",
                    area: "ঢাকা",
                    register: "colloquial",
                    example_bn: "আমার মাতা ব্যথা করে।",
                    sense_id: S1,
                },
                sources: [ADDED],
            },
        ]);
        expect(e.senses).toEqual(base().senses);
    });

    test("an example and a synonym go to the chosen meaning only", () => {
        const example = made("example", { value: "মাথা তোলো।", sense: S1 });
        expect(first(example.senses).examples).toEqual([
            {
                id: "",
                text_bn: "মাথা তোলো।",
                translation_en: null,
                origin: "original",
                usage: { evidence: "personal" },
                sources: [ADDED],
            },
        ]);
        expect(example.senses[1]).toEqual(base().senses[1] as LexicalEntry["senses"][number]);
        const synonym = made("synonym", { value: "মস্তক", sense: S1 });
        expect(first(synonym.senses).relations).toEqual([
            {
                type: "synonym",
                target: { lemma: "মস্তক" },
                usage: { evidence: "personal" },
                sources: [ADDED],
            },
        ]);
    });

    test("something read is credited to its source, and its sentence is a quotation", () => {
        const e = made("example", {
            value: "মাথা তোলো।",
            sense: S1,
            evidence: "published",
            source: "test-book",
            source_note: "পৃ. ১২",
        });
        const ex = first(first(e.senses).examples);
        expect(ex.origin).toBe("quoted");
        expect(ex.sources).toEqual([{ source: "test-book", note: "পৃ. ১২" }]);
    });

    test("a correction changes one definition and keeps the citations it had", () => {
        const from = base();
        first(from.senses).sources = [{ source: "test-book" }];
        const e = made("fix", { value: "দেহের উপরের অংশ।", sense: S1, evidence: "" }, from);
        expect(first(e.senses).definition_bn).toBe("দেহের উপরের অংশ।");
        expect(first(e.senses).sources).toEqual([
            { source: "test-book" },
            { source: "shobdayon", note: "Edited by alice" },
        ]);
        expect(first(from.senses).definition_bn).toBe(first(base().senses).definition_bn);
    });

    test("a recording alone is a pronunciation, credited to the uploader", () => {
        const e = made("sound", { audio_file: "ab/cd.opus" });
        expect(first(e.pronunciations)).toMatchObject({
            phonetic_bn: null,
            audio: { file: "ab/cd.opus", contributor: "alice" },
        });
    });

    test("refuses what is incomplete", () => {
        expect(problem("variant", {})).toBe("missing");
        expect(problem("variant", { value: "ক", evidence: "" })).toBe("missing");
        expect(problem("variant", { value: "ক", evidence: "rumour" })).toBe("missing");
        expect(problem("variant", { value: "ক", sense: "bn:000002:s1" })).toBe("missing");
        for (const task of ["example", "synonym", "fix"] as const) {
            expect(problem(task, { value: "ক" })).toBe("missing");
        }
        expect(problem("sound", {})).toBe("soundMissing");
        expect(problem("new", { value: "অর্থ" }, null)).toBe("missing");
        expect(problem("new", { lemma: "ক", value: "অর্থ" })).toBe("missing");
        const read = { value: "ক", evidence: "published" };
        expect(problem("variant", read)).toBe("invalidSource");
        expect(problem("variant", { ...read, source: "test-book" })).toBe("invalidSource");
        expect(problem("variant", { ...read, source: "shobdayon", source_note: "১" })).toBe(
            "invalidSource",
        );
    });

    test("refuses what the word already has, but not the same form from another area", () => {
        const from = made("variant", { value: "মাতা", area: "ঢাকা" });
        expect(problem("variant", { value: "মাতা", area: "ঢাকা" }, from)).toBe("exists");
        expect(problem("variant", { value: "মাতা", area: "সিলেট" }, from)).toBeNull();
        expect(problem("synonym", { value: "মাথা", sense: S1 })).toBe("exists");
        const definition = first(base().senses).definition_bn ?? "";
        expect(problem("fix", { value: definition, sense: S1 })).toBe("noChange");
        expect(problem("meaning", { value: definition })).toBe("exists");
        const sound = made("sound", { value: "মাথা" });
        expect(problem("sound", { value: "মাথা" }, sound)).toBe("exists");
        expect(problem("sound", { value: "মাথা", audio_file: "ab/cd.opus" }, sound)).toBeNull();
    });

    test("a word without meanings offers only what needs none", () => {
        expect(guideTasks(null)).toEqual(["new"]);
        expect(guideTasks({ ...base(), senses: [] })).toEqual(["variant", "meaning", "sound"]);
        expect(guideTasks(base())).toEqual(GUIDE_TASKS.filter((x) => x !== "new"));
    });
});

describe("saving a guided contribution", () => {
    const answers: Record<GuideTask, Partial<GuideInput>> = {
        variant: { value: "মাতা", sense: S1, area: "ঢাকা", example: "মাতা ঘোরে।" },
        example: { value: "মাথা ঘোরে।", sense: S1 },
        meaning: { value: "কোনো দলের প্রধান।", part_of_speech: "noun", example: "সে দলের মাথা।" },
        synonym: { value: "মস্তক", sense: S1, register: "formal" },
        sound: { value: "মাথা", area: "সিলেট" },
        fix: { value: "দেহের উপরের অংশ।", sense: S1 },
        new: { lemma: "ডগা", value: "আগা।", part_of_speech: "noun", example: "গাছের ডগা।" },
    };
    for (const task of GUIDE_TASKS) {
        test(`${task}: passes the validator, gets IDs, and goes live when approved`, async () => {
            const db = editDb();
            const deps = editDeps();
            const alice = await makeUser(db, "alice");
            const maint = await makeUser(db, "maint", "maintainer");
            if (task !== "new") writeEntry(db, base());
            const p = saveProposal(db, deps, alice, {
                entryId: task === "new" ? null : "bn:000001",
                baseN: 0,
                entry: made(task, answers[task], task === "new" ? null : base()),
                summary: task,
            });
            if (!p.ok) throw new Error(JSON.stringify(p));
            const r = approveProposal(
                db,
                maint,
                p.proposal.id,
                {
                    revision: reviewRevision(p.proposal, 0),
                    note: null,
                    checked: false,
                    confirmChanged: false,
                },
                deps,
            );
            expect(r.ok).toBe(true);
            db.$client.close();
        });
    }

    test("an outdated form does not overwrite a newer correction", async () => {
        const db = editDb();
        const deps = editDeps();
        const maint = await makeUser(db, "maint", "maintainer");
        writeEntry(db, base());
        const fix = (value: string) =>
            publishEdit(db, deps, maint, {
                entryId: "bn:000001",
                baseN: 0,
                entry: made("fix", { value, sense: S1 }),
                summary: "fix",
                checked: false,
            });
        expect(fix("প্রথম।").ok).toBe(true);
        expect(fix("দ্বিতীয়।".normalize("NFC"))).toEqual({ ok: false, reason: "stale" });
        db.$client.close();
    });

    test("the full and simple editors keep the usage of every kind of item", () => {
        let e = base();
        for (const task of ["variant", "example", "synonym", "sound"] as const) {
            e = made(task, { ...answers[task], register: "colloquial", area: "ঢাকা" }, e);
        }
        first(e.senses).usage = { area: "ঢাকা" };
        // Saved items have IDs; a blank one would count as new.
        first(e.forms).id = "bn:000001:f1";
        first(e.pronunciations).id = "bn:000001:p1";
        first(first(e.senses).examples).id = `${S1}:e1`;
        for (const view of ["full", "simple"]) {
            const form = new FormData();
            form.set("view", view);
            for (const [name, value] of formFromEntry(e)) {
                const hidden = /\[sources\]|\[relations\]|\[usage_/u.test(name);
                if (view === "full" || !hidden) form.set(name, value);
            }
            expect(entryFromForm(form, e)).toEqual(e);
        }
    });
});
