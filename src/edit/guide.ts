import { newAudio } from "../media/items";
import type { Example, LexicalEntry, Relation, Sense, Usage } from "../schema/entry";
import { EVIDENCE, SHOBDAYON_SOURCE_ID } from "../schema/vocab";
import { attribute, editCitation } from "./attribution";
import { cleanText } from "./history";
import { NEW_ENTRY_ID } from "./proposals";

/** One small thing a person can contribute without knowing how an entry is structured. */
export type GuideTask = (typeof GUIDE_TASKS)[number];

/** What the short form asks. Every task uses a few of these; the rest stay "". */
export type GuideInput = Record<(typeof GUIDE_FIELDS)[number], string>;

export type GuideResult =
    | { ok: true; entry: LexicalEntry }
    | { ok: false; problem: "missing" | "invalidSource" | "soundMissing" | "noChange" | "exists" };

/** `new` starts a word; the others add to, or correct, one that exists. */
export const GUIDE_TASKS = [
    "variant",
    "example",
    "meaning",
    "synonym",
    "sound",
    "fix",
    "new",
] as const;

export const GUIDE_FIELDS = [
    "lemma",
    "sense",
    "value",
    "example",
    "part_of_speech",
    "form_type",
    "area",
    "register",
    "evidence",
    "source",
    "source_note",
    "audio_file",
] as const;

/** Tasks about one meaning, which has to be chosen. The others can be about the whole word. */
export const NEEDS_SENSE: ReadonlySet<GuideTask> = new Set(["example", "synonym", "fix"]);

/** The tasks that make sense for a word: a word with no meanings has nothing to add to yet. */
export function guideTasks(entry: LexicalEntry | null): GuideTask[] {
    if (entry === null) return ["new"];
    return GUIDE_TASKS.filter(
        (task) => task !== "new" && (entry.senses.length > 0 || !NEEDS_SENSE.has(task)),
    );
}

/**
 * The word with the contribution added and credited: to the contributor, or for something they
 * read, to the source they named. Not validated: run `checkEntryValue` on the result.
 */
export function guidedEntry(
    base: LexicalEntry | null,
    task: GuideTask,
    raw: GuideInput,
    username: string,
): GuideResult {
    const input = cleaned(raw);
    const problem = missingPart(base, task, input);
    if (problem !== null) return { ok: false, problem };

    const entry = base === null ? emptyEntry(input.lemma) : structuredClone(base);
    const refused = add(entry, task, input, username);
    if (refused !== null) return { ok: false, problem: refused };

    // A correction is the person's own wording, so it is never credited to a source.
    const edit =
        input.evidence === "published" && task !== "fix"
            ? { source: input.source, text: input.source_note }
            : { source: SHOBDAYON_SOURCE_ID, text: "" };
    return {
        ok: true,
        entry: attribute(
            entry,
            base,
            editCitation(edit, username, "added"),
            editCitation(edit, username, "edited"),
        ),
    };
}

/** What the form lacks, before looking at what the word already has. */
function missingPart(
    base: LexicalEntry | null,
    task: GuideTask,
    input: GuideInput,
): "missing" | "invalidSource" | "soundMissing" | null {
    if ((base === null) !== (task === "new")) return "missing";
    if (task === "new" && input.lemma === "") return "missing";
    if (task === "sound") {
        if (input.value === "" && input.audio_file === "") return "soundMissing";
    } else if (input.value === "") return "missing";
    if (NEEDS_SENSE.has(task) && input.sense === "") return "missing";
    if (input.sense !== "" && !base?.senses.some((s) => s.id === input.sense)) return "missing";
    if (task === "fix") return null;
    if (!EVIDENCE.some((e) => e === input.evidence)) return "missing";
    const named =
        input.source !== "" && input.source !== SHOBDAYON_SOURCE_ID && input.source_note !== "";
    return input.evidence === "published" && !named ? "invalidSource" : null;
}

/** Puts the contribution into `entry`; returns why not when the word already has it. */
function add(
    entry: LexicalEntry,
    task: GuideTask,
    input: GuideInput,
    username: string,
): "noChange" | "exists" | null {
    const { value } = input;
    const sense = entry.senses.find((s) => s.id === input.sense);
    switch (task) {
        case "new":
        case "meaning":
            if (entry.senses.some((s) => s.definition_bn === value)) return "exists";
            entry.senses.push(newSense(input));
            return null;
        case "fix":
            if (sense === undefined || sense.definition_bn === value) return "noChange";
            sense.definition_bn = value;
            return null;
        case "example":
            if (sense?.examples.some((e) => e.text_bn === value)) return "exists";
            sense?.examples.push(newExample(value, input, usageOf(input)));
            return null;
        case "synonym": {
            const usage = usageOf(input, { example: true });
            const same = (r: Relation): boolean =>
                r.type === "synonym" &&
                "lemma" in r.target &&
                r.target.lemma === value &&
                samePlace(r.usage, usage);
            if (value === entry.lemma || sense?.relations.some(same)) return "exists";
            sense?.relations.push({
                type: "synonym",
                target: { lemma: value },
                usage,
                sources: [],
            });
            return null;
        }
        case "variant": {
            const usage = usageOf(input, { example: true, sense: true });
            if (entry.forms.some((f) => f.text === value && samePlace(f.usage, usage))) {
                return "exists";
            }
            entry.forms.push({
                id: "",
                text: value,
                type: input.form_type as LexicalEntry["forms"][number]["type"],
                features: [],
                usage,
                sources: [],
            });
            return null;
        }
        case "sound": {
            const usage = usageOf(input, { sense: true });
            const same = entry.pronunciations.some(
                (p) => p.phonetic_bn === value && samePlace(p.usage, usage),
            );
            // Another speaker's recording of a known pronunciation is worth having.
            if (same && input.audio_file === "") return "exists";
            entry.pronunciations.push({
                id: "",
                ipa: null,
                phonetic_bn: value === "" ? null : value,
                region: null,
                audio: input.audio_file === "" ? null : newAudio(input.audio_file, username),
                usage,
                sources: [],
            });
            return null;
        }
    }
}

function newSense(input: GuideInput): Sense {
    return {
        id: "",
        part_of_speech: input.part_of_speech as Sense["part_of_speech"],
        definition_bn: input.value,
        definition_en: null,
        glosses_en: [],
        labels: [],
        examples: input.example === "" ? [] : [newExample(input.example, input)],
        relations: [],
        images: [],
        usage: usageOf(input),
        sources: [],
    };
}

/** A sentence from a publication is a quotation; one that was said or heard is not. */
function newExample(text: string, input: GuideInput, usage?: Usage): Example {
    return {
        id: "",
        text_bn: text,
        translation_en: null,
        origin: input.evidence === "published" ? "quoted" : "original",
        ...(usage === undefined ? {} : { usage }),
        sources: [],
    };
}

/** Vocabulary codes are checked by the validator, like the editor's. */
function usageOf(input: GuideInput, takes: { example?: true; sense?: true } = {}): Usage {
    const usage = { evidence: input.evidence } as Usage;
    if (input.area !== "") usage.area = input.area;
    if (input.register !== "") usage.register = input.register as NonNullable<Usage["register"]>;
    if (takes.example && input.example !== "") usage.example_bn = input.example;
    if (takes.sense && input.sense !== "") usage.sense_id = input.sense;
    return usage;
}

/** The same meaning, area and register: a second report of it would add nothing. */
function samePlace(a: Usage | undefined, b: Usage): boolean {
    return a?.sense_id === b.sense_id && a?.area === b.area && a?.register === b.register;
}

function emptyEntry(lemma: string): LexicalEntry {
    return {
        id: NEW_ENTRY_ID,
        lemma,
        language: "bn",
        senses: [],
        forms: [],
        pronunciations: [],
        etymologies: [],
        sources: [],
        review: { status: "draft" },
    };
}

function cleaned(input: GuideInput): GuideInput {
    return Object.fromEntries(
        GUIDE_FIELDS.map((name) => [name, cleanText(input[name])]),
    ) as GuideInput;
}
