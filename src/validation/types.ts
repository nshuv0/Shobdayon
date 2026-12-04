export type Severity = "error" | "warning";

export type FindingCode = (typeof FINDING_CODES)[number];

export type Finding = {
    code: FindingCode;
    severity: Severity;
    /** Path relative to the data dir. */
    file: string;
    entry_id?: string;
    /** JSON pointer to the offending item. */
    path: string;
    message: string;
};

/** Result of one validation run. */
export type ValidationReport = { findings: Finding[]; entryCount: number; strict: boolean };

/** Every finding code, errors first, then warnings (documented in docs/contribution-guidelines.md). */
export const FINDING_CODES = [
    // errors
    "json-parse",
    "schema",
    "file-path-mismatch",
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
    // warnings
    "duplicate-lemma",
    "possible-duplicate",
    "unicode-suspicious",
    "lemma-script",
    "unresolved-relation",
    "restricted-source",
    "image-license",
    "review-incomplete",
    "unknown-label",
    "not-canonical-format",
] as const;

/** Severity of each code. The Record type forces every code to be listed. */
export const FINDING_SEVERITY: Record<FindingCode, Severity> = {
    "json-parse": "error",
    schema: "error",
    "file-path-mismatch": "error",
    "duplicate-id": "error",
    "child-id-scope": "error",
    "unknown-source": "error",
    "missing-provenance": "error",
    "empty-meaning": "error",
    "no-senses": "error",
    "example-citation": "error",
    "relation-target": "error",
    "relation-self": "error",
    "audio-missing": "error",
    "audio-path": "error",
    "image-missing": "error",
    "image-path": "error",
    "unicode-invalid": "error",
    "not-nfc": "error",
    "duplicate-lemma": "warning",
    "possible-duplicate": "warning",
    "unicode-suspicious": "warning",
    "lemma-script": "warning",
    "unresolved-relation": "warning",
    "restricted-source": "warning",
    "image-license": "warning",
    "review-incomplete": "warning",
    "unknown-label": "warning",
    "not-canonical-format": "warning",
};
