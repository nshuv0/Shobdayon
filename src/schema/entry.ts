import { type Static, type TSchema, Type } from "typebox";
import {
    EVIDENCE,
    EXAMPLE_ORIGINS,
    FORM_TYPES,
    PARTS_OF_SPEECH,
    REGISTERS,
    RELATION_TYPES,
    REVIEW_STATUSES,
} from "./vocab";

// Schema definitions are ordered by dependency: each one uses only those above it.

export const Vocab = <const T extends readonly string[]>(values: T) => Type.Enum([...values]);

export const NonBlankString = Type.String({ minLength: 1, pattern: "\\S" });
export const Nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);

/** Lowercase slug: source IDs, extensions keys, `region` and form `features`. */
export const SOURCE_ID_PATTERN = "^[a-z0-9]+(-[a-z0-9]+)*$";
/**
 * Number part of an entry ID: exactly six digits, or seven or more with no leading zero (owner
 * decision 2026-12-05), so every number has one spelling.
 */
export const ENTRY_NUMBER = "(\\d{6}|[1-9]\\d{6,})";
const ENTRY_ID = `^bn:${ENTRY_NUMBER}$`;
const SENSE_ID = `^bn:${ENTRY_NUMBER}:s\\d+$`;
const childId = (suffix: string) => `^bn:${ENTRY_NUMBER}:${suffix}$`;

const SourceId = Type.String({ pattern: SOURCE_ID_PATTERN });
/** Web addresses only: these become links, and a `javascript:` link would run on the page. */
export const Uri = Type.String({ format: "uri", pattern: "^[hH][tT][tT][pP][sS]?://" });

export const CitationSchema = Type.Object(
    {
        source: SourceId,
        ref: Type.Optional(NonBlankString),
        url: Type.Optional(Uri),
        note: Type.Optional(NonBlankString),
    },
    { additionalProperties: false },
);
export type Citation = Static<typeof CitationSchema>;

const Sources = Type.Array(CitationSchema);

export const ReviewSchema = Type.Object(
    {
        status: Vocab(REVIEW_STATUSES),
        reviewed_by: Type.Optional(NonBlankString),
        reviewed_at: Type.Optional(Type.String({ format: "date-time" })),
        note: Type.Optional(NonBlankString),
    },
    { additionalProperties: false },
);
export type Review = Static<typeof ReviewSchema>;

/** Context belongs to the individual observation. An absent area makes no regional claim. */
export const UsageSchema = Type.Object(
    {
        area: Type.Optional(Type.String({ pattern: "\\S", maxLength: 100 })),
        register: Type.Optional(Vocab(REGISTERS)),
        evidence: Type.Optional(Vocab(EVIDENCE)),
        example_bn: Type.Optional(Type.String({ pattern: "\\S", maxLength: 500 })),
        sense_id: Type.Optional(Type.String({ pattern: SENSE_ID })),
        form_id: Type.Optional(Type.String({ pattern: childId("f\\d+") })),
    },
    { additionalProperties: false, minProperties: 1 },
);
export type Usage = Static<typeof UsageSchema>;

export const ExampleSchema = Type.Object(
    {
        id: Type.String({ pattern: childId("s\\d+:e\\d+") }),
        text_bn: NonBlankString,
        translation_en: Nullable(NonBlankString),
        origin: Vocab(EXAMPLE_ORIGINS),
        usage: Type.Optional(UsageSchema),
        sources: Sources,
    },
    { additionalProperties: false },
);
export type Example = Static<typeof ExampleSchema>;

export const FormSchema = Type.Object(
    {
        id: Type.String({ pattern: childId("f\\d+") }),
        text: NonBlankString,
        type: Vocab(FORM_TYPES),
        features: Type.Array(Type.String({ pattern: SOURCE_ID_PATTERN })),
        usage: Type.Optional(UsageSchema),
        sources: Sources,
    },
    { additionalProperties: false },
);
export type Form = Static<typeof FormSchema>;

export const AudioSchema = Type.Object(
    {
        file: NonBlankString,
        contributor: Nullable(NonBlankString),
        sources: Sources,
    },
    { additionalProperties: false },
);
export type Audio = Static<typeof AudioSchema>;

export const PronunciationSchema = Type.Object(
    {
        id: Type.String({ pattern: childId("p\\d+") }),
        ipa: Nullable(NonBlankString),
        phonetic_bn: Nullable(NonBlankString),
        region: Nullable(Type.String({ pattern: SOURCE_ID_PATTERN })),
        audio: Nullable(AudioSchema),
        usage: Type.Optional(UsageSchema),
        sources: Sources,
    },
    { additionalProperties: false },
);
export type Pronunciation = Static<typeof PronunciationSchema>;

export const EtymologySchema = Type.Object(
    {
        id: Type.String({ pattern: childId("y\\d+") }),
        text_bn: Nullable(NonBlankString),
        text_en: Nullable(NonBlankString),
        sources: Sources,
    },
    { additionalProperties: false },
);
export type Etymology = Static<typeof EtymologySchema>;

export const RelationSchema = Type.Object(
    {
        type: Vocab(RELATION_TYPES),
        target: Type.Union([
            Type.Object(
                {
                    entry: Type.String({ pattern: ENTRY_ID }),
                    sense: Type.Optional(Type.String({ pattern: SENSE_ID })),
                },
                { additionalProperties: false },
            ),
            Type.Object({ lemma: NonBlankString }, { additionalProperties: false }),
        ]),
        usage: Type.Optional(UsageSchema),
        sources: Sources,
    },
    { additionalProperties: false },
);
export type Relation = Static<typeof RelationSchema>;

export const LicenseSchema = Type.Object(
    {
        name: NonBlankString,
        spdx: Nullable(NonBlankString),
        url: Nullable(Uri),
    },
    { additionalProperties: false },
);

export const ImageSchema = Type.Object(
    {
        id: Type.String({ pattern: childId("s\\d+:i\\d+") }),
        file: NonBlankString,
        caption_bn: Nullable(NonBlankString),
        author: Nullable(NonBlankString),
        license: LicenseSchema,
        original_url: Nullable(Uri),
        sources: Sources,
    },
    { additionalProperties: false },
);
export type Image = Static<typeof ImageSchema>;

export const SenseSchema = Type.Object(
    {
        id: Type.String({ pattern: SENSE_ID }),
        part_of_speech: Vocab(PARTS_OF_SPEECH),
        definition_bn: Nullable(NonBlankString),
        definition_en: Nullable(NonBlankString),
        glosses_en: Type.Array(NonBlankString),
        labels: Type.Array(NonBlankString),
        examples: Type.Array(ExampleSchema),
        relations: Type.Array(RelationSchema),
        images: Type.Array(ImageSchema),
        usage: Type.Optional(UsageSchema),
        sources: Sources,
    },
    { additionalProperties: false },
);
export type Sense = Static<typeof SenseSchema>;

export const LexicalEntrySchema = Type.Object(
    {
        $schema: Type.Optional(Type.String()),
        id: Type.String({ pattern: ENTRY_ID }),
        lemma: NonBlankString,
        language: Type.Literal("bn"),
        homograph: Type.Optional(Type.Integer({ minimum: 1 })),
        senses: Type.Array(SenseSchema),
        forms: Type.Array(FormSchema),
        pronunciations: Type.Array(PronunciationSchema),
        etymologies: Type.Array(EtymologySchema),
        sources: Sources,
        review: ReviewSchema,
        extensions: Type.Optional(
            Type.Object(
                {},
                {
                    additionalProperties: true,
                    propertyNames: Type.String({ pattern: SOURCE_ID_PATTERN }),
                },
            ),
        ),
        editorial_note: Type.Optional(NonBlankString),
    },
    { additionalProperties: false },
);
export type LexicalEntry = Static<typeof LexicalEntrySchema>;
