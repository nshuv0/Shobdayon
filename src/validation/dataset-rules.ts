import type { LexicalEntry, Relation } from "../schema/entry";
import { comparisonKey } from "../text/unicode";
import { FINDING_SEVERITY, type Finding, type FindingCode } from "./types";

/** Light projection of an entry: only what the cross-entry rules need, so memory stays small. */
export type IndexedEntry = {
    file: string;
    id: string;
    lemma: string;
    homograph?: number;
    /** Entry and child IDs with their JSON pointers. */
    ids: { id: string; path: string }[];
    senses: { id: string; path: string; relations: Relation[] }[];
};

type Add = (code: FindingCode, item: IndexedEntry, path: string, message: string) => void;

export function toIndexEntry(file: string, entry: LexicalEntry): IndexedEntry {
    const out: IndexedEntry = {
        file,
        id: entry.id,
        lemma: entry.lemma,
        ids: [...idsOf(entry)],
        senses: entry.senses.map((s, i) => ({
            id: s.id,
            path: `/senses/${i}`,
            relations: s.relations,
        })),
    };
    if (entry.homograph !== undefined) out.homograph = entry.homograph;
    return out;
}

/**
 * Cross-entry rules: duplicates and relations. Pure, no IO; expects schema-valid entries only.
 * To check one new entry, pass the existing index with it last: findings such as `duplicate-id`
 * then land on it.
 */
export function checkDataset(
    entries: readonly IndexedEntry[],
    resolve?: (id: string) => IndexedEntry | undefined,
): Finding[] {
    const findings: Finding[] = [];
    const add: Add = (code, { file, id }, path, message) => {
        findings.push({
            code,
            severity: FINDING_SEVERITY[code],
            file,
            entry_id: id,
            path,
            message,
        });
    };

    checkDuplicateIds(entries, add);
    checkLemmas(entries, add);
    checkRelations(entries, add, resolve);
    return findings;
}

// #region Rules

function checkDuplicateIds(entries: readonly IndexedEntry[], add: Add): void {
    const seen = new Map<string, string>();
    for (const item of entries) {
        for (const { id, path } of item.ids) {
            const firstFile = seen.get(id);
            if (firstFile === undefined) {
                seen.set(id, item.file);
            } else {
                add("duplicate-id", item, path, `ID "${id}" is already used in ${firstFile}.`);
            }
        }
    }
}

function checkLemmas(entries: readonly IndexedEntry[], add: Add): void {
    for (const [lemma, group] of groupBy(entries, (i) => i.lemma.normalize("NFC"))) {
        if (group.length < 2) continue;
        const homographs = group.map((i) => i.homograph);
        const distinct =
            homographs.every((h) => h !== undefined) && new Set(homographs).size === group.length;
        if (distinct) continue;
        for (const item of group) {
            const others = group.filter((o) => o !== item).map((o) => o.id);
            add(
                "duplicate-lemma",
                item,
                "/lemma",
                `Lemma "${lemma}" also appears on ${others.join(", ")} without distinct homograph numbers.`,
            );
        }
    }

    for (const group of groupBy(entries, (i) => comparisonKey(i.lemma)).values()) {
        const lemmas = new Set(group.map((i) => i.lemma.normalize("NFC")));
        if (lemmas.size < 2) continue;
        for (const item of group) {
            const own = item.lemma.normalize("NFC");
            const others = group.filter((o) => o.lemma.normalize("NFC") !== own);
            add(
                "possible-duplicate",
                item,
                "/lemma",
                `Lemma differs only in invisible characters or spacing from ${others.map((o) => o.id).join(", ")}.`,
            );
        }
    }
}

function checkRelations(
    entries: readonly IndexedEntry[],
    add: Add,
    resolve?: (id: string) => IndexedEntry | undefined,
): void {
    const byId = new Map<string, IndexedEntry>();
    for (const e of entries) {
        if (!byId.has(e.id)) byId.set(e.id, e);
    }
    for (const item of entries) {
        for (const sense of item.senses) {
            for (const [j, rel] of sense.relations.entries()) {
                const base = `${sense.path}/relations/${j}/target`;
                const target = rel.target;
                if ("lemma" in target) {
                    add(
                        "unresolved-relation",
                        item,
                        base,
                        `Relation target "${target.lemma}" is a bare lemma, not a resolved entry.`,
                    );
                    continue;
                }
                if (target.entry === item.id && target.sense === sense.id) {
                    add(
                        "relation-self",
                        item,
                        `${base}/sense`,
                        `Sense ${sense.id} has a relation to itself.`,
                    );
                    continue;
                }
                const targetEntry = byId.get(target.entry) ?? resolve?.(target.entry);
                if (targetEntry) byId.set(target.entry, targetEntry);
                if (targetEntry === undefined) {
                    add(
                        "relation-target",
                        item,
                        `${base}/entry`,
                        `Target entry ${target.entry} does not exist.`,
                    );
                } else if (
                    target.sense !== undefined &&
                    !targetEntry.senses.some((s) => s.id === target.sense)
                ) {
                    add(
                        "relation-target",
                        item,
                        `${base}/sense`,
                        `Target sense ${target.sense} does not exist in entry ${target.entry}.`,
                    );
                }
            }
        }
    }
}

// #endregion

// #region Helpers

/** Every ID in an entry with its JSON pointer. */
function* idsOf(entry: LexicalEntry): Generator<{ id: string; path: string }> {
    yield { id: entry.id, path: "/id" };
    for (const [i, f] of entry.forms.entries()) yield { id: f.id, path: `/forms/${i}/id` };
    for (const [i, p] of entry.pronunciations.entries()) {
        yield { id: p.id, path: `/pronunciations/${i}/id` };
    }
    for (const [i, y] of entry.etymologies.entries()) {
        yield { id: y.id, path: `/etymologies/${i}/id` };
    }
    for (const [i, s] of entry.senses.entries()) {
        yield { id: s.id, path: `/senses/${i}/id` };
        for (const [j, e] of s.examples.entries()) {
            yield { id: e.id, path: `/senses/${i}/examples/${j}/id` };
        }
        for (const [j, img] of s.images.entries()) {
            yield { id: img.id, path: `/senses/${i}/images/${j}/id` };
        }
    }
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
    const groups = new Map<string, T[]>();
    for (const item of items) {
        const k = key(item);
        const group = groups.get(k);
        if (group === undefined) groups.set(k, [item]);
        else group.push(item);
    }
    return groups;
}

// #endregion
