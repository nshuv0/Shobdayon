import { type Static, Type } from "typebox";
import { LicenseSchema, NonBlankString, Nullable, SOURCE_ID_PATTERN, Uri, Vocab } from "./entry";
import { PERMISSION_VALUES, SOURCE_CATEGORIES } from "./vocab";

export const SourceSchema = Type.Object(
    {
        id: Type.String({ pattern: SOURCE_ID_PATTERN }),
        name: NonBlankString,
        url: Nullable(Uri),
        publisher: Nullable(NonBlankString),
        license: LicenseSchema,
        attribution_required: Type.Boolean(),
        attribution_text: Nullable(NonBlankString),
        share_alike: Type.Boolean(),
        commercial_use: Vocab(PERMISSION_VALUES),
        redistribution: Vocab(PERMISSION_VALUES),
        category: Vocab(SOURCE_CATEGORIES),
        accessed_at: Nullable(Type.String({ format: "date" })),
        importer: Nullable(
            Type.Object(
                { name: NonBlankString, version: NonBlankString },
                { additionalProperties: false },
            ),
        ),
        notes: Nullable(NonBlankString),
    },
    { additionalProperties: false },
);
export type Source = Static<typeof SourceSchema>;
export type License = Static<typeof LicenseSchema>;

export const SourceRegistrySchema = Type.Array(SourceSchema);
