import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { AUDIT_ACTIONS } from "../../src/auth/audit";
import { ROLES, STATUSES } from "../../src/auth/permissions";
import { GUIDE_TASKS } from "../../src/edit/guide";
import { PROPOSAL_STATUSES, VERSION_KINDS } from "../../src/edit/types";
import { LICENCES } from "../../src/lists/sources";
import { TERM_KINDS } from "../../src/lists/terms";
import { MEDIA_PROBLEMS } from "../../src/media/limits";
import {
    CLOSE_REASONS,
    REPORT_PROBLEMS,
    REPORT_TYPES,
    REPORT_VIEWS,
} from "../../src/reports/reports";
import {
    EVIDENCE,
    EXAMPLE_ORIGINS,
    FORM_TYPES,
    PARTS_OF_SPEECH,
    REGISTERS,
    RELATION_TYPES,
    REVIEW_STATUSES,
} from "../../src/schema/vocab";
import { TEXT_GROUPS } from "../../src/text/areas";
import { placeholders } from "../../src/text/i18n";
import { FINDING_CODES } from "../../src/validation/types";

// The committed interface text files are the exported copy of the database's text; they must stay
// complete, because a new database is filled from them.
const ROOT = join(import.meta.dir, "..", "..");
const LANGS = ["bn", "en"] as const;
/** Result and error codes shown as `errors.<code>`. */
const MESSAGE_CODES = [
    "username.invalid",
    "username.taken",
    "email.invalid",
    "email.taken",
    "password.short",
    "password.long",
    "password.same",
    "password.mismatch",
    "wrong-password",
    "invalid",
    "rate",
    "blocked",
    "suspended",
    "token",
    "self",
    "rank",
    "role",
    "last-superadmin",
    "superadmin",
    "not-found",
    "until.invalid",
    "reason.missing",
    "confirm",
];

/** Field names shown by key: the comparison's (`src/edit/compare.ts`) and the editor's labels. */
const FIELDS = [
    ...["lemma", "homograph", "review", "editorial_note", "sources", "order"],
    ...["sense", "example", "image", "form", "pronunciation", "etymology"],
    ...["part_of_speech", "definition_bn", "definition_en", "glosses_en", "labels", "relations"],
    ...["text_bn", "translation_en", "origin", "caption_bn", "author", "license"],
    ...["original_url", "file", "text", "type", "features", "ipa", "phonetic_bn", "region"],
    ...["audio", "text_en", "target", "source", "ref", "url", "note"],
    ...["area", "register", "evidence", "example_bn", "sense_id", "form_id"],
];
/** Result codes of the editor (`src/edit/`), shown as `editor.result.<code>`. */
const EDIT_RESULTS = [
    ...["limit", "decided", "unverified", "summary", "not-found", "stale", "forbidden"],
    ...["changed", "invalid", "not-pending", "removed", "declaration", "unquotable"],
];
/** Names of the rows, columns and styles in the tables of a word's forms (`web/src/lib/word.ts`). */
const FORM_LABELS = [
    ...["baseForm", "degree", "gender", "otherForms"].map((k) => `word.${k}`),
    ...["first-person", "second-person-familiar", "second-person-informal", "polite"].map(
        (k) => `word.persons.${k}`,
    ),
    "word.persons.third-person",
    ...["chalit", "sadhu"].map((k) => `word.styles.${k}`),
    ...["simple-present", "present-continuous", "present-perfect", "present-imperative"].map(
        (k) => `features.${k}`,
    ),
    ...["simple-past", "past-continuous", "habitual-past", "pluperfect", "simple-future"].map(
        (k) => `features.${k}`,
    ),
    ...["future-imperative", "verbal-noun", "perfective", "progressive", "conditional"].map(
        (k) => `features.${k}`,
    ),
    ...["nominative", "objective", "genitive", "locative", "singular", "plural", "definite"].map(
        (k) => `features.${k}`,
    ),
    ...["positive", "comparative", "superlative", "masculine", "feminine", "common-gender"].map(
        (k) => `features.${k}`,
    ),
];
/** Keys passed to components or chosen in code rather than written in a `t()` call. */
const INDIRECT_KEYS = [
    ...["publish", "propose", "approve", "rejectedNotice"].map((k) => `editor.${k}`),
    ...["quoted", "etymology", "target", "comma", "lines", "region", "homograph"].map(
        (k) => `editor.hint.${k}`,
    ),
    ...["editorialNote", "propose", "publish", "citations", "summary"].map(
        (k) => `editor.hint.${k}`,
    ),
    ...["comment", "failed", "noteNeeded"].map((k) => `proposal.result.${k}`),
    "proposal.edit",
    "proposal.editBeforeApproving",
];

const texts = Object.fromEntries(LANGS.map((l) => [l, flatten(readJson(l))])) as Record<
    (typeof LANGS)[number],
    Map<string, string>
>;

describe("locales/*.json", () => {
    test("both languages have the same keys", () => {
        expect([...texts.bn.keys()].sort()).toEqual([...texts.en.keys()].sort());
    });

    test("every section of the text is in one group of the admin portal and has a name", () => {
        const areas = [...new Set([...texts.bn.keys()].map((k) => k.split(".")[0] ?? k))].sort();
        const grouped: string[] = TEXT_GROUPS.flatMap((g) => [...g.areas]);
        expect([...grouped].sort()).toEqual(areas);
        for (const area of areas) expect(texts.bn.has(`admin.text.areas.${area}`), area).toBe(true);
    });

    test("no text is blank and placeholders match across languages", () => {
        for (const [key, bn] of texts.bn) {
            expect(bn.trim(), key).not.toBe("");
            expect(texts.en.get(key)?.trim(), key).not.toBe("");
            expect(placeholders(texts.en.get(key) ?? ""), key).toEqual(placeholders(bn));
        }
    });

    test("every key written in code exists", () => {
        const used = new Set<string>();
        const call = /\b(?:t|text)\(\s*(?:"([^"]+)"|`([^`$]+)`)/gu;
        for (const pattern of ["src/**/*.ts", "web/src/**/*.{ts,astro}"]) {
            for (const file of new Glob(pattern).scanSync(ROOT)) {
                for (const m of readFileSync(join(ROOT, file), "utf8").matchAll(call)) {
                    used.add(m[1] ?? m[2] ?? "");
                }
            }
        }
        expect(used.size).toBeGreaterThan(50);
        const missing = [...used].filter((k) => !texts.bn.has(k));
        expect(missing).toEqual([]);
    });

    test("keys built at run time exist for every value of their closed list", () => {
        const needed = [
            ...ROLES.map((r) => `roles.${r}`),
            ...STATUSES.map((s) => `statuses.${s}`),
            ...AUDIT_ACTIONS.map((a) => `audit.${a}`),
            ...PARTS_OF_SPEECH.map((p) => `pos.${p}`),
            ...FORM_TYPES.map((f) => `formTypes.${f}`),
            ...RELATION_TYPES.map((r) => `relationTypes.${r}`),
            ...GUIDE_TASKS.flatMap((k) => [`editor.guide.${k}`, `editor.guide.${k}Hint`]),
            ...FORM_LABELS,
            ...["missing", "invalidSource", "soundMissing", "noChange", "exists"].map(
                (k) => `editor.guide.${k}`,
            ),
            ...EVIDENCE.flatMap((k) => [`editor.guide.${k}`, `editor.guide.${k}Label`]),
            ...REGISTERS.map((k) => `labels.${k}`),
            ...EXAMPLE_ORIGINS.map((o) => `exampleOrigins.${o}`),
            ...REVIEW_STATUSES.map((r) => `review.status.${r}`),
            ...REPORT_TYPES.map((r) => `reports.types.${r}`),
            ...REPORT_TYPES.map((r) => `reports.hints.${r}`),
            ...REPORT_VIEWS.map((r) => `reports.views.${r}`),
            ...CLOSE_REASONS.map((r) => `reports.reasons.${r}`),
            ...REPORT_PROBLEMS.map((r) => `reports.problem.${r}`),
            ...VERSION_KINDS.map((k) => `history.kind.${k}`),
            ...PROPOSAL_STATUSES.map((st) => `proposal.statuses.${st}`),
            ...FINDING_CODES.map((c) => `findings.${c}`),
            ...MEDIA_PROBLEMS.map((c) => `media.problem.${c}`),
            ...FIELDS.map((f) => `fields.${f}`),
            ...EDIT_RESULTS.map((c) => `editor.result.${c}`),
            ...["forbidden", "stale", "reason", "not-found"].map((c) => `history.result.${c}`),
            ...INDIRECT_KEYS,
            ...MESSAGE_CODES.map((c) => `errors.${c}`),
            ...["not-object", "not-text", "blank"].map((p) => `admin.text.problem.${p}`),
            ...TEXT_GROUPS.map((g) => `admin.text.groups.${g.id}`),
            ...Object.keys(LICENCES).map((l) => `admin.sources.licences.${l}`),
            ...[
                ...["forbidden", "id", "name", "url", "licence", "taken", "repository", "unknown"],
                "in-use",
            ].map((p) => `admin.sources.problem.${p}`),
            ...["forbidden", "code", "name", "taken", "unknown"].map(
                (p) => `admin.lists.problem.${p}`,
            ),
            ...TERM_KINDS.map((k) => `admin.lists.kind.${k}`),
            ...["unknown-key", "blank", "placeholders", "stale"].map(
                (r) => `admin.text.result.${r}`,
            ),
        ];
        expect(needed.filter((k) => !texts.bn.has(k))).toEqual([]);
    });
});

function readJson(lang: string): unknown {
    return JSON.parse(readFileSync(join(ROOT, "locales", `${lang}.json`), "utf8"));
}

function flatten(node: unknown, path: string[] = [], out = new Map<string, string>()) {
    if (typeof node === "string") out.set(path.join("."), node);
    else if (typeof node === "object" && node !== null) {
        for (const [k, v] of Object.entries(node)) flatten(v, [...path, k], out);
    }
    return out;
}
