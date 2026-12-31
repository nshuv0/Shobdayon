import type { Form, Pronunciation, Relation } from "../../../src/schema/entry";
import { slugOf } from "./data";

/** A table of forms: a label column, then up to five columns. Labels are interface text keys. */
export type FormTable = { columns: FormColumn[]; groups: FormRow[][] };
export type FormColumn = { title?: string; label: string[] };
export type FormRow = { label: string[]; cells: Form[][] };
/** `any` when the forms do not differ by style; otherwise one set of tables for each style. */
export type FormTables = { any: FormTable[]; styles: { style: Style; tables: FormTable[] }[] };

type Style = (typeof STYLES)[number];
type Placed = { form: Form; row: string[]; columns: string[] };

const STYLES = ["chalit", "sadhu"] as const;
const COLUMNS = 5;
const PERSONS = new Map([
    ["first-person", "আমি"],
    ["second-person-familiar", "তুমি"],
    ["second-person-informal", "তুই"],
    ["polite", "আপনি"],
    ["third-person", "সে"],
]);
/** Present, past and future each form one group of rows. */
const TENSES = [
    ["simple-present", "present-continuous", "present-perfect", "present-imperative"],
    ["simple-past", "past-continuous", "habitual-past", "pluperfect"],
    ["simple-future", "future-imperative"],
];
const VERBAL_NOUN = ["verbal-noun", "verbal-noun genitive"];
const NON_FINITE = ["perfective", "progressive", "conditional"];
const CASES = ["nominative", "objective", "genitive", "locative"];
/** Other names sources give the objective. */
const SAME_CASE = new Map([
    ["accusative", "objective"],
    ["dative", "objective"],
]);
const NUMBERS = ["singular", "plural"];
const NOUN = new Set([...CASES, ...SAME_CASE.keys(), ...NUMBERS, "definite", "indefinite"]);
const DEGREES = ["positive", "comparative", "superlative"];
const GENDERS = ["masculine", "feminine", "common-gender"];

/**
 * Every form in a table: verbs by tense and person, other words by number and case. A form whose
 * labels fit no table is listed under those labels, so none is left out. `linked` forms have their
 * own pronunciation.
 */
export function formTables(forms: readonly Form[], linked: ReadonlySet<string> = new Set()) {
    const verb: Placed[] = [];
    const nonFinite: Placed[] = [];
    const nouns: Placed[] = [];
    const degrees: Placed[] = [];
    const genders: Placed[] = [];
    const rest: Form[] = [];
    const listed = joinLabels(forms, linked);
    const isObjective = (f: Form) =>
        f.features.includes("objective") || f.features.includes("accusative");
    const objective = new Set(listed.filter(isObjective).map((f) => f.text));
    for (const form of listed) {
        const place = form.type === "inflection" ? placeForm(form, objective) : null;
        if (place === null) rest.push(form);
        else ({ verb, nonFinite, nouns, degrees, genders })[place.table].push({ form, ...place });
    }
    const verbTables = (style: Style): FormTable[] => {
        const of = (list: Placed[]) => list.filter((p) => inStyle(p.form, style));
        return [
            ...table(of(verb), linked, [...PERSONS.keys()], TENSES),
            ...table(of(nonFinite), linked, [...VERBAL_NOUN, ...NON_FINITE]),
        ];
    };
    const styled = [...verb, ...nonFinite].some((p) => styleOf(p.form) !== null);
    const any = [
        ...table(nouns, linked, CASES),
        ...table(degrees, linked, DEGREES),
        ...table(genders, linked, GENDERS),
        ...restTables(rest, linked),
    ];
    const out: FormTables = {
        any: styled ? any : [...verbTables("chalit"), ...any],
        styles: styled ? STYLES.map((style) => ({ style, tables: verbTables(style) })) : [],
    };
    return out;
}

/** Group readings, keeping all the speakers and their credits. */
export function readings(prons: readonly Pronunciation[]) {
    const groups = Map.groupBy(prons, (p) =>
        JSON.stringify([p.ipa, p.phonetic_bn, p.region, p.usage]),
    );
    return [...groups.values()].map((group) => {
        const audio = new Map<string, NonNullable<Pronunciation["audio"]>>();
        for (const { audio: a } of group)
            if (a) audio.set(JSON.stringify([a.file, a.contributor]), a);
        return { ...group[0], recordings: [...audio.values()] };
    });
}

/** A link may lead to a specific meaning. Keep a bare lemma readable until resolved. */
export function relatedWord(target: Relation["target"], lemmas: ReadonlyMap<string, string>) {
    if ("lemma" in target) return { text: target.lemma, href: null };
    const sense = target.sense?.split(":").at(-1);
    return {
        text: lemmas.get(target.entry) ?? target.entry,
        href: `/word/${slugOf(target.entry)}/${sense ? `#${sense}` : ""}`,
    };
}

// #region Placing forms
/** What makes a form worth showing again beside the same spelling: where it is said, a recording. */
function formKey(form: Form, linked: ReadonlySet<string>): string {
    return JSON.stringify([form.text, form.usage, linked.has(form.id) ? form.id : null]);
}

function uniqueForms(forms: readonly Form[], linked: ReadonlySet<string>): Form[] {
    const unique = new Map<string, Form>();
    for (const form of forms) {
        const key = formKey(form, linked);
        if (!unique.has(key)) unique.set(key, form);
    }
    return [...unique.values()];
}

/**
 * Some sources give one spelling several times with one label each ("plural", then "genitive").
 * Those are joined, but only within one source, so two analyses are never mixed.
 */
function joinLabels(forms: readonly Form[], linked: ReadonlySet<string>): Form[] {
    const out: Form[] = [];
    const joined = new Map<string, Form>();
    for (const form of forms) {
        const [label, more] = form.features;
        const single = label !== undefined && more === undefined && NOUN.has(label);
        if (!single || form.type !== "inflection" || form.usage || linked.has(form.id)) {
            out.push(form);
            continue;
        }
        const key = JSON.stringify([form.text, form.sources]);
        const known = joined.get(key);
        if (known) known.features.push(label);
        else {
            const copy = { ...form, features: [label] };
            joined.set(key, copy);
            out.push(copy);
        }
    }
    return out;
}

/**
 * Which table a form belongs in, or null when its labels fit none. A dative keeps its label unless
 * it is spelled like one of the `objective` forms.
 */
function placeForm({ text, features }: Form, objective: ReadonlySet<string>) {
    // "future" is how one source writes the simple future.
    const codes = [...new Set(features.map((f) => (f === "future" ? "simple-future" : f)))];
    const others = (...used: string[]) => codes.filter((f) => !used.includes(f));
    const plain = (list: string[]) => list.filter((f) => !STYLES.some((s) => s === f));

    const tense = TENSES.flat().find((f) => codes.includes(f));
    const persons = codes.filter((f) => PERSONS.has(f));
    if (tense !== undefined && persons.length === 1)
        return {
            table: "verb" as const,
            row: [tense, ...plain(others(tense, ...persons))],
            columns: persons,
        };

    if (codes.includes("verbal-noun") || codes.includes("non-finite")) {
        const column = codes.includes("verbal-noun")
            ? ["verbal-noun", ...plain(others("verbal-noun"))].join(" ")
            : plain(others("non-finite")).join(" ");
        if (![...VERBAL_NOUN, ...NON_FINITE].includes(column)) return null;
        return { table: "nonFinite" as const, row: ["other"], columns: [column] };
    }

    const cases = codes.map((f) => SAME_CASE.get(f) ?? f).filter((f) => CASES.includes(f));
    if (cases.length > 0) {
        const number = NUMBERS.filter((f) => codes.includes(f));
        const extra = others(...CASES, "accusative", ...NUMBERS, "indefinite").filter(
            (f) => f !== "dative" || !objective.has(text),
        );
        const row = [...(number.length > 0 ? number : ["base"]), ...extra];
        return { table: "nouns" as const, row, columns: [...new Set(cases)] };
    }

    const degree = codes.filter((f) => DEGREES.includes(f));
    if (degree.length === 1)
        return {
            table: "degrees" as const,
            row: ["degree", ...others(...degree)],
            columns: degree,
        };
    if (codes.length === 1 && GENDERS.includes(codes[0] ?? ""))
        return { table: "genders" as const, row: ["gender"], columns: codes };
    return null;
}

/** Rows in the order given (`groups`), then as they come; "base form" is always first. */
function table(
    placed: Placed[],
    linked: ReadonlySet<string>,
    columns: string[],
    groups: string[][] = [[]],
): FormTable[] {
    if (placed.length === 0) return [];
    const rows = [...Map.groupBy(placed, (p) => p.row.join(" ")).values()];
    const order = [...groups.flat(), "base", ...NUMBERS];
    const rank = (list: Placed[]) => {
        const at = order.indexOf(list[0]?.row[0] ?? "");
        return at < 0 ? order.length : at;
    };
    rows.sort((a, b) => rank(a) - rank(b) || (a[0]?.row.length ?? 0) - (b[0]?.row.length ?? 0));
    const row = (list: Placed[]): FormRow => ({
        label: (list[0]?.row ?? []).map(labelKey),
        cells: columns.map((c) =>
            uniqueForms(
                list.filter((p) => p.columns.includes(c)).map((p) => p.form),
                linked,
            ),
        ),
    });
    const inGroup = (group: string[]) =>
        rows.filter((list) => group.length === 0 || group.includes(list[0]?.row[0] ?? ""));
    return [
        {
            columns: columns.map((c) => {
                const title = PERSONS.get(c);
                return title === undefined
                    ? { label: c.split(" ").map((f) => `features.${f}`) }
                    : { title, label: [`word.persons.${c}`] };
            }),
            groups: groups.map((g) => inGroup(g).map(row)).filter((g) => g.length > 0),
        },
    ];
}

/** Forms outside the tables: inflections under their own labels, other types under the type. */
function restTables(forms: readonly Form[], linked: ReadonlySet<string>): FormTable[] {
    const byType = Map.groupBy(forms, (f) => String(f.type));
    return [...byType].flatMap(([type, list]) => {
        const label = [type === "inflection" ? "word.otherForms" : `formTypes.${type}`];
        const cells = [
            ...Map.groupBy(list, (f) =>
                f.features.length > 0 ? f.features.join(" ") : formKey(f, linked),
            ).values(),
        ].map((same) => uniqueForms(same, linked));
        return chunks(cells, COLUMNS).map((part) => ({
            columns: part.map((same) => ({
                label: (same[0]?.features ?? []).map((f) => `features.${f}`),
            })),
            groups: [[{ label, cells: part }]],
        }));
    });
}

function labelKey(code: string): string {
    if (code === "base") return "word.baseForm";
    if (code === "other") return "word.otherForms";
    return code === "degree" || code === "gender" ? `word.${code}` : `features.${code}`;
}

function styleOf(form: Form): Style | null {
    return STYLES.find((s) => form.features.includes(s)) ?? null;
}

/** A form stored without a style belongs to both. */
function inStyle(form: Form, style: Style): boolean {
    const own = styleOf(form);
    return own === null || own === style;
}

function chunks<T>(list: readonly T[], size: number): T[][] {
    return Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
        list.slice(i * size, (i + 1) * size),
    );
}
// #endregion
