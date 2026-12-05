/**
 * Schema migrations, applied in order; `PRAGMA user_version` counts the ones applied. To change the
 * schema, append a new string; never edit one that has shipped. Kept in TypeScript rather than .sql
 * files so the bundled website can read them too.
 */
export const MIGRATIONS: readonly string[] = [
    // 1: initial schema. Mirrors src/schema/entry.ts and source.ts; "position" keeps array order.
    // Child rows reach "entries" through ON DELETE CASCADE, so deleting an entry removes everything.
    `
CREATE TABLE sources (
    id                   TEXT PRIMARY KEY,
    name                 TEXT NOT NULL,
    url                  TEXT,
    publisher            TEXT,
    license_name         TEXT NOT NULL,
    license_spdx         TEXT,
    license_url          TEXT,
    attribution_required INTEGER NOT NULL CHECK (attribution_required IN (0, 1)),
    attribution_text     TEXT,
    share_alike          INTEGER NOT NULL CHECK (share_alike IN (0, 1)),
    commercial_use       TEXT NOT NULL,
    redistribution       TEXT NOT NULL,
    category             TEXT NOT NULL,
    accessed_at          TEXT,
    importer_name        TEXT,
    importer_version     TEXT,
    notes                TEXT
) STRICT;

CREATE TABLE entries (
    id             TEXT PRIMARY KEY,
    lemma          TEXT NOT NULL,
    language       TEXT NOT NULL CHECK (language = 'bn'),
    homograph      INTEGER CHECK (homograph >= 1),
    search_key     TEXT NOT NULL,
    review_status  TEXT NOT NULL,
    reviewed_by    TEXT,
    reviewed_at    TEXT,
    review_note    TEXT,
    editorial_note TEXT,
    extensions     TEXT CHECK (extensions IS NULL OR json_valid(extensions))
) STRICT;
CREATE INDEX entries_lemma ON entries (lemma);
CREATE INDEX entries_search_key ON entries (search_key);

CREATE TABLE senses (
    id             TEXT PRIMARY KEY,
    entry_id       TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    position       INTEGER NOT NULL,
    part_of_speech TEXT NOT NULL,
    definition_bn  TEXT,
    definition_en  TEXT,
    UNIQUE (entry_id, position)
) STRICT;

CREATE TABLE sense_glosses (
    sense_id TEXT NOT NULL REFERENCES senses (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    text     TEXT NOT NULL,
    PRIMARY KEY (sense_id, position)
) STRICT, WITHOUT ROWID;

CREATE TABLE sense_labels (
    sense_id TEXT NOT NULL REFERENCES senses (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    label    TEXT NOT NULL,
    PRIMARY KEY (sense_id, position)
) STRICT, WITHOUT ROWID;

CREATE TABLE examples (
    id             TEXT PRIMARY KEY,
    sense_id       TEXT NOT NULL REFERENCES senses (id) ON DELETE CASCADE,
    position       INTEGER NOT NULL,
    text_bn        TEXT NOT NULL,
    translation_en TEXT,
    origin         TEXT NOT NULL,
    UNIQUE (sense_id, position)
) STRICT;

-- Relations have no ID in the data model; a target is either an entry (and sense) or a lemma.
CREATE TABLE relations (
    sense_id     TEXT NOT NULL REFERENCES senses (id) ON DELETE CASCADE,
    position     INTEGER NOT NULL,
    type         TEXT NOT NULL,
    target_entry TEXT,
    target_sense TEXT,
    target_lemma TEXT,
    PRIMARY KEY (sense_id, position),
    CHECK ((target_entry IS NULL) <> (target_lemma IS NULL)),
    CHECK (target_sense IS NULL OR target_entry IS NOT NULL)
) STRICT, WITHOUT ROWID;
CREATE INDEX relations_target_entry ON relations (target_entry);

CREATE TABLE images (
    id           TEXT PRIMARY KEY,
    sense_id     TEXT NOT NULL REFERENCES senses (id) ON DELETE CASCADE,
    position     INTEGER NOT NULL,
    file         TEXT NOT NULL,
    caption_bn   TEXT,
    author       TEXT,
    license_name TEXT NOT NULL,
    license_spdx TEXT,
    license_url  TEXT,
    original_url TEXT,
    UNIQUE (sense_id, position)
) STRICT;

CREATE TABLE forms (
    id       TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    text     TEXT NOT NULL,
    type     TEXT NOT NULL,
    UNIQUE (entry_id, position)
) STRICT;
CREATE INDEX forms_text ON forms (text);

CREATE TABLE form_features (
    form_id  TEXT NOT NULL REFERENCES forms (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    feature  TEXT NOT NULL,
    PRIMARY KEY (form_id, position)
) STRICT, WITHOUT ROWID;

-- Audio is present exactly when audio_file is set (its "file" is never blank).
CREATE TABLE pronunciations (
    id                TEXT PRIMARY KEY,
    entry_id          TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    position          INTEGER NOT NULL,
    ipa               TEXT,
    phonetic_bn       TEXT,
    region            TEXT,
    audio_file        TEXT,
    audio_contributor TEXT,
    UNIQUE (entry_id, position),
    CHECK (audio_contributor IS NULL OR audio_file IS NOT NULL)
) STRICT;

CREATE TABLE etymologies (
    id       TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    text_bn  TEXT,
    text_en  TEXT,
    UNIQUE (entry_id, position)
) STRICT;

-- "owner" is the entry ID or the ID of the item the citation belongs to. Items without an ID use
-- "<sense id>#r<position>" (relations) and "<pronunciation id>#audio" (audio).
CREATE TABLE citations (
    entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    owner    TEXT NOT NULL,
    position INTEGER NOT NULL,
    source   TEXT NOT NULL REFERENCES sources (id),
    ref      TEXT,
    url      TEXT,
    note     TEXT,
    PRIMARY KEY (owner, position)
) STRICT, WITHOUT ROWID;
CREATE INDEX citations_entry ON citations (entry_id);
CREATE INDEX citations_source ON citations (source);

-- English search: one row per distinct gloss or English definition of an entry, indexed by an
-- external-content FTS table that triggers keep in step (cascade deletes fire them too).
CREATE TABLE search_terms (
    id       INTEGER PRIMARY KEY,
    entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    term     TEXT NOT NULL
) STRICT;
CREATE INDEX search_terms_entry ON search_terms (entry_id);
CREATE VIRTUAL TABLE search_en USING fts5 (
    term, content = 'search_terms', content_rowid = 'id', tokenize = 'unicode61'
);
CREATE TRIGGER search_terms_insert AFTER INSERT ON search_terms BEGIN
    INSERT INTO search_en (rowid, term) VALUES (new.id, new.term);
END;
CREATE TRIGGER search_terms_delete AFTER DELETE ON search_terms BEGIN
    INSERT INTO search_en (search_en, rowid, term) VALUES ('delete', old.id, old.term);
END;

-- Import memory: which entry a source record became, and each imported item's ID and content
-- hash, so re-imports reuse IDs and can tell when a human edited an item.
CREATE TABLE import_records (
    source     TEXT NOT NULL,
    record_key TEXT NOT NULL,
    entry_id   TEXT NOT NULL,
    PRIMARY KEY (source, record_key)
) STRICT, WITHOUT ROWID;

CREATE TABLE import_items (
    source   TEXT NOT NULL,
    item_key TEXT NOT NULL,
    item_id  TEXT NOT NULL,
    hash     TEXT NOT NULL,
    PRIMARY KEY (source, item_key)
) STRICT, WITHOUT ROWID;
`,
    // 2: accounts. Roles, statuses and audit actions are checked in src/auth/; times are ISO strings.
    `
CREATE TABLE users (
    id                INTEGER PRIMARY KEY,
    username          TEXT NOT NULL,
    username_key      TEXT NOT NULL UNIQUE,
    email             TEXT NOT NULL,
    email_key         TEXT NOT NULL UNIQUE,
    password_hash     TEXT NOT NULL,
    role              TEXT NOT NULL CHECK (role IN ('contributor', 'trusted', 'maintainer', 'admin', 'superadmin')),
    status            TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'blocked')),
    suspended_until   TEXT,
    email_verified_at TEXT,
    created_at        TEXT NOT NULL,
    last_login_at     TEXT,
    CHECK ((status = 'suspended') = (suspended_until IS NOT NULL))
) STRICT;

-- Only the SHA-256 of a session or email token is stored, never the token itself.
CREATE TABLE sessions (
    id_hash      TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at   TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at   TEXT NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions (user_id);

CREATE TABLE email_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    purpose    TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
    expires_at TEXT NOT NULL,
    used_at    TEXT
) STRICT;

CREATE TABLE audit_log (
    id             INTEGER PRIMARY KEY,
    at             TEXT NOT NULL,
    actor_id       INTEGER REFERENCES users (id),
    action         TEXT NOT NULL,
    target_user_id INTEGER REFERENCES users (id),
    ip             TEXT,
    details        TEXT CHECK (details IS NULL OR json_valid(details))
) STRICT;
CREATE INDEX audit_log_at ON audit_log (at);
CREATE INDEX audit_log_target ON audit_log (target_user_id);
`,
    // 3: interface text. The database is the master copy; JSON files move it in and out.
    // Keyed by (lang, key): one language is read or replaced at a time, and lookups use both.
    `
CREATE TABLE localizations (
    lang       TEXT NOT NULL CHECK (lang IN ('bn', 'en')),
    key        TEXT NOT NULL,
    text       TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by INTEGER REFERENCES users (id),
    PRIMARY KEY (lang, key)
) STRICT, WITHOUT ROWID;
-- Finds a person's edits, and keeps deleting or checking a user from scanning the table.
CREATE INDEX localizations_updated_by ON localizations (updated_by) WHERE updated_by IS NOT NULL;
`,
    // 4: editing, review and history. Versions are full copies of the canonical entry JSON and are
    // never updated or deleted. Entry IDs are not foreign keys: removed words keep their history.
    // A deleted account keeps its row (and its ID in versions) with deleted_at set; the status
    // CHECK above cannot be changed without rebuilding the table.
    `
ALTER TABLE users ADD COLUMN deleted_at TEXT;

CREATE TABLE proposals (
    id          INTEGER PRIMARY KEY,
    entry_id    TEXT,
    base_n      INTEGER,
    json        TEXT NOT NULL CHECK (json_valid(json)),
    summary     TEXT NOT NULL,
    author_id   INTEGER NOT NULL REFERENCES users (id),
    status      TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
    warnings    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    reviewer_id INTEGER REFERENCES users (id),
    reviewed_at TEXT,
    review_note TEXT
) STRICT;
CREATE INDEX proposals_status ON proposals (status, created_at);
CREATE INDEX proposals_entry ON proposals (entry_id, status);
CREATE INDEX proposals_author ON proposals (author_id);
-- One pending proposal per person per word.
CREATE UNIQUE INDEX proposals_one_pending ON proposals (author_id, entry_id)
    WHERE status = 'pending' AND entry_id IS NOT NULL;

CREATE TABLE proposal_comments (
    id          INTEGER PRIMARY KEY,
    proposal_id INTEGER NOT NULL REFERENCES proposals (id) ON DELETE CASCADE,
    author_id   INTEGER NOT NULL REFERENCES users (id),
    at          TEXT NOT NULL,
    body        TEXT NOT NULL
) STRICT;
CREATE INDEX proposal_comments_proposal ON proposal_comments (proposal_id);

CREATE TABLE entry_versions (
    entry_id    TEXT NOT NULL,
    n           INTEGER NOT NULL CHECK (n >= 1),
    json        TEXT NOT NULL CHECK (json_valid(json)),
    at          TEXT NOT NULL,
    author_id   INTEGER REFERENCES users (id),
    reviewer_id INTEGER REFERENCES users (id),
    kind        TEXT NOT NULL CHECK (kind IN ('baseline', 'edit', 'proposal', 'check', 'revert', 'import', 'remove', 'restore')),
    reason      TEXT,
    proposal_id INTEGER REFERENCES proposals (id),
    PRIMARY KEY (entry_id, n)
) STRICT, WITHOUT ROWID;
CREATE INDEX entry_versions_author ON entry_versions (author_id) WHERE author_id IS NOT NULL;
`,
];
