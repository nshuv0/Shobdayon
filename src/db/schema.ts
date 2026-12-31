import { sql } from "drizzle-orm";
import {
    check,
    index,
    integer,
    primaryKey,
    sqliteTable,
    text,
    unique,
    uniqueIndex,
} from "drizzle-orm/sqlite-core";

// The database model, described once. `bun run db:generate` compares this file with the last
// snapshot in drizzle/ and writes the next migration. Property names equal column names.
//
// Not described here (Drizzle cannot): STRICT and WITHOUT ROWID, which the baseline
// (drizzle/0000_baseline.sql) gives the older tables, and the English search index
// `search_en` with its two triggers on `search_terms`.

// #region Word data

export const sources = sqliteTable(
    "sources",
    {
        id: text().primaryKey(),
        name: text().notNull(),
        url: text(),
        publisher: text(),
        license_name: text().notNull(),
        license_spdx: text(),
        license_url: text(),
        attribution_required: integer().notNull(),
        attribution_text: text(),
        share_alike: integer().notNull(),
        commercial_use: text().notNull(),
        redistribution: text().notNull(),
        category: text().notNull(),
        accessed_at: text(),
        importer_name: text(),
        importer_version: text(),
        notes: text(),
    },
    (t) => [
        check("sources_attribution_required_check", sql`${t.attribution_required} IN (0, 1)`),
        check("sources_share_alike_check", sql`${t.share_alike} IN (0, 1)`),
    ],
);

export const entries = sqliteTable(
    "entries",
    {
        id: text().primaryKey(),
        lemma: text().notNull(),
        language: text().notNull(),
        homograph: integer(),
        search_key: text().notNull(),
        review_status: text().notNull(),
        reviewed_by: text(),
        reviewed_at: text(),
        review_note: text(),
        editorial_note: text(),
        extensions: text(),
    },
    (t) => [
        check("entries_language_check", sql`${t.language} = 'bn'`),
        check("entries_homograph_check", sql`${t.homograph} >= 1`),
        check(
            "entries_extensions_check",
            sql`${t.extensions} IS NULL OR json_valid(${t.extensions})`,
        ),
        index("entries_lemma").on(t.lemma),
        index("entries_search_key").on(t.search_key),
    ],
);

// Derived lookup data, rebuilt by src/db/search-index.ts; none of it is a lexical fact.
/** How a headword or one of its forms sounds: `key` is the consonants, `sound` all of it. */
export const search_keys = sqliteTable(
    "search_keys",
    {
        entry_id: text()
            .notNull()
            .references(() => entries.id, { onDelete: "cascade" }),
        kind: text({ enum: ["word", "form"] }).notNull(),
        key: text().notNull(),
        sound: text().notNull().default(""),
    },
    (t) => [
        index("search_keys_lookup").on(t.kind, t.key, t.entry_id),
        index("search_keys_entry").on(t.entry_id),
    ],
);

/** How often the dictionary's own definitions and examples use a word (its search key). */
export const search_uses = sqliteTable("search_uses", {
    word: text().primaryKey(),
    uses: integer().notNull(),
});

export const search_index_version = sqliteTable("search_index_version", {
    version: integer().primaryKey(),
});

export const senses = sqliteTable(
    "senses",
    {
        id: text().primaryKey(),
        entry_id: text()
            .notNull()
            .references(() => entries.id, { onDelete: "cascade" }),
        position: integer().notNull(),
        part_of_speech: text().notNull(),
        definition_bn: text(),
        definition_en: text(),
        usage: text(),
    },
    (t) => [unique("senses_entry_id_position_unique").on(t.entry_id, t.position)],
);

export const sense_glosses = sqliteTable(
    "sense_glosses",
    {
        sense_id: text()
            .notNull()
            .references(() => senses.id, { onDelete: "cascade" }),
        position: integer().notNull(),
        text: text().notNull(),
    },
    (t) => [primaryKey({ columns: [t.sense_id, t.position] })],
);

export const sense_labels = sqliteTable(
    "sense_labels",
    {
        sense_id: text()
            .notNull()
            .references(() => senses.id, { onDelete: "cascade" }),
        position: integer().notNull(),
        label: text().notNull(),
    },
    (t) => [primaryKey({ columns: [t.sense_id, t.position] })],
);

export const examples = sqliteTable(
    "examples",
    {
        id: text().primaryKey(),
        sense_id: text()
            .notNull()
            .references(() => senses.id, { onDelete: "cascade" }),
        position: integer().notNull(),
        text_bn: text().notNull(),
        translation_en: text(),
        origin: text().notNull(),
        usage: text(),
    },
    (t) => [unique("examples_sense_id_position_unique").on(t.sense_id, t.position)],
);

// Relations have no ID in the data model; a target is either an entry (and sense) or a lemma.
export const relations = sqliteTable(
    "relations",
    {
        sense_id: text()
            .notNull()
            .references(() => senses.id, { onDelete: "cascade" }),
        position: integer().notNull(),
        type: text().notNull(),
        target_entry: text(),
        target_sense: text(),
        target_lemma: text(),
        usage: text(),
    },
    (t) => [
        primaryKey({ columns: [t.sense_id, t.position] }),
        check(
            "relations_target_check",
            sql`(${t.target_entry} IS NULL) <> (${t.target_lemma} IS NULL)`,
        ),
        check(
            "relations_sense_check",
            sql`${t.target_sense} IS NULL OR ${t.target_entry} IS NOT NULL`,
        ),
        index("relations_target_entry").on(t.target_entry),
    ],
);

export const images = sqliteTable(
    "images",
    {
        id: text().primaryKey(),
        sense_id: text()
            .notNull()
            .references(() => senses.id, { onDelete: "cascade" }),
        position: integer().notNull(),
        file: text().notNull(),
        caption_bn: text(),
        author: text(),
        license_name: text().notNull(),
        license_spdx: text(),
        license_url: text(),
        original_url: text(),
    },
    (t) => [unique("images_sense_id_position_unique").on(t.sense_id, t.position)],
);

export const forms = sqliteTable(
    "forms",
    {
        id: text().primaryKey(),
        entry_id: text()
            .notNull()
            .references(() => entries.id, { onDelete: "cascade" }),
        position: integer().notNull(),
        text: text().notNull(),
        type: text().notNull(),
        normalized: text(),
        usage: text(),
    },
    (t) => [
        unique("forms_entry_id_position_unique").on(t.entry_id, t.position),
        index("forms_text").on(t.text),
        index("forms_normalized").on(t.normalized).where(sql`${t.normalized} IS NOT NULL`),
    ],
);

export const form_features = sqliteTable(
    "form_features",
    {
        form_id: text()
            .notNull()
            .references(() => forms.id, { onDelete: "cascade" }),
        position: integer().notNull(),
        feature: text().notNull(),
    },
    (t) => [primaryKey({ columns: [t.form_id, t.position] })],
);

// Audio is present exactly when audio_file is set (its "file" is never blank).
export const pronunciations = sqliteTable(
    "pronunciations",
    {
        id: text().primaryKey(),
        entry_id: text()
            .notNull()
            .references(() => entries.id, { onDelete: "cascade" }),
        position: integer().notNull(),
        ipa: text(),
        phonetic_bn: text(),
        region: text(),
        audio_file: text(),
        audio_contributor: text(),
        usage: text(),
    },
    (t) => [
        unique("pronunciations_entry_id_position_unique").on(t.entry_id, t.position),
        check(
            "pronunciations_audio_check",
            sql`${t.audio_contributor} IS NULL OR ${t.audio_file} IS NOT NULL`,
        ),
    ],
);

export const etymologies = sqliteTable(
    "etymologies",
    {
        id: text().primaryKey(),
        entry_id: text()
            .notNull()
            .references(() => entries.id, { onDelete: "cascade" }),
        position: integer().notNull(),
        text_bn: text(),
        text_en: text(),
    },
    (t) => [unique("etymologies_entry_id_position_unique").on(t.entry_id, t.position)],
);

// "owner" is the entry ID or the ID of the item the citation belongs to. Items without an ID use
// "<sense id>#r<position>" (relations) and "<pronunciation id>#audio" (audio).
export const citations = sqliteTable(
    "citations",
    {
        entry_id: text()
            .notNull()
            .references(() => entries.id, { onDelete: "cascade" }),
        owner: text().notNull(),
        position: integer().notNull(),
        source: text()
            .notNull()
            .references(() => sources.id),
        ref: text(),
        url: text(),
        note: text(),
    },
    (t) => [
        primaryKey({ columns: [t.owner, t.position] }),
        index("citations_entry").on(t.entry_id),
        index("citations_source").on(t.source),
    ],
);

// English search: one row per distinct gloss or English definition of an entry. The FTS5 table
// `search_en` indexes it, kept in step by triggers (see drizzle/0000_baseline.sql).
export const search_terms = sqliteTable(
    "search_terms",
    {
        id: integer().primaryKey(),
        entry_id: text()
            .notNull()
            .references(() => entries.id, { onDelete: "cascade" }),
        term: text().notNull(),
    },
    (t) => [index("search_terms_entry").on(t.entry_id)],
);

// Import memory: which entry a source record became, and each imported item's ID and content
// hash, so re-imports reuse IDs and can tell when a human edited an item.
export const import_records = sqliteTable(
    "import_records",
    {
        source: text().notNull(),
        record_key: text().notNull(),
        entry_id: text().notNull(),
    },
    (t) => [primaryKey({ columns: [t.source, t.record_key] })],
);

export const import_items = sqliteTable(
    "import_items",
    {
        source: text().notNull(),
        item_key: text().notNull(),
        item_id: text().notNull(),
        hash: text().notNull(),
    },
    (t) => [primaryKey({ columns: [t.source, t.item_key] })],
);

// #endregion

// #region Accounts, text and editing

export const users = sqliteTable(
    "users",
    {
        id: integer().primaryKey(),
        username: text().notNull(),
        username_key: text().notNull().unique(),
        email: text().notNull(),
        email_key: text().notNull().unique(),
        password_hash: text().notNull(),
        role: text().notNull(),
        status: text().notNull(),
        suspended_until: text(),
        email_verified_at: text(),
        created_at: text().notNull(),
        last_login_at: text(),
        deleted_at: text(),
    },
    (t) => [
        check(
            "users_role_check",
            sql`${t.role} IN ('contributor', 'trusted', 'maintainer', 'admin', 'superadmin')`,
        ),
        check("users_status_check", sql`${t.status} IN ('active', 'suspended', 'blocked')`),
        check(
            "users_suspended_check",
            sql`(${t.status} = 'suspended') = (${t.suspended_until} IS NOT NULL)`,
        ),
    ],
);

// Only the SHA-256 of a session or email token is stored, never the token itself.
export const sessions = sqliteTable(
    "sessions",
    {
        id_hash: text().primaryKey(),
        user_id: integer()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        created_at: text().notNull(),
        last_seen_at: text().notNull(),
        expires_at: text().notNull(),
    },
    (t) => [index("sessions_user").on(t.user_id)],
);

export const email_tokens = sqliteTable(
    "email_tokens",
    {
        token_hash: text().primaryKey(),
        user_id: integer()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        purpose: text().notNull(),
        expires_at: text().notNull(),
        used_at: text(),
    },
    (t) => [check("email_tokens_purpose_check", sql`${t.purpose} IN ('verify', 'reset')`)],
);

export const audit_log = sqliteTable(
    "audit_log",
    {
        id: integer().primaryKey(),
        at: text().notNull(),
        actor_id: integer().references(() => users.id),
        action: text().notNull(),
        target_user_id: integer().references(() => users.id),
        ip: text(),
        details: text(),
    },
    (t) => [
        check("audit_log_details_check", sql`${t.details} IS NULL OR json_valid(${t.details})`),
        index("audit_log_at").on(t.at),
        index("audit_log_target").on(t.target_user_id),
    ],
);

// Interface text. The database is the master copy; JSON files move it in and out.
export const localizations = sqliteTable(
    "localizations",
    {
        lang: text().notNull(),
        key: text().notNull(),
        text: text().notNull(),
        updated_at: text().notNull(),
        updated_by: integer().references(() => users.id),
    },
    (t) => [
        primaryKey({ columns: [t.lang, t.key] }),
        check("localizations_lang_check", sql`${t.lang} IN ('bn', 'en')`),
        index("localizations_updated_by").on(t.updated_by).where(sql`${t.updated_by} IS NOT NULL`),
    ],
);

export const proposals = sqliteTable(
    "proposals",
    {
        id: integer().primaryKey(),
        entry_id: text(),
        base_n: integer(),
        json: text().notNull(),
        summary: text().notNull(),
        author_id: integer()
            .notNull()
            .references(() => users.id),
        status: text().notNull(),
        warnings: integer().notNull().default(0),
        created_at: text().notNull(),
        updated_at: text().notNull(),
        reviewer_id: integer().references(() => users.id),
        reviewed_at: text(),
        review_note: text(),
    },
    (t) => [
        check("proposals_json_check", sql`json_valid(${t.json})`),
        check(
            "proposals_status_check",
            sql`${t.status} IN ('pending', 'approved', 'rejected', 'withdrawn')`,
        ),
        index("proposals_status").on(t.status, t.created_at),
        index("proposals_entry").on(t.entry_id, t.status),
        index("proposals_author").on(t.author_id),
        // One pending proposal per person per word.
        uniqueIndex("proposals_one_pending")
            .on(t.author_id, t.entry_id)
            .where(sql`${t.status} = 'pending' AND ${t.entry_id} IS NOT NULL`),
    ],
);

// Editable text pages, such as the one about the Bangla language. `doc` is a rich text document
// as JSON (see src/content/doc.ts), never HTML. Versions are full copies and are never updated.
export const content_pages = sqliteTable(
    "content_pages",
    {
        key: text().primaryKey(),
        doc: text().notNull(),
        n: integer().notNull(),
        updated_at: text().notNull(),
    },
    (t) => [check("content_pages_doc_check", sql`json_valid(${t.doc})`)],
);

export const content_versions = sqliteTable(
    "content_versions",
    {
        page: text().notNull(),
        n: integer().notNull(),
        doc: text().notNull(),
        at: text().notNull(),
        author_id: integer().references(() => users.id),
        reviewer_id: integer().references(() => users.id),
        kind: text().notNull(),
        reason: text(),
        proposal_id: integer(),
    },
    (t) => [
        primaryKey({ columns: [t.page, t.n] }),
        check("content_versions_n_check", sql`${t.n} >= 1`),
        check("content_versions_doc_check", sql`json_valid(${t.doc})`),
        check("content_versions_kind_check", sql`${t.kind} IN ('edit', 'proposal', 'revert')`),
        index("content_versions_author").on(t.author_id).where(sql`${t.author_id} IS NOT NULL`),
    ],
);

export const content_proposals = sqliteTable(
    "content_proposals",
    {
        id: integer().primaryKey(),
        page: text().notNull(),
        base_n: integer().notNull(),
        doc: text().notNull(),
        summary: text().notNull(),
        author_id: integer()
            .notNull()
            .references(() => users.id),
        status: text().notNull(),
        created_at: text().notNull(),
        updated_at: text().notNull(),
        reviewer_id: integer().references(() => users.id),
        reviewed_at: text(),
        review_note: text(),
    },
    (t) => [
        check("content_proposals_doc_check", sql`json_valid(${t.doc})`),
        check(
            "content_proposals_status_check",
            sql`${t.status} IN ('pending', 'approved', 'rejected', 'withdrawn')`,
        ),
        index("content_proposals_status").on(t.status, t.created_at),
        index("content_proposals_author").on(t.author_id),
        // One pending proposal per person per page.
        uniqueIndex("content_proposals_one_pending")
            .on(t.author_id, t.page)
            .where(sql`${t.status} = 'pending'`),
    ],
);

export const proposal_comments = sqliteTable(
    "proposal_comments",
    {
        id: integer().primaryKey(),
        proposal_id: integer()
            .notNull()
            .references(() => proposals.id, { onDelete: "cascade" }),
        author_id: integer()
            .notNull()
            .references(() => users.id),
        at: text().notNull(),
        body: text().notNull(),
    },
    (t) => [index("proposal_comments_proposal").on(t.proposal_id)],
);

// Public reports and suggestions. A visitor's report (no author) waits until a maintainer approves
// it. Rows are hidden, never deleted, so numbers are not reused. Like versions, they name entries
// without a foreign key: a removed word keeps its reports.
export const reports = sqliteTable(
    "reports",
    {
        id: integer().primaryKey(),
        type: text().notNull(),
        title: text().notNull(),
        body: text().notNull(),
        entry_id: text(),
        author_id: integer().references(() => users.id),
        state: text().notNull(),
        close_reason: text(),
        closed_by: integer().references(() => users.id),
        closed_at: text(),
        hidden_by: integer().references(() => users.id),
        hidden_at: text(),
        created_at: text().notNull(),
        updated_at: text().notNull(),
        url: text(),
    },
    (t) => [
        // Unqualified names keep these checks valid when SQLite renames the rebuilt table.
        check("reports_type_check", sql`"type" IN ('word', 'site', 'missing', 'idea')`),
        check("reports_state_check", sql`"state" IN ('waiting', 'open', 'closed')`),
        check(
            "reports_close_reason_check",
            sql`"close_reason" IN ('fixed', 'implemented', 'not_needed', 'duplicate', 'unconfirmed', 'withdrawn')`,
        ),
        check("reports_closed_check", sql`("state" = 'closed') = ("closed_at" IS NOT NULL)`),
        index("reports_state").on(t.state, t.created_at),
        index("reports_entry").on(t.entry_id).where(sql`${t.entry_id} IS NOT NULL`),
    ],
);

export const report_replies = sqliteTable(
    "report_replies",
    {
        id: integer().primaryKey(),
        report_id: integer()
            .notNull()
            .references(() => reports.id),
        author_id: integer()
            .notNull()
            .references(() => users.id),
        at: text().notNull(),
        body: text().notNull(),
        hidden_by: integer().references(() => users.id),
        hidden_at: text(),
    },
    (t) => [index("report_replies_report").on(t.report_id)],
);

/** Words a reviewer passed over while checking; they come back when that person asks. */
export const check_skips = sqliteTable(
    "check_skips",
    {
        user_id: integer()
            .notNull()
            .references(() => users.id),
        entry_id: text()
            .notNull()
            .references(() => entries.id, { onDelete: "cascade" }),
    },
    (t) => [
        primaryKey({ columns: [t.user_id, t.entry_id] }),
        index("check_skips_entry").on(t.entry_id),
    ],
);

// Versions are full copies of the canonical entry JSON and are never updated or deleted. Entry IDs
// are not foreign keys: removed words keep their history.
export const entry_versions = sqliteTable(
    "entry_versions",
    {
        entry_id: text().notNull(),
        n: integer().notNull(),
        json: text().notNull(),
        at: text().notNull(),
        author_id: integer().references(() => users.id),
        reviewer_id: integer().references(() => users.id),
        kind: text().notNull(),
        reason: text(),
        proposal_id: integer().references(() => proposals.id),
    },
    (t) => [
        primaryKey({ columns: [t.entry_id, t.n] }),
        check("entry_versions_n_check", sql`${t.n} >= 1`),
        check("entry_versions_json_check", sql`json_valid(${t.json})`),
        check(
            "entry_versions_kind_check",
            sql`${t.kind} IN ('baseline', 'edit', 'proposal', 'check', 'revert', 'import', 'remove', 'restore')`,
        ),
        index("entry_versions_author").on(t.author_id).where(sql`${t.author_id} IS NOT NULL`),
    ],
);

// Every file a person uploaded, per uploader: a saved word may only use files its author
// uploaded (so a forged form field cannot claim someone else's file), a pending file can be
// shown to its uploader, and `media prune` finds files nothing uses.
export const media_files = sqliteTable(
    "media_files",
    {
        kind: text().notNull(),
        // Relative to data/images/ or data/audio/, as entries store it.
        file: text().notNull(),
        user_id: integer()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        size: integer().notNull(),
        created_at: text().notNull(),
    },
    (t) => [
        primaryKey({ columns: [t.kind, t.file, t.user_id] }),
        check("media_files_kind_check", sql`${t.kind} IN ('image', 'audio')`),
        index("media_files_user_created").on(t.user_id, t.created_at),
        index("media_files_file").on(t.file),
    ],
);

// Usage labels and regions that maintainers added, renamed or retired. A row for a built-in code
// overrides its interface-text name.
export const list_terms = sqliteTable(
    "list_terms",
    {
        kind: text().notNull(),
        code: text().notNull(),
        name_bn: text().notNull(),
        name_en: text().notNull(),
        retired: integer().notNull().default(0),
        updated_at: text().notNull(),
        updated_by: integer().references(() => users.id),
    },
    (t) => [
        primaryKey({ columns: [t.kind, t.code] }),
        check("list_terms_kind_check", sql`${t.kind} IN ('label', 'region')`),
    ],
);

// #endregion
