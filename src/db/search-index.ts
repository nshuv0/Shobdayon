import { asc, eq, gt, sql } from "drizzle-orm";
import { banglaSound, skeleton } from "../search/sound";
import { normalizedForm, searchKey } from "../text/unicode";
import type { Db } from "./open";
import {
    entries,
    examples,
    forms,
    relations,
    search_index_version,
    search_keys,
    search_uses,
    senses,
} from "./schema";

type SoundRow = typeof search_keys.$inferInsert;

/** Raise it when `src/search/sound.ts` gives other sounds; the next start rebuilds the index. */
const VERSION = 3;
const BATCH = 1000;

/** The sounds one entry is found by: its headword and every form that sounds different. */
export function soundRows(entry_id: string, lemma: string, inflected: string[]): SoundRow[] {
    const words = new Set(readings(lemma));
    const others = new Set(inflected.flatMap(readings)).difference(words);
    const row = (kind: SoundRow["kind"], sound: string): SoundRow => ({
        entry_id,
        kind,
        key: skeleton(sound),
        sound,
    });
    return [...[...words].map((s) => row("word", s)), ...[...others].map((s) => row("form", s))];
}

/** A nasal vowel is typed with an n or without: "chand" and "chad" are both চাঁদ. */
function readings(text: string): string[] {
    const sound = banglaSound(searchKey(text));
    if (sound === "") return [];
    return sound.includes("~") ? [sound, sound.replaceAll("~", "n")] : [sound];
}

/** False after a failed or unfinished rebuild: old keys must not be searched. */
export function indexReady(db: Db): boolean {
    const row = db
        .select()
        .from(search_index_version)
        .where(eq(search_index_version.version, VERSION))
        .get();
    return row !== undefined;
}

/** Rebuilds an index made by an older version, all or nothing. */
export function ensureSearchIndex(db: Db): void {
    if (indexReady(db)) return;
    db.transaction(
        (tx) => {
            // Another process may have finished while this one waited for the write lock.
            if (indexReady(tx)) return;
            rebuildSounds(tx);
            countUses(tx);
            tx.delete(search_index_version).run();
            tx.insert(search_index_version).values({ version: VERSION }).run();
        },
        { behavior: "immediate" },
    );
}

function rebuildSounds(db: Db): void {
    db.delete(search_keys).run();
    const insert = db
        .insert(search_keys)
        .values({
            entry_id: sql.placeholder("entry_id"),
            kind: sql.placeholder("kind"),
            key: sql.placeholder("key"),
            sound: sql.placeholder("sound"),
        })
        .prepare();
    const formsOf = db
        .select({ id: forms.id, text: forms.text, normalized: forms.normalized })
        .from(forms)
        .where(eq(forms.entry_id, sql.placeholder("id")))
        .prepare();
    let last = "";
    for (;;) {
        const batch = db
            .select({ id: entries.id, lemma: entries.lemma })
            .from(entries)
            .where(gt(entries.id, last))
            .orderBy(asc(entries.id))
            .limit(BATCH)
            .all();
        if (batch.length === 0) return;
        for (const { id, lemma } of batch) {
            const inflected = formsOf.all({ id });
            for (const f of inflected) {
                const normalized = normalizedForm(f.text);
                if (normalized !== f.normalized)
                    db.update(forms).set({ normalized }).where(eq(forms.id, f.id)).run();
            }
            const texts = inflected.map((f) => f.text);
            for (const row of soundRows(id, lemma, texts)) insert.run(row);
            last = id;
        }
    }
}

/**
 * Counts how often definitions, examples and relations use each headword, directly or in one of its
 * forms. There is no outside word list with a usable licence, and this one tells জল from নীর.
 */
export function countUses(db: Db): void {
    const seen = new Map<string, number>();
    const add = (word: string, n: number) => seen.set(word, (seen.get(word) ?? 0) + n);
    const read = (text: string | null) => {
        for (const word of searchKey(text ?? "").match(/[\u0980-\u09ff]+/gu) ?? []) add(word, 1);
    };
    for (const r of db.select({ text: senses.definition_bn }).from(senses).all()) read(r.text);
    for (const r of db.select({ text: examples.text_bn }).from(examples).all()) read(r.text);
    for (const r of db.select({ text: relations.target_lemma }).from(relations).all()) read(r.text);

    const headwords = new Set(
        db
            .select({ key: entries.search_key })
            .from(entries)
            .all()
            .map((r) => r.key),
    );
    const parents = new Map<string, Set<string>>();
    const inflected = db
        .select({ text: forms.text, normalized: forms.normalized, key: entries.search_key })
        .from(forms)
        .innerJoin(entries, eq(entries.id, forms.entry_id))
        .all();
    for (const f of inflected) {
        const form = f.normalized ?? f.text;
        const known = parents.get(form);
        if (known === undefined) parents.set(form, new Set([f.key]));
        else known.add(f.key);
    }

    const uses = new Map<string, number>();
    for (const [word, n] of seen) {
        const owners = headwords.has(word) ? [word] : [...(parents.get(word) ?? [])];
        for (const key of owners) uses.set(key, (uses.get(key) ?? 0) + n / owners.length);
    }
    db.delete(search_uses).run();
    const insert = db
        .insert(search_uses)
        .values({ word: sql.placeholder("word"), uses: sql.placeholder("uses") })
        .prepare();
    for (const [word, n] of uses) insert.run({ word, uses: Math.ceil(n) });
}
