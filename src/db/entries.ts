import { asc, count, eq, getTableColumns, inArray, type SQL, sql } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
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
import { normalizedForm, searchKey } from "../text/unicode";
import type { Db } from "./open";
import {
    citations,
    entries,
    etymologies,
    examples,
    form_features,
    forms,
    images,
    pronunciations,
    relations,
    search_keys,
    search_terms,
    sense_glosses,
    sense_labels,
    senses,
} from "./schema";
import { soundRows } from "./search-index";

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
type RelationRow = {
    sense_id: string;
    position: number;
    type: string;
    target_entry: string | null;
    target_sense: string | null;
    target_lemma: string | null;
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
export function writeEntry(db: Db, entry: LexicalEntry): void {
    deleteEntry(db, entry.id);
    // Rows are collected per table and written in a few multi-row inserts.
    const rows = {
        citations: [] as (typeof citations.$inferInsert)[],
        senses: [] as (typeof senses.$inferInsert)[],
        glosses: [] as (typeof sense_glosses.$inferInsert)[],
        labels: [] as (typeof sense_labels.$inferInsert)[],
        examples: [] as (typeof examples.$inferInsert)[],
        relations: [] as (typeof relations.$inferInsert)[],
        images: [] as (typeof images.$inferInsert)[],
        forms: [] as (typeof forms.$inferInsert)[],
        features: [] as (typeof form_features.$inferInsert)[],
        pronunciations: [] as (typeof pronunciations.$inferInsert)[],
        etymologies: [] as (typeof etymologies.$inferInsert)[],
        terms: [] as (typeof search_terms.$inferInsert)[],
    };
    const cite = (owner: string, list: readonly Citation[]): void => {
        list.forEach((c, i) => {
            rows.citations.push({
                entry_id: entry.id,
                owner,
                position: i,
                source: c.source,
                ref: c.ref ?? null,
                url: c.url ?? null,
                note: c.note ?? null,
            });
        });
    };

    cite(entry.id, entry.sources);
    entry.senses.forEach((s, i) => {
        rows.senses.push({
            id: s.id,
            entry_id: entry.id,
            position: i,
            part_of_speech: String(s.part_of_speech),
            definition_bn: s.definition_bn,
            definition_en: s.definition_en,
        });
        s.glosses_en.forEach((text, j) => {
            rows.glosses.push({ sense_id: s.id, position: j, text });
        });
        s.labels.forEach((label, j) => {
            rows.labels.push({ sense_id: s.id, position: j, label });
        });
        s.examples.forEach((x, j) => {
            rows.examples.push({
                id: x.id,
                sense_id: s.id,
                position: j,
                text_bn: x.text_bn,
                translation_en: x.translation_en,
                origin: String(x.origin),
            });
            cite(x.id, x.sources);
        });
        s.relations.forEach((r, j) => {
            const t = r.target;
            rows.relations.push({
                sense_id: s.id,
                position: j,
                type: String(r.type),
                target_entry: "entry" in t ? t.entry : null,
                target_sense: "entry" in t ? (t.sense ?? null) : null,
                target_lemma: "lemma" in t ? t.lemma : null,
            });
            cite(relationOwner(s.id, j), r.sources);
        });
        s.images.forEach((m, j) => {
            rows.images.push({
                id: m.id,
                sense_id: s.id,
                position: j,
                file: m.file,
                caption_bn: m.caption_bn,
                author: m.author,
                license_name: m.license.name,
                license_spdx: m.license.spdx,
                license_url: m.license.url,
                original_url: m.original_url,
            });
            cite(m.id, m.sources);
        });
        cite(s.id, s.sources);
    });

    entry.forms.forEach((f, i) => {
        rows.forms.push({
            id: f.id,
            entry_id: entry.id,
            position: i,
            text: f.text,
            normalized: normalizedForm(f.text),
            type: String(f.type),
        });
        f.features.forEach((feature, j) => {
            rows.features.push({ form_id: f.id, position: j, feature });
        });
        cite(f.id, f.sources);
    });

    entry.pronunciations.forEach((p, i) => {
        rows.pronunciations.push({
            id: p.id,
            entry_id: entry.id,
            position: i,
            ipa: p.ipa,
            phonetic_bn: p.phonetic_bn,
            region: p.region,
            audio_file: p.audio?.file ?? null,
            audio_contributor: p.audio?.contributor ?? null,
        });
        if (p.audio !== null) cite(audioOwner(p.id), p.audio.sources);
        cite(p.id, p.sources);
    });

    entry.etymologies.forEach((y, i) => {
        rows.etymologies.push({
            id: y.id,
            entry_id: entry.id,
            position: i,
            text_bn: y.text_bn,
            text_en: y.text_en,
        });
        cite(y.id, y.sources);
    });

    for (const term of englishTerms(entry)) rows.terms.push({ entry_id: entry.id, term });

    insertOne(db, entries, {
        id: entry.id,
        lemma: entry.lemma,
        language: entry.language,
        homograph: entry.homograph ?? null,
        search_key: searchKey(entry.lemma),
        review_status: String(entry.review.status),
        reviewed_by: entry.review.reviewed_by ?? null,
        reviewed_at: entry.review.reviewed_at ?? null,
        review_note: entry.review.note ?? null,
        editorial_note: entry.editorial_note ?? null,
        extensions: entry.extensions === undefined ? null : JSON.stringify(entry.extensions),
    });
    insertAll(db, senses, rows.senses);
    insertAll(db, sense_glosses, rows.glosses);
    insertAll(db, sense_labels, rows.labels);
    insertAll(db, examples, rows.examples);
    insertAll(db, relations, rows.relations);
    insertAll(db, images, rows.images);
    insertAll(db, forms, rows.forms);
    insertAll(db, form_features, rows.features);
    insertAll(db, pronunciations, rows.pronunciations);
    insertAll(db, etymologies, rows.etymologies);
    insertAll(db, citations, rows.citations);
    insertAll(db, search_terms, rows.terms);
    insertAll(
        db,
        search_keys,
        soundRows(
            entry.id,
            entry.lemma,
            entry.forms.map((f) => f.text),
        ),
    );
}

/** Removes an entry and everything under it. No-op if it does not exist. */
export function deleteEntry(db: Db, id: string): void {
    deleteById(db).run({ id });
}

export function readEntry(db: Db, id: string): LexicalEntry | null {
    return readEntries(db, id)[0] ?? null;
}

/** Every entry, sorted by ID. Reads each table once, so the whole dataset loads quickly. */
export function readAllEntries(db: Db): LexicalEntry[] {
    return readEntries(db, null);
}

export function entryCount(db: Db): number {
    return db.select({ n: count() }).from(entries).get()?.n ?? 0;
}

/** Every entry ID, sorted. */
export function entryIds(db: Db): string[] {
    return db
        .select({ id: entries.id })
        .from(entries)
        .orderBy(asc(entries.id))
        .all()
        .map((r) => r.id);
}

// Private helpers

type Prepared<T> = { all: (values?: Record<string, unknown>) => T[] };
type Preparable<T> = { prepare: () => Prepared<T> };
const readers = new WeakMap<Db, Map<string, Prepared<unknown>>>();

// Loading writes about a million rows, so each table's insert is prepared once per connection
// (building and parsing a statement per row is much slower).
type Insert = { run: (values: Record<string, unknown>) => void };
const inserts = new WeakMap<Db, Map<SQLiteTable, Insert>>();
const deletes = new WeakMap<Db, { run: (values: { id: string }) => void }>();

function insertAll<T extends SQLiteTable>(db: Db, table: T, rows: T["$inferInsert"][]): void {
    for (const row of rows) insertOne(db, table, row);
}

function insertOne<T extends SQLiteTable>(db: Db, table: T, row: T["$inferInsert"]): void {
    let perTable = inserts.get(db);
    if (perTable === undefined) {
        perTable = new Map();
        inserts.set(db, perTable);
    }
    let stmt = perTable.get(table);
    if (stmt === undefined) {
        // `search_terms.id` is the automatic row number, so it has no placeholder.
        const values = Object.fromEntries(
            Object.entries(getTableColumns(table))
                .filter(([name]) => !(table === (search_terms as SQLiteTable) && name === "id"))
                .map(([name]) => [name, sql.placeholder(name)]),
        );
        // Placeholders stand in for values of the insert type.
        stmt = db
            .insert(table)
            .values(values as unknown as T["$inferInsert"])
            .prepare();
        perTable.set(table, stmt);
    }
    stmt.run(row);
}

function deleteById(db: Db): { run: (values: { id: string }) => void } {
    let stmt = deletes.get(db);
    if (stmt === undefined) {
        stmt = db
            .delete(entries)
            .where(eq(entries.id, sql.placeholder("id")))
            .prepare();
        deletes.set(db, stmt);
    }
    return stmt;
}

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
function readEntries(db: Db, id: string | null): LexicalEntry[] {
    // Filters are spelled out per case so one entry uses the indexes.
    const one = id !== null;
    const byId = sql.placeholder("id");
    const byEntry = (col: SQLiteColumn): SQL | undefined => (one ? eq(col, byId) : undefined);
    const inSenses = (col: SQLiteColumn): SQL | undefined =>
        one
            ? inArray(
                  col,
                  db.select({ id: senses.id }).from(senses).where(eq(senses.entry_id, byId)),
              )
            : undefined;
    const inForms = (col: SQLiteColumn): SQL | undefined =>
        one
            ? inArray(col, db.select({ id: forms.id }).from(forms).where(eq(forms.entry_id, byId)))
            : undefined;

    // Statements are prepared once per connection and kind (one entry or all), then reused.
    const run = <T>(key: string, build: () => Preparable<T>): T[] => {
        const name = `${one ? "one" : "all"}:${key}`;
        let cache = readers.get(db);
        if (cache === undefined) {
            cache = new Map();
            readers.set(db, cache);
        }
        let stmt = cache.get(name) as Prepared<T> | undefined;
        if (stmt === undefined) {
            stmt = build().prepare();
            cache.set(name, stmt as Prepared<unknown>);
        }
        return stmt.all(one ? { id } : {});
    };

    const citationRows: CitationRow[] = run("citations", () =>
        db
            .select({
                owner: citations.owner,
                source: citations.source,
                ref: citations.ref,
                url: citations.url,
                note: citations.note,
            })
            .from(citations)
            .where(byEntry(citations.entry_id))
            .orderBy(asc(citations.owner), asc(citations.position)),
    );
    const citationsByOwner = groupBy(citationRows, (r) => r.owner);
    const sourcesOf = (owner: string): Citation[] =>
        (citationsByOwner.get(owner) ?? []).map((r) => {
            const c: Citation = { source: r.source };
            if (r.ref !== null) c.ref = r.ref;
            if (r.url !== null) c.url = r.url;
            if (r.note !== null) c.note = r.note;
            return c;
        });

    const glosses = groupBy(
        run("glosses", () =>
            db
                .select({ owner: sense_glosses.sense_id, text: sense_glosses.text })
                .from(sense_glosses)
                .where(inSenses(sense_glosses.sense_id))
                .orderBy(asc(sense_glosses.sense_id), asc(sense_glosses.position)),
        ),
        (r) => r.owner,
    );
    const labels = groupBy(
        run("labels", () =>
            db
                .select({ owner: sense_labels.sense_id, text: sense_labels.label })
                .from(sense_labels)
                .where(inSenses(sense_labels.sense_id))
                .orderBy(asc(sense_labels.sense_id), asc(sense_labels.position)),
        ),
        (r) => r.owner,
    );
    const examplesBySense = groupBy(
        run("examplesBySense", () =>
            db
                .select({
                    id: examples.id,
                    sense_id: examples.sense_id,
                    text_bn: examples.text_bn,
                    translation_en: examples.translation_en,
                    origin: examples.origin,
                })
                .from(examples)
                .where(inSenses(examples.sense_id))
                .orderBy(asc(examples.sense_id), asc(examples.position)),
        ),
        (r) => r.sense_id,
    );
    const relationsBySense = groupBy(
        run("relationsBySense", () =>
            db
                .select({
                    sense_id: relations.sense_id,
                    position: relations.position,
                    type: relations.type,
                    target_entry: relations.target_entry,
                    target_sense: relations.target_sense,
                    target_lemma: relations.target_lemma,
                })
                .from(relations)
                .where(inSenses(relations.sense_id))
                .orderBy(asc(relations.sense_id), asc(relations.position)),
        ),
        (r) => r.sense_id,
    );
    const imagesBySense = groupBy(
        run("imagesBySense", () =>
            db
                .select({
                    id: images.id,
                    sense_id: images.sense_id,
                    file: images.file,
                    caption_bn: images.caption_bn,
                    author: images.author,
                    license_name: images.license_name,
                    license_spdx: images.license_spdx,
                    license_url: images.license_url,
                    original_url: images.original_url,
                })
                .from(images)
                .where(inSenses(images.sense_id))
                .orderBy(asc(images.sense_id), asc(images.position)),
        ),
        (r) => r.sense_id,
    );
    const sensesByEntry = groupBy(
        run("sensesByEntry", () =>
            db
                .select({
                    id: senses.id,
                    entry_id: senses.entry_id,
                    part_of_speech: senses.part_of_speech,
                    definition_bn: senses.definition_bn,
                    definition_en: senses.definition_en,
                })
                .from(senses)
                .where(byEntry(senses.entry_id))
                .orderBy(asc(senses.entry_id), asc(senses.position)),
        ),
        (r) => r.entry_id,
    );
    const features = groupBy(
        run("features", () =>
            db
                .select({ owner: form_features.form_id, text: form_features.feature })
                .from(form_features)
                .where(inForms(form_features.form_id))
                .orderBy(asc(form_features.form_id), asc(form_features.position)),
        ),
        (r) => r.owner,
    );
    const formsByEntry = groupBy(
        run("formsByEntry", () =>
            db
                .select({
                    id: forms.id,
                    entry_id: forms.entry_id,
                    text: forms.text,
                    type: forms.type,
                })
                .from(forms)
                .where(byEntry(forms.entry_id))
                .orderBy(asc(forms.entry_id), asc(forms.position)),
        ),
        (r) => r.entry_id,
    );
    const pronunciationsByEntry = groupBy(
        run("pronunciationsByEntry", () =>
            db
                .select({
                    id: pronunciations.id,
                    entry_id: pronunciations.entry_id,
                    ipa: pronunciations.ipa,
                    phonetic_bn: pronunciations.phonetic_bn,
                    region: pronunciations.region,
                    audio_file: pronunciations.audio_file,
                    audio_contributor: pronunciations.audio_contributor,
                })
                .from(pronunciations)
                .where(byEntry(pronunciations.entry_id))
                .orderBy(asc(pronunciations.entry_id), asc(pronunciations.position)),
        ),
        (r) => r.entry_id,
    );
    const etymologiesByEntry = groupBy(
        run("etymologiesByEntry", () =>
            db
                .select({
                    id: etymologies.id,
                    entry_id: etymologies.entry_id,
                    text_bn: etymologies.text_bn,
                    text_en: etymologies.text_en,
                })
                .from(etymologies)
                .where(byEntry(etymologies.entry_id))
                .orderBy(asc(etymologies.entry_id), asc(etymologies.position)),
        ),
        (r) => r.entry_id,
    );
    const entryRows: EntryRow[] = run("entries", () =>
        db
            .select({
                id: entries.id,
                lemma: entries.lemma,
                homograph: entries.homograph,
                review_status: entries.review_status,
                reviewed_by: entries.reviewed_by,
                reviewed_at: entries.reviewed_at,
                review_note: entries.review_note,
                editorial_note: entries.editorial_note,
                extensions: entries.extensions,
            })
            .from(entries)
            .where(byEntry(entries.id))
            .orderBy(asc(entries.id)),
    );

    const toSense = (r: SenseRow): Sense => ({
        id: r.id,
        part_of_speech: r.part_of_speech as Sense["part_of_speech"],
        definition_bn: r.definition_bn,
        definition_en: r.definition_en,
        glosses_en: (glosses.get(r.id) ?? []).map((g) => g.text),
        labels: (labels.get(r.id) ?? []).map((l) => l.text),
        examples: (examplesBySense.get(r.id) ?? []).map(
            (x): Example => ({
                id: x.id,
                text_bn: x.text_bn,
                translation_en: x.translation_en,
                origin: x.origin as Example["origin"],
                sources: sourcesOf(x.id),
            }),
        ),
        relations: (relationsBySense.get(r.id) ?? []).map(
            (x): Relation => ({
                type: x.type as Relation["type"],
                target: relationTarget(x),
                sources: sourcesOf(relationOwner(x.sense_id, x.position)),
            }),
        ),
        images: (imagesBySense.get(r.id) ?? []).map(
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

    return entryRows.map((r) => {
        const review: Review = { status: r.review_status as Review["status"] };
        if (r.reviewed_by !== null) review.reviewed_by = r.reviewed_by;
        if (r.reviewed_at !== null) review.reviewed_at = r.reviewed_at;
        if (r.review_note !== null) review.note = r.review_note;
        const entry: LexicalEntry = {
            id: r.id,
            lemma: r.lemma,
            language: "bn",
            senses: (sensesByEntry.get(r.id) ?? []).map(toSense),
            forms: (formsByEntry.get(r.id) ?? []).map(
                (f): Form => ({
                    id: f.id,
                    text: f.text,
                    type: f.type as Form["type"],
                    features: (features.get(f.id) ?? []).map((x) => x.text),
                    sources: sourcesOf(f.id),
                }),
            ),
            pronunciations: (pronunciationsByEntry.get(r.id) ?? []).map(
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
            etymologies: (etymologiesByEntry.get(r.id) ?? []).map(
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
