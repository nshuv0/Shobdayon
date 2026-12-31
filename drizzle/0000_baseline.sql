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
--> statement-breakpoint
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
--> statement-breakpoint
CREATE INDEX entries_lemma ON entries (lemma);
--> statement-breakpoint
CREATE INDEX entries_search_key ON entries (search_key);
--> statement-breakpoint
CREATE TABLE senses (
    id             TEXT PRIMARY KEY,
    entry_id       TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    position       INTEGER NOT NULL,
    part_of_speech TEXT NOT NULL,
    definition_bn  TEXT,
    definition_en  TEXT,
    UNIQUE (entry_id, position)
) STRICT;
--> statement-breakpoint
CREATE TABLE sense_glosses (
    sense_id TEXT NOT NULL REFERENCES senses (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    text     TEXT NOT NULL,
    PRIMARY KEY (sense_id, position)
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE sense_labels (
    sense_id TEXT NOT NULL REFERENCES senses (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    label    TEXT NOT NULL,
    PRIMARY KEY (sense_id, position)
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE examples (
    id             TEXT PRIMARY KEY,
    sense_id       TEXT NOT NULL REFERENCES senses (id) ON DELETE CASCADE,
    position       INTEGER NOT NULL,
    text_bn        TEXT NOT NULL,
    translation_en TEXT,
    origin         TEXT NOT NULL,
    UNIQUE (sense_id, position)
) STRICT;
--> statement-breakpoint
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
--> statement-breakpoint
CREATE INDEX relations_target_entry ON relations (target_entry);
--> statement-breakpoint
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
--> statement-breakpoint
CREATE TABLE forms (
    id         TEXT PRIMARY KEY,
    entry_id   TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    text       TEXT NOT NULL,
    type       TEXT NOT NULL,
    normalized TEXT,
    UNIQUE (entry_id, position)
) STRICT;
--> statement-breakpoint
CREATE INDEX forms_text ON forms (text);
--> statement-breakpoint
CREATE INDEX forms_normalized ON forms (normalized) WHERE normalized IS NOT NULL;
--> statement-breakpoint
CREATE TABLE form_features (
    form_id  TEXT NOT NULL REFERENCES forms (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    feature  TEXT NOT NULL,
    PRIMARY KEY (form_id, position)
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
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
--> statement-breakpoint
CREATE TABLE etymologies (
    id       TEXT PRIMARY KEY,
    entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    text_bn  TEXT,
    text_en  TEXT,
    UNIQUE (entry_id, position)
) STRICT;
--> statement-breakpoint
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
--> statement-breakpoint
CREATE INDEX citations_entry ON citations (entry_id);
--> statement-breakpoint
CREATE INDEX citations_source ON citations (source);
--> statement-breakpoint
-- English search: one row per distinct gloss or English definition of an entry, indexed by an
-- external-content FTS table that triggers keep in step (cascade deletes fire them too).
CREATE TABLE search_terms (
    id       INTEGER PRIMARY KEY,
    entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    term     TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE INDEX search_terms_entry ON search_terms (entry_id);
--> statement-breakpoint
CREATE VIRTUAL TABLE search_en USING fts5 (
    term, content = 'search_terms', content_rowid = 'id', tokenize = 'unicode61'
);
--> statement-breakpoint
CREATE TRIGGER search_terms_insert AFTER INSERT ON search_terms BEGIN
    INSERT INTO search_en (rowid, term) VALUES (new.id, new.term);
END;
--> statement-breakpoint
CREATE TRIGGER search_terms_delete AFTER DELETE ON search_terms BEGIN
    INSERT INTO search_en (search_en, rowid, term) VALUES ('delete', old.id, old.term);
END;
--> statement-breakpoint
-- Import memory: which entry a source record became, and each imported item's ID and content
-- hash, so re-imports reuse IDs and can tell when a human edited an item.
CREATE TABLE import_records (
    source     TEXT NOT NULL,
    record_key TEXT NOT NULL,
    entry_id   TEXT NOT NULL,
    PRIMARY KEY (source, record_key)
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
CREATE TABLE import_items (
    source   TEXT NOT NULL,
    item_key TEXT NOT NULL,
    item_id  TEXT NOT NULL,
    hash     TEXT NOT NULL,
    PRIMARY KEY (source, item_key)
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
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
    deleted_at        TEXT,
    CHECK ((status = 'suspended') = (suspended_until IS NOT NULL))
) STRICT;
--> statement-breakpoint
-- Only the SHA-256 of a session or email token is stored, never the token itself.
CREATE TABLE sessions (
    id_hash      TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at   TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at   TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE INDEX sessions_user ON sessions (user_id);
--> statement-breakpoint
CREATE TABLE email_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    purpose    TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
    expires_at TEXT NOT NULL,
    used_at    TEXT
) STRICT;
--> statement-breakpoint
CREATE TABLE audit_log (
    id             INTEGER PRIMARY KEY,
    at             TEXT NOT NULL,
    actor_id       INTEGER REFERENCES users (id),
    action         TEXT NOT NULL,
    target_user_id INTEGER REFERENCES users (id),
    ip             TEXT,
    details        TEXT CHECK (details IS NULL OR json_valid(details))
) STRICT;
--> statement-breakpoint
CREATE INDEX audit_log_at ON audit_log (at);
--> statement-breakpoint
CREATE INDEX audit_log_target ON audit_log (target_user_id);
--> statement-breakpoint
CREATE TABLE localizations (
    lang       TEXT NOT NULL CHECK (lang IN ('bn', 'en')),
    key        TEXT NOT NULL,
    text       TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by INTEGER REFERENCES users (id),
    PRIMARY KEY (lang, key)
) STRICT, WITHOUT ROWID;
--> statement-breakpoint
-- Finds a person's edits, and keeps deleting or checking a user from scanning the table.
CREATE INDEX localizations_updated_by ON localizations (updated_by) WHERE updated_by IS NOT NULL;
--> statement-breakpoint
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
--> statement-breakpoint
CREATE INDEX proposals_status ON proposals (status, created_at);
--> statement-breakpoint
CREATE INDEX proposals_entry ON proposals (entry_id, status);
--> statement-breakpoint
CREATE INDEX proposals_author ON proposals (author_id);
--> statement-breakpoint
-- One pending proposal per person per word.
CREATE UNIQUE INDEX proposals_one_pending ON proposals (author_id, entry_id)
    WHERE status = 'pending' AND entry_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE proposal_comments (
    id          INTEGER PRIMARY KEY,
    proposal_id INTEGER NOT NULL REFERENCES proposals (id) ON DELETE CASCADE,
    author_id   INTEGER NOT NULL REFERENCES users (id),
    at          TEXT NOT NULL,
    body        TEXT NOT NULL
) STRICT;
--> statement-breakpoint
CREATE INDEX proposal_comments_proposal ON proposal_comments (proposal_id);
--> statement-breakpoint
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
--> statement-breakpoint
CREATE INDEX entry_versions_author ON entry_versions (author_id) WHERE author_id IS NOT NULL;
--> statement-breakpoint
-- The tables from here on are not STRICT: Drizzle, which wrote them first, cannot express it.
--
-- Search by spelling and by sound, derived from the words (src/db/search-index.ts).
CREATE TABLE search_index_version (
    version INTEGER PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE search_keys (
    entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    kind     TEXT NOT NULL,
    key      TEXT NOT NULL,
    sound    TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX search_keys_lookup ON search_keys (kind, key, entry_id);
--> statement-breakpoint
CREATE INDEX search_keys_entry ON search_keys (entry_id);
--> statement-breakpoint
CREATE TABLE search_uses (
    word TEXT PRIMARY KEY NOT NULL,
    uses INTEGER NOT NULL
);
--> statement-breakpoint
-- Editable site pages, with the same versions and proposals as words.
CREATE TABLE content_pages (
    key        TEXT PRIMARY KEY NOT NULL,
    doc        TEXT NOT NULL,
    n          INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    CONSTRAINT content_pages_doc_check CHECK (json_valid(doc))
);
--> statement-breakpoint
CREATE TABLE content_proposals (
    id          INTEGER PRIMARY KEY NOT NULL,
    page        TEXT NOT NULL,
    base_n      INTEGER NOT NULL,
    doc         TEXT NOT NULL,
    summary     TEXT NOT NULL,
    author_id   INTEGER NOT NULL REFERENCES users (id),
    status      TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    reviewer_id INTEGER REFERENCES users (id),
    reviewed_at TEXT,
    review_note TEXT,
    CONSTRAINT content_proposals_doc_check CHECK (json_valid(doc)),
    CONSTRAINT content_proposals_status_check CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn'))
);
--> statement-breakpoint
CREATE INDEX content_proposals_status ON content_proposals (status, created_at);
--> statement-breakpoint
CREATE INDEX content_proposals_author ON content_proposals (author_id);
--> statement-breakpoint
CREATE UNIQUE INDEX content_proposals_one_pending ON content_proposals (author_id, page)
    WHERE status = 'pending';
--> statement-breakpoint
CREATE TABLE content_versions (
    page        TEXT NOT NULL,
    n           INTEGER NOT NULL,
    doc         TEXT NOT NULL,
    at          TEXT NOT NULL,
    author_id   INTEGER REFERENCES users (id),
    reviewer_id INTEGER REFERENCES users (id),
    kind        TEXT NOT NULL,
    reason      TEXT,
    proposal_id INTEGER,
    PRIMARY KEY (page, n),
    CONSTRAINT content_versions_n_check CHECK (n >= 1),
    CONSTRAINT content_versions_doc_check CHECK (json_valid(doc)),
    CONSTRAINT content_versions_kind_check CHECK (kind IN ('edit', 'proposal', 'revert'))
);
--> statement-breakpoint
CREATE INDEX content_versions_author ON content_versions (author_id) WHERE author_id IS NOT NULL;
--> statement-breakpoint
-- Who uploaded which picture or recording.
CREATE TABLE media_files (
    kind       TEXT NOT NULL,
    file       TEXT NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    size       INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (kind, file, user_id),
    CONSTRAINT media_files_kind_check CHECK (kind IN ('image', 'audio'))
);
--> statement-breakpoint
CREATE INDEX media_files_user_created ON media_files (user_id, created_at);
--> statement-breakpoint
CREATE INDEX media_files_file ON media_files (file);
--> statement-breakpoint
-- Usage labels and regions that maintainers manage.
CREATE TABLE list_terms (
    kind       TEXT NOT NULL,
    code       TEXT NOT NULL,
    name_bn    TEXT NOT NULL,
    name_en    TEXT NOT NULL,
    retired    INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    updated_by INTEGER REFERENCES users (id),
    PRIMARY KEY (kind, code),
    CONSTRAINT list_terms_kind_check CHECK (kind IN ('label', 'region'))
);
--> statement-breakpoint
-- Public reports and suggestions.
CREATE TABLE reports (
    id           INTEGER PRIMARY KEY NOT NULL,
    type         TEXT NOT NULL,
    title        TEXT NOT NULL,
    body         TEXT NOT NULL,
    entry_id     TEXT,
    author_id    INTEGER REFERENCES users (id),
    state        TEXT NOT NULL,
    close_reason TEXT,
    closed_by    INTEGER REFERENCES users (id),
    closed_at    TEXT,
    hidden_by    INTEGER REFERENCES users (id),
    hidden_at    TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    url          TEXT,
    CONSTRAINT reports_type_check CHECK (type IN ('word', 'site', 'missing', 'idea')),
    CONSTRAINT reports_state_check CHECK (state IN ('waiting', 'open', 'closed')),
    CONSTRAINT reports_close_reason_check CHECK (close_reason IN ('fixed', 'implemented', 'not_needed', 'duplicate', 'unconfirmed', 'withdrawn')),
    CONSTRAINT reports_closed_check CHECK ((state = 'closed') = (closed_at IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX reports_state ON reports (state, created_at);
--> statement-breakpoint
CREATE INDEX reports_entry ON reports (entry_id) WHERE entry_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE report_replies (
    id        INTEGER PRIMARY KEY NOT NULL,
    report_id INTEGER NOT NULL REFERENCES reports (id),
    author_id INTEGER NOT NULL REFERENCES users (id),
    at        TEXT NOT NULL,
    body      TEXT NOT NULL,
    hidden_by INTEGER REFERENCES users (id),
    hidden_at TEXT
);
--> statement-breakpoint
CREATE INDEX report_replies_report ON report_replies (report_id);
--> statement-breakpoint
-- Unchecked words a reviewer chose to skip.
CREATE TABLE check_skips (
    user_id  INTEGER NOT NULL REFERENCES users (id),
    entry_id TEXT NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, entry_id)
);
--> statement-breakpoint
CREATE INDEX check_skips_entry ON check_skips (entry_id);
