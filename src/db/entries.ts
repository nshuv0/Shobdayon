import type { Database } from "bun:sqlite";
import type {
    Citation,
    Etymology,
    Example,
    Form,
    Image,
    LexicalEntry,
    Pronunciation,
    Relation,
    Review,
    Sense,
} from "../schema/entry";
import { searchKey } from "../text/unicode";

// Rows read back are trusted to have the vocabulary values they were written with; `validate`
// still runs the schema over every assembled entry.

// #region Row types

type EntryRow = {
    id: string;
    lemma: string;
    homograph: number | null;
    review_status: string;
    reviewed_by: string | null;
    reviewed_at: string | null;
    review_note: string | null;
    editorial_note: string | null;
    extensions: string | null;
};
type SenseRow = {
    id: string;
    entry_id: string;
    part_of_speech: string;
    definition_bn: string | null;
    definition_en: string | null;
};
type TextRow = { owner: string; text: string };
type ExampleRow = {
    id: string;
    sense_id: string;
    text_bn: string;
    translation_en: string | null;
    origin: string;
};
type RelationRow = {
    sense_id: string;
    position: number;
    type: string;
    target_entry: string | null;
    target_sense: string | null;
    target_lemma: string | null;
};
type ImageRow = {
    id: string;
    sense_id: string;
    file: string;
    caption_bn: string | null;
    author: string | null;
    license_name: string;
    license_spdx: string | null;
    license_url: string | null;
    original_url: string | null;
};
type FormRow = { id: string; entry_id: string; text: string; type: string };
type PronunciationRow = {
    id: string;
    entry_id: string;
    ipa: string | null;
    phonetic_bn: string | null;
    region: string | null;
    audio_file: string | null;
    audio_contributor: string | null;
};
type EtymologyRow = {
    id: string;
    entry_id: string;
    text_bn: string | null;
    text_en: string | null;
};
type CitationRow = {
    owner: string;
    source: string;
    ref: string | null;
    url: string | null;
    note: string | null;
};

// #endregion

/** Replaces an entry's rows (or creates them). Wrap batches in `db.transaction` for speed. */
export function writeEntry(db: Database, entry: LexicalEntry): void {
    deleteEntry(db, entry.id);
    const cite = (owner: string, sources: readonly Citation[]): void => {
        sources.forEach((c, i) => {
            db.query(
                "INSERT INTO citations (entry_id, owner, position, source, ref, url, note) VALUES (?, ?, ?, ?, ?, ?, ?)",
            ).run(entry.id, owner, i, c.source, c.ref ?? null, c.url ?? null, c.note ?? null);
        });
    };

    db.query(
        `INSERT INTO entries (id, lemma, language, homograph, search_key, review_status, reviewed_by,
            reviewed_at, review_note, editorial_note, extensions)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
        entry.id,
        entry.lemma,
        entry.language,
        entry.homograph ?? null,
        searchKey(entry.lemma),
        entry.review.status,
        entry.review.reviewed_by ?? null,
        entry.review.reviewed_at ?? null,
        entry.review.note ?? null,
        entry.editorial_note ?? null,
        entry.extensions === undefined ? null : JSON.stringify(entry.extensions),
    );
    cite(entry.id, entry.sources);

    entry.senses.forEach((s, i) => {
        db.query(
            "INSERT INTO senses (id, entry_id, position, part_of_speech, definition_bn, definition_en) VALUES (?, ?, ?, ?, ?, ?)",
        ).run(s.id, entry.id, i, s.part_of_speech, s.definition_bn, s.definition_en);
        s.glosses_en.forEach((g, j) => {
            db.query("INSERT INTO sense_glosses (sense_id, position, text) VALUES (?, ?, ?)").run(
                s.id,
                j,
                g,
            );
        });
        s.labels.forEach((l, j) => {
            db.query("INSERT INTO sense_labels (sense_id, position, label) VALUES (?, ?, ?)").run(
                s.id,
                j,
                l,
            );
        });
        s.examples.forEach((x, j) => {
            db.query(
                "INSERT INTO examples (id, sense_id, position, text_bn, translation_en, origin) VALUES (?, ?, ?, ?, ?, ?)",
            ).run(x.id, s.id, j, x.text_bn, x.translation_en, x.origin);
            cite(x.id, x.sources);
        });
        s.relations.forEach((r, j) => {
            const t = r.target;
            db.query(
                "INSERT INTO relations (sense_id, position, type, target_entry, target_sense, target_lemma) VALUES (?, ?, ?, ?, ?, ?)",
            ).run(
                s.id,
                j,
                r.type,
                "entry" in t ? t.entry : null,
                "entry" in t ? (t.sense ?? null) : null,
                "lemma" in t ? t.lemma : null,
            );
            cite(relationOwner(s.id, j), r.sources);
        });
        s.images.forEach((m, j) => {
            db.query(
                `INSERT INTO images (id, sense_id, position, file, caption_bn, author, license_name,
                    license_spdx, license_url, original_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            ).run(
                m.id,
                s.id,
                j,
                m.file,
                m.caption_bn,
                m.author,
                m.license.name,
                m.license.spdx,
                m.license.url,
                m.original_url,
            );
            cite(m.id, m.sources);
        });
        cite(s.id, s.sources);
    });

    entry.forms.forEach((f, i) => {
        db.query(
            "INSERT INTO forms (id, entry_id, position, text, type) VALUES (?, ?, ?, ?, ?)",
        ).run(f.id, entry.id, i, f.text, f.type);
        f.features.forEach((feature, j) => {
            db.query("INSERT INTO form_features (form_id, position, feature) VALUES (?, ?, ?)").run(
                f.id,
                j,
                feature,
            );
        });
        cite(f.id, f.sources);
    });

    entry.pronunciations.forEach((p, i) => {
        db.query(
            `INSERT INTO pronunciations (id, entry_id, position, ipa, phonetic_bn, region, audio_file,
                audio_contributor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
            p.id,
            entry.id,
            i,
            p.ipa,
            p.phonetic_bn,
            p.region,
            p.audio?.file ?? null,
            p.audio?.contributor ?? null,
        );
        if (p.audio !== null) cite(audioOwner(p.id), p.audio.sources);
        cite(p.id, p.sources);
    });

    entry.etymologies.forEach((y, i) => {
        db.query(
            "INSERT INTO etymologies (id, entry_id, position, text_bn, text_en) VALUES (?, ?, ?, ?, ?)",
        ).run(y.id, entry.id, i, y.text_bn, y.text_en);
        cite(y.id, y.sources);
    });

    for (const term of englishTerms(entry)) {
        db.query("INSERT INTO search_terms (entry_id, term) VALUES (?, ?)").run(entry.id, term);
    }
}

/** Removes an entry and everything under it. No-op if it does not exist. */
export function deleteEntry(db: Database, id: string): void {
    db.query("DELETE FROM entries WHERE id = ?").run(id);
}

export function readEntry(db: Database, id: string): LexicalEntry | null {
    return readEntries(db, id)[0] ?? null;
}

/** Every entry, sorted by ID. Reads each table once, so the whole dataset loads quickly. */
export function readAllEntries(db: Database): LexicalEntry[] {
    return readEntries(db, null);
}

export function entryCount(db: Database): number {
    return db.query<{ n: number }, []>("SELECT count(*) AS n FROM entries").get()?.n ?? 0;
}

/** Every entry ID, sorted. */
export function entryIds(db: Database): string[] {
    return db
        .query<{ id: string }, []>("SELECT id FROM entries ORDER BY id")
        .all()
        .map((r) => r.id);
}

// Private helpers

function relationOwner(senseId: string, position: number): string {
    return `${senseId}#r${position}`;
}

function audioOwner(pronunciationId: string): string {
    return `${pronunciationId}#audio`;
}

/** Distinct English glosses and definitions, the terms English search matches. */
function englishTerms(entry: LexicalEntry): Set<string> {
    const terms = new Set<string>();
    for (const s of entry.senses) {
        for (const g of s.glosses_en) terms.add(g);
        if (s.definition_en !== null) terms.add(s.definition_en);
    }
    return terms;
}

/** Assembles entries; `id` limits it to one entry, null reads all of them. */
function readEntries(db: Database, id: string | null): LexicalEntry[] {
    // Filters are spelled out per case (not `?1 IS NULL OR ...`) so one entry uses the indexes.
    const one = id !== null;
    const byEntry = one ? "entry_id = ?1" : "1";
    const bySense = one ? "sense_id IN (SELECT id FROM senses WHERE entry_id = ?1)" : "1";
    const byForm = one ? "form_id IN (SELECT id FROM forms WHERE entry_id = ?1)" : "1";
    const params: string[] = one ? [id] : [];
    const all = <T>(sql: string): T[] => db.query<T, string[]>(sql).all(...params);

    const citations = groupBy(
        all<CitationRow>(
            `SELECT owner, source, ref, url, note FROM citations WHERE ${byEntry} ORDER BY owner, position`,
        ),
        (r) => r.owner,
    );
    const sourcesOf = (owner: string): Citation[] =>
        (citations.get(owner) ?? []).map((r) => {
            const c: Citation = { source: r.source };
            if (r.ref !== null) c.ref = r.ref;
            if (r.url !== null) c.url = r.url;
            if (r.note !== null) c.note = r.note;
            return c;
        });

    const glosses = groupBy(
        all<TextRow>(
            `SELECT sense_id AS owner, text FROM sense_glosses WHERE ${bySense} ORDER BY sense_id, position`,
        ),
        (r) => r.owner,
    );
    const labels = groupBy(
        all<TextRow>(
            `SELECT sense_id AS owner, label AS text FROM sense_labels WHERE ${bySense} ORDER BY sense_id, position`,
        ),
        (r) => r.owner,
    );
    const examples = groupBy(
        all<ExampleRow>(
            `SELECT id, sense_id, text_bn, translation_en, origin FROM examples WHERE ${bySense} ORDER BY sense_id, position`,
        ),
        (r) => r.sense_id,
    );
    const relations = groupBy(
        all<RelationRow>(
            `SELECT sense_id, position, type, target_entry, target_sense, target_lemma FROM relations WHERE ${bySense} ORDER BY sense_id, position`,
        ),
        (r) => r.sense_id,
    );
    const images = groupBy(
        all<ImageRow>(
            `SELECT id, sense_id, file, caption_bn, author, license_name, license_spdx, license_url, original_url FROM images WHERE ${bySense} ORDER BY sense_id, position`,
        ),
        (r) => r.sense_id,
    );
    const senses = groupBy(
        all<SenseRow>(
            `SELECT id, entry_id, part_of_speech, definition_bn, definition_en FROM senses WHERE ${byEntry} ORDER BY entry_id, position`,
        ),
        (r) => r.entry_id,
    );
    const features = groupBy(
        all<TextRow>(
            `SELECT form_id AS owner, feature AS text FROM form_features WHERE ${byForm} ORDER BY form_id, position`,
        ),
        (r) => r.owner,
    );
    const forms = groupBy(
        all<FormRow>(
            `SELECT id, entry_id, text, type FROM forms WHERE ${byEntry} ORDER BY entry_id, position`,
        ),
        (r) => r.entry_id,
    );
    const pronunciations = groupBy(
        all<PronunciationRow>(
            `SELECT id, entry_id, ipa, phonetic_bn, region, audio_file, audio_contributor FROM pronunciations WHERE ${byEntry} ORDER BY entry_id, position`,
        ),
        (r) => r.entry_id,
    );
    const etymologies = groupBy(
        all<EtymologyRow>(
            `SELECT id, entry_id, text_bn, text_en FROM etymologies WHERE ${byEntry} ORDER BY entry_id, position`,
        ),
        (r) => r.entry_id,
    );
    const entries = all<EntryRow>(
        `SELECT id, lemma, homograph, review_status, reviewed_by, reviewed_at, review_note, editorial_note, extensions FROM entries WHERE ${one ? "id = ?1" : "1"} ORDER BY id`,
    );

    const toSense = (r: SenseRow): Sense => ({
        id: r.id,
        part_of_speech: r.part_of_speech as Sense["part_of_speech"],
        definition_bn: r.definition_bn,
        definition_en: r.definition_en,
        glosses_en: (glosses.get(r.id) ?? []).map((g) => g.text),
        labels: (labels.get(r.id) ?? []).map((l) => l.text),
        examples: (examples.get(r.id) ?? []).map(
            (x): Example => ({
                id: x.id,
                text_bn: x.text_bn,
                translation_en: x.translation_en,
                origin: x.origin as Example["origin"],
                sources: sourcesOf(x.id),
            }),
        ),
        relations: (relations.get(r.id) ?? []).map(
            (x): Relation => ({
                type: x.type as Relation["type"],
                target: relationTarget(x),
                sources: sourcesOf(relationOwner(x.sense_id, x.position)),
            }),
        ),
        images: (images.get(r.id) ?? []).map(
            (m): Image => ({
                id: m.id,
                file: m.file,
                caption_bn: m.caption_bn,
                author: m.author,
                license: { name: m.license_name, spdx: m.license_spdx, url: m.license_url },
                original_url: m.original_url,
                sources: sourcesOf(m.id),
            }),
        ),
        sources: sourcesOf(r.id),
    });

    return entries.map((r) => {
        const review: Review = { status: r.review_status as Review["status"] };
        if (r.reviewed_by !== null) review.reviewed_by = r.reviewed_by;
        if (r.reviewed_at !== null) review.reviewed_at = r.reviewed_at;
        if (r.review_note !== null) review.note = r.review_note;
        const entry: LexicalEntry = {
            id: r.id,
            lemma: r.lemma,
            language: "bn",
            senses: (senses.get(r.id) ?? []).map(toSense),
            forms: (forms.get(r.id) ?? []).map(
                (f): Form => ({
                    id: f.id,
                    text: f.text,
                    type: f.type as Form["type"],
                    features: (features.get(f.id) ?? []).map((x) => x.text),
                    sources: sourcesOf(f.id),
                }),
            ),
            pronunciations: (pronunciations.get(r.id) ?? []).map(
                (p): Pronunciation => ({
                    id: p.id,
                    ipa: p.ipa,
                    phonetic_bn: p.phonetic_bn,
                    region: p.region,
                    audio:
                        p.audio_file === null
                            ? null
                            : {
                                  file: p.audio_file,
                                  contributor: p.audio_contributor,
                                  sources: sourcesOf(audioOwner(p.id)),
                              },
                    sources: sourcesOf(p.id),
                }),
            ),
            etymologies: (etymologies.get(r.id) ?? []).map(
                (y): Etymology => ({
                    id: y.id,
                    text_bn: y.text_bn,
                    text_en: y.text_en,
                    sources: sourcesOf(y.id),
                }),
            ),
            sources: sourcesOf(r.id),
            review,
        };
        if (r.homograph !== null) entry.homograph = r.homograph;
        if (r.extensions !== null) entry.extensions = JSON.parse(r.extensions);
        if (r.editorial_note !== null) entry.editorial_note = r.editorial_note;
        return entry;
    });
}

function relationTarget(r: RelationRow): Relation["target"] {
    if (r.target_entry === null) return { lemma: r.target_lemma ?? "" };
    return r.target_sense === null
        ? { entry: r.target_entry }
        : { entry: r.target_entry, sense: r.target_sense };
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
    const out = new Map<string, T[]>();
    for (const row of rows) {
        const k = key(row);
        const list = out.get(k);
        if (list === undefined) out.set(k, [row]);
        else list.push(row);
    }
    return out;
}
