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
    Usage,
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
type RelationRow = {
    target_entry: string | null;
    target_sense: string | null;
    target_lemma: string | null;
};

type Insert = { run: (values: Record<string, unknown>) => void };
type Prepared<T> = { all: (values?: Record<string, unknown>) => T[] };
type Preparable<T> = { prepare: () => Prepared<T> };

/** Runs the queries of one read, for one entry or for all of them. */
type Reader = {
    db: Db;
    /** The rows of a query. It is prepared once per connection and kind (one or all). */
    rows: <T>(key: string, build: () => Preparable<T>) => T[];
    byEntry: Filter;
    inSenses: Filter;
    inForms: Filter;
};
/** Limits a query to the entry being read; undefined when reading all. */
type Filter = (col: SQLiteColumn) => SQL | undefined;
/** The items that belong to an entry, sense, form or other owner, by the owner's ID. */
type ItemsOf<T> = (owner: string) => T[];

// Statements are kept per connection. Loading writes about a million rows, and building and
// parsing a statement for each is much slower.
const inserts = new WeakMap<Db, Map<SQLiteTable, Insert>>();
const deletes = new WeakMap<Db, { run: (values: { id: string }) => void }>();
const readers = new WeakMap<Db, Map<string, Prepared<unknown>>>();

/** Replaces an entry's rows (or creates them). Wrap batches in `db.transaction` for speed. */
export function writeEntry(db: Db, entry: LexicalEntry): void {
    deleteEntry(db, entry.id);
    insertRow(db, entries, {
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
    writeCitations(db, entry.id, entry.id, entry.sources);
    entry.senses.forEach((s, i) => {
        writeSense(db, entry.id, s, i);
    });
    entry.forms.forEach((f, i) => {
        writeForm(db, entry.id, f, i);
    });
    entry.pronunciations.forEach((p, i) => {
        writePronunciation(db, entry.id, p, i);
    });
    entry.etymologies.forEach((y, i) => {
        writeEtymology(db, entry.id, y, i);
    });
    writeSearchRows(db, entry);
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

// #region Writing

function writeSense(db: Db, entryId: string, s: Sense, position: number): void {
    insertRow(db, senses, {
        usage: s.usage ? JSON.stringify(s.usage) : null,
        id: s.id,
        entry_id: entryId,
        position,
        part_of_speech: String(s.part_of_speech),
        definition_bn: s.definition_bn,
        definition_en: s.definition_en,
    });
    s.glosses_en.forEach((text, i) => {
        insertRow(db, sense_glosses, { sense_id: s.id, position: i, text });
    });
    s.labels.forEach((label, i) => {
        insertRow(db, sense_labels, { sense_id: s.id, position: i, label });
    });
    s.examples.forEach((x, i) => {
        writeExample(db, entryId, s.id, x, i);
    });
    s.relations.forEach((r, i) => {
        writeRelation(db, entryId, s.id, r, i);
    });
    s.images.forEach((m, i) => {
        writeImage(db, entryId, s.id, m, i);
    });
    writeCitations(db, entryId, s.id, s.sources);
}

function writeExample(
    db: Db,
    entryId: string,
    senseId: string,
    x: Example,
    position: number,
): void {
    insertRow(db, examples, {
        usage: x.usage ? JSON.stringify(x.usage) : null,
        id: x.id,
        sense_id: senseId,
        position,
        text_bn: x.text_bn,
        translation_en: x.translation_en,
        origin: String(x.origin),
    });
    writeCitations(db, entryId, x.id, x.sources);
}

function writeRelation(
    db: Db,
    entryId: string,
    senseId: string,
    r: Relation,
    position: number,
): void {
    const t = r.target;
    insertRow(db, relations, {
        usage: r.usage ? JSON.stringify(r.usage) : null,
        sense_id: senseId,
        position,
        type: String(r.type),
        target_entry: "entry" in t ? t.entry : null,
        target_sense: "entry" in t ? (t.sense ?? null) : null,
        target_lemma: "lemma" in t ? t.lemma : null,
    });
    writeCitations(db, entryId, relationOwner(senseId, position), r.sources);
}

function writeImage(db: Db, entryId: string, senseId: string, m: Image, position: number): void {
    insertRow(db, images, {
        id: m.id,
        sense_id: senseId,
        position,
        file: m.file,
        caption_bn: m.caption_bn,
        author: m.author,
        license_name: m.license.name,
        license_spdx: m.license.spdx,
        license_url: m.license.url,
        original_url: m.original_url,
    });
    writeCitations(db, entryId, m.id, m.sources);
}

function writeForm(db: Db, entryId: string, f: Form, position: number): void {
    insertRow(db, forms, {
        usage: f.usage ? JSON.stringify(f.usage) : null,
        id: f.id,
        entry_id: entryId,
        position,
        text: f.text,
        normalized: normalizedForm(f.text),
        type: String(f.type),
    });
    f.features.forEach((feature, i) => {
        insertRow(db, form_features, { form_id: f.id, position: i, feature });
    });
    writeCitations(db, entryId, f.id, f.sources);
}

function writePronunciation(db: Db, entryId: string, p: Pronunciation, position: number): void {
    insertRow(db, pronunciations, {
        usage: p.usage ? JSON.stringify(p.usage) : null,
        id: p.id,
        entry_id: entryId,
        position,
        ipa: p.ipa,
        phonetic_bn: p.phonetic_bn,
        region: p.region,
        audio_file: p.audio?.file ?? null,
        audio_contributor: p.audio?.contributor ?? null,
    });
    if (p.audio !== null) writeCitations(db, entryId, audioOwner(p.id), p.audio.sources);
    writeCitations(db, entryId, p.id, p.sources);
}

function writeEtymology(db: Db, entryId: string, y: Etymology, position: number): void {
    insertRow(db, etymologies, {
        id: y.id,
        entry_id: entryId,
        position,
        text_bn: y.text_bn,
        text_en: y.text_en,
    });
    writeCitations(db, entryId, y.id, y.sources);
}

/** `owner` is the ID of the item the citations belong to. */
function writeCitations(db: Db, entryId: string, owner: string, list: readonly Citation[]): void {
    list.forEach((c, i) => {
        insertRow(db, citations, {
            entry_id: entryId,
            owner,
            position: i,
            source: c.source,
            ref: c.ref ?? null,
            url: c.url ?? null,
            note: c.note ?? null,
        });
    });
}

/** What English search and search by sound look in. */
function writeSearchRows(db: Db, entry: LexicalEntry): void {
    for (const term of englishTerms(entry)) {
        insertRow(db, search_terms, { entry_id: entry.id, term });
    }
    const texts = entry.forms.map((f) => f.text);
    for (const row of soundRows(entry.id, entry.lemma, texts)) insertRow(db, search_keys, row);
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

function insertRow<T extends SQLiteTable>(db: Db, table: T, row: T["$inferInsert"]): void {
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

// #endregion

// #region Reading

/** Assembles entries; `id` limits it to one entry, null reads all of them. */
function readEntries(db: Db, id: string | null): LexicalEntry[] {
    const read = reader(db, id);
    const sourcesOf = citationsByOwner(read);
    const sensesOf = sensesByEntry(read, sourcesOf);
    const formsOf = formsByEntry(read, sourcesOf);
    const pronunciationsOf = pronunciationsByEntry(read, sourcesOf);
    const etymologiesOf = etymologiesByEntry(read, sourcesOf);
    return entryRows(read).map((r) => {
        const entry: LexicalEntry = {
            id: r.id,
            lemma: r.lemma,
            language: "bn",
            senses: sensesOf(r.id),
            forms: formsOf(r.id),
            pronunciations: pronunciationsOf(r.id),
            etymologies: etymologiesOf(r.id),
            sources: sourcesOf(r.id),
            review: reviewOf(r),
        };
        if (r.homograph !== null) entry.homograph = r.homograph;
        if (r.extensions !== null) entry.extensions = JSON.parse(r.extensions);
        if (r.editorial_note !== null) entry.editorial_note = r.editorial_note;
        return entry;
    });
}

function reader(db: Db, id: string | null): Reader {
    // Filters are spelled out per case so one entry uses the indexes.
    const one = id !== null;
    const byId = sql.placeholder("id");
    return {
        db,
        byEntry: (col) => (one ? eq(col, byId) : undefined),
        inSenses: (col) =>
            one
                ? inArray(
                      col,
                      db.select({ id: senses.id }).from(senses).where(eq(senses.entry_id, byId)),
                  )
                : undefined,
        inForms: (col) =>
            one
                ? inArray(
                      col,
                      db.select({ id: forms.id }).from(forms).where(eq(forms.entry_id, byId)),
                  )
                : undefined,
        rows: <T>(key: string, build: () => Preparable<T>): T[] => {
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
        },
    };
}

function entryRows({ db, rows, byEntry }: Reader): EntryRow[] {
    return rows("entries", () =>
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
}

function citationsByOwner({ db, rows, byEntry }: Reader): ItemsOf<Citation> {
    const found = rows("citations", () =>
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
    return itemsBy(
        found,
        (r) => r.owner,
        (r) => {
            const c: Citation = { source: r.source };
            if (r.ref !== null) c.ref = r.ref;
            if (r.url !== null) c.url = r.url;
            if (r.note !== null) c.note = r.note;
            return c;
        },
    );
}

function sensesByEntry(read: Reader, sourcesOf: ItemsOf<Citation>): ItemsOf<Sense> {
    const { db, rows, byEntry } = read;
    const glossesOf = glossesBySense(read);
    const labelsOf = labelsBySense(read);
    const examplesOf = examplesBySense(read, sourcesOf);
    const relationsOf = relationsBySense(read, sourcesOf);
    const imagesOf = imagesBySense(read, sourcesOf);
    const found = rows("senses", () =>
        db
            .select({
                usage: senses.usage,
                id: senses.id,
                entry_id: senses.entry_id,
                part_of_speech: senses.part_of_speech,
                definition_bn: senses.definition_bn,
                definition_en: senses.definition_en,
            })
            .from(senses)
            .where(byEntry(senses.entry_id))
            .orderBy(asc(senses.entry_id), asc(senses.position)),
    );
    return itemsBy(
        found,
        (r) => r.entry_id,
        (r) => ({
            ...(r.usage === null ? {} : { usage: JSON.parse(r.usage) as Usage }),
            id: r.id,
            part_of_speech: r.part_of_speech as Sense["part_of_speech"],
            definition_bn: r.definition_bn,
            definition_en: r.definition_en,
            glosses_en: glossesOf(r.id),
            labels: labelsOf(r.id),
            examples: examplesOf(r.id),
            relations: relationsOf(r.id),
            images: imagesOf(r.id),
            sources: sourcesOf(r.id),
        }),
    );
}

function glossesBySense({ db, rows, inSenses }: Reader): ItemsOf<string> {
    const found = rows("glosses", () =>
        db
            .select({ owner: sense_glosses.sense_id, text: sense_glosses.text })
            .from(sense_glosses)
            .where(inSenses(sense_glosses.sense_id))
            .orderBy(asc(sense_glosses.sense_id), asc(sense_glosses.position)),
    );
    return itemsBy(
        found,
        (r) => r.owner,
        (r) => r.text,
    );
}

function labelsBySense({ db, rows, inSenses }: Reader): ItemsOf<string> {
    const found = rows("labels", () =>
        db
            .select({ owner: sense_labels.sense_id, text: sense_labels.label })
            .from(sense_labels)
            .where(inSenses(sense_labels.sense_id))
            .orderBy(asc(sense_labels.sense_id), asc(sense_labels.position)),
    );
    return itemsBy(
        found,
        (r) => r.owner,
        (r) => r.text,
    );
}

function examplesBySense(
    { db, rows, inSenses }: Reader,
    sourcesOf: ItemsOf<Citation>,
): ItemsOf<Example> {
    const found = rows("examples", () =>
        db
            .select({
                usage: examples.usage,
                id: examples.id,
                sense_id: examples.sense_id,
                text_bn: examples.text_bn,
                translation_en: examples.translation_en,
                origin: examples.origin,
            })
            .from(examples)
            .where(inSenses(examples.sense_id))
            .orderBy(asc(examples.sense_id), asc(examples.position)),
    );
    return itemsBy(
        found,
        (r) => r.sense_id,
        (r) => ({
            ...(r.usage === null ? {} : { usage: JSON.parse(r.usage) as Usage }),
            id: r.id,
            text_bn: r.text_bn,
            translation_en: r.translation_en,
            origin: r.origin as Example["origin"],
            sources: sourcesOf(r.id),
        }),
    );
}

function relationsBySense(
    { db, rows, inSenses }: Reader,
    sourcesOf: ItemsOf<Citation>,
): ItemsOf<Relation> {
    const found = rows("relations", () =>
        db
            .select({
                usage: relations.usage,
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
    );
    return itemsBy(
        found,
        (r) => r.sense_id,
        (r) => ({
            ...(r.usage === null ? {} : { usage: JSON.parse(r.usage) as Usage }),
            type: r.type as Relation["type"],
            target: relationTarget(r),
            sources: sourcesOf(relationOwner(r.sense_id, r.position)),
        }),
    );
}

function imagesBySense(
    { db, rows, inSenses }: Reader,
    sourcesOf: ItemsOf<Citation>,
): ItemsOf<Image> {
    const found = rows("images", () =>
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
    );
    return itemsBy(
        found,
        (r) => r.sense_id,
        (r) => ({
            id: r.id,
            file: r.file,
            caption_bn: r.caption_bn,
            author: r.author,
            license: { name: r.license_name, spdx: r.license_spdx, url: r.license_url },
            original_url: r.original_url,
            sources: sourcesOf(r.id),
        }),
    );
}

function formsByEntry(read: Reader, sourcesOf: ItemsOf<Citation>): ItemsOf<Form> {
    const { db, rows, byEntry } = read;
    const featuresOf = featuresByForm(read);
    const found = rows("forms", () =>
        db
            .select({
                usage: forms.usage,
                id: forms.id,
                entry_id: forms.entry_id,
                text: forms.text,
                type: forms.type,
            })
            .from(forms)
            .where(byEntry(forms.entry_id))
            .orderBy(asc(forms.entry_id), asc(forms.position)),
    );
    return itemsBy(
        found,
        (r) => r.entry_id,
        (r) => ({
            ...(r.usage === null ? {} : { usage: JSON.parse(r.usage) as Usage }),
            id: r.id,
            text: r.text,
            type: r.type as Form["type"],
            features: featuresOf(r.id),
            sources: sourcesOf(r.id),
        }),
    );
}

function featuresByForm({ db, rows, inForms }: Reader): ItemsOf<string> {
    const found = rows("features", () =>
        db
            .select({ owner: form_features.form_id, text: form_features.feature })
            .from(form_features)
            .where(inForms(form_features.form_id))
            .orderBy(asc(form_features.form_id), asc(form_features.position)),
    );
    return itemsBy(
        found,
        (r) => r.owner,
        (r) => r.text,
    );
}

function pronunciationsByEntry(
    { db, rows, byEntry }: Reader,
    sourcesOf: ItemsOf<Citation>,
): ItemsOf<Pronunciation> {
    const found = rows("pronunciations", () =>
        db
            .select({
                usage: pronunciations.usage,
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
    );
    return itemsBy(
        found,
        (r) => r.entry_id,
        (r) => ({
            ...(r.usage === null ? {} : { usage: JSON.parse(r.usage) as Usage }),
            id: r.id,
            ipa: r.ipa,
            phonetic_bn: r.phonetic_bn,
            region: r.region,
            audio:
                r.audio_file === null
                    ? null
                    : {
                          file: r.audio_file,
                          contributor: r.audio_contributor,
                          sources: sourcesOf(audioOwner(r.id)),
                      },
            sources: sourcesOf(r.id),
        }),
    );
}

function etymologiesByEntry(
    { db, rows, byEntry }: Reader,
    sourcesOf: ItemsOf<Citation>,
): ItemsOf<Etymology> {
    const found = rows("etymologies", () =>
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
    );
    return itemsBy(
        found,
        (r) => r.entry_id,
        (r) => ({
            id: r.id,
            text_bn: r.text_bn,
            text_en: r.text_en,
            sources: sourcesOf(r.id),
        }),
    );
}

function reviewOf(r: EntryRow): Review {
    const review: Review = { status: r.review_status as Review["status"] };
    if (r.reviewed_by !== null) review.reviewed_by = r.reviewed_by;
    if (r.reviewed_at !== null) review.reviewed_at = r.reviewed_at;
    if (r.review_note !== null) review.note = r.review_note;
    return review;
}

function relationTarget(r: RelationRow): Relation["target"] {
    if (r.target_entry === null) return { lemma: r.target_lemma ?? "" };
    return r.target_sense === null
        ? { entry: r.target_entry }
        : { entry: r.target_entry, sense: r.target_sense };
}

/** Groups rows by their owner's ID; an owner's rows become items when they are asked for. */
function itemsBy<R, T>(
    rows: readonly R[],
    ownerOf: (row: R) => string,
    toItem: (row: R) => T,
): ItemsOf<T> {
    const groups = new Map<string, R[]>();
    for (const row of rows) {
        const owner = ownerOf(row);
        const list = groups.get(owner);
        if (list === undefined) groups.set(owner, [row]);
        else list.push(row);
    }
    return (owner) => (groups.get(owner) ?? []).map(toItem);
}

// #endregion

/** The owner name under which a relation's citations are stored (relations have no ID). */
function relationOwner(senseId: string, position: number): string {
    return `${senseId}#r${position}`;
}

/** The owner name for a recording's own citations, apart from its pronunciation's. */
function audioOwner(pronunciationId: string): string {
    return `${pronunciationId}#audio`;
}
