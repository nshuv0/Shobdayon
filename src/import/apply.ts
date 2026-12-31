import { createHash } from "node:crypto";
import type { LexicalEntry, Relation } from "../schema/entry";
import type { IdMap } from "./id-map";
import type { Contribution, ItemDraft, SourceId } from "./types";

export type ImportCounts = {
    newEntries: number;
    created: number;
    updated: number;
    unchanged: number;
    /** Items left alone because a human changed or deleted them since the last import. */
    editedByHuman: number;
    /** Items not applied because their entry is no longer a draft. */
    blockedByReview: number;
};

export type ImportResult = {
    /** Entries (by ID) that are new or differ from the input; write these. */
    changed: Map<string, LexicalEntry>;
    idMap: IdMap;
    counts: ImportCounts;
    notes: { key: string; message: string }[];
};

type Kind = ItemDraft["kind"];
type ListName = "senses" | "forms" | "pronunciations" | "etymologies";
type WithId = { id: string };

const LIST: Record<Kind, ListName> = {
    sense: "senses",
    form: "forms",
    pronunciation: "pronunciations",
    etymology: "etymologies",
};
const PREFIX: Record<Kind, string> = { sense: "s", form: "f", pronunciation: "p", etymology: "y" };

/**
 * Merges one source's contributions into the entries. Pure: works on copies and returns
 * what changed. One entry per NFC lemma; IDs come from the ID map; items a human changed
 * since the last import, and entries that are no longer drafts, are never touched.
 */
export function applyImport(
    entries: ReadonlyMap<string, LexicalEntry>,
    source: SourceId,
    contributions: readonly Contribution[],
    idMapIn: IdMap,
    reserved?: { next: string; items: Iterable<string> },
): ImportResult {
    const run = new ImportRun(entries, source, structuredClone(idMapIn), reserved);
    const sorted = [...contributions].sort((a, b) => compare(a.key, b.key));
    // Pick or create every entry first, so relations can resolve against all lemmas.
    const entryOf = new Map<string, string>();
    for (const c of sorted) {
        const id = run.entryFor(c);
        if (id !== undefined) entryOf.set(c.key, id);
    }
    for (const c of sorted) {
        const entryId = entryOf.get(c.key);
        if (entryId !== undefined) run.apply(c, entryId);
    }
    return run.result();
}

/** Stable hash of an item: key order does not matter. */
export function itemHash(value: unknown): string {
    return createHash("sha256").update(stableStringify(value)).digest("hex").slice(0, 16);
}

class ImportRun {
    private readonly working = new Map<string, LexicalEntry>();
    private readonly lemmaIndex = new Map<string, string[]>();
    private readonly highWater = new Map<string, number>();
    private nextEntry: number;
    private readonly counts: ImportCounts = {
        newEntries: 0,
        created: 0,
        updated: 0,
        unchanged: 0,
        editedByHuman: 0,
        blockedByReview: 0,
    };
    private readonly notes: { key: string; message: string }[] = [];

    constructor(
        private readonly entries: ReadonlyMap<string, LexicalEntry>,
        private readonly source: SourceId,
        private readonly idMap: IdMap,
        reserved?: { next: string; items: Iterable<string> },
    ) {
        let max = 0;
        for (const id of [...entries.keys()].sort(compare)) {
            const entry = entries.get(id);
            if (entry === undefined) continue;
            max = Math.max(max, entryNumber(id));
            this.indexLemma(entry.lemma, id);
        }
        for (const id of Object.values(idMap.records)) max = Math.max(max, entryNumber(id));
        this.nextEntry = Math.max(max + 1, reserved ? entryNumber(reserved.next) : 1);
        if (reserved) for (const id of reserved.items) this.bumpHighWater(id);
        for (const { id } of Object.values(idMapIn(idMap))) this.bumpHighWater(id);
    }

    /** The entry a contribution belongs to: remembered, else the unique lemma match, else new. */
    entryFor(c: Contribution): string | undefined {
        const lemma = c.lemma.trim().normalize("NFC");
        const remembered = this.idMap.records[c.key];
        // A remembered record whose word was removed stays suppressed until restored.
        if (remembered !== undefined && !this.entries.has(remembered)) {
            this.counts.editedByHuman += c.items.length + Number(c.extensions !== undefined);
            this.notes.push({ key: c.key, message: `Skipped removed word ${remembered}.` });
            return undefined;
        }
        let id = remembered;
        if (id === undefined) {
            const ids = this.lemmaIndex.get(lemma) ?? [];
            id = ids[0];
            if (ids.length > 1) {
                this.notes.push({
                    key: c.key,
                    message: `Lemma ${lemma} matches several entries (${ids.join(", ")}); used ${id}.`,
                });
            }
        }
        if (id === undefined) id = this.createEntry(lemma);
        this.idMap.records[c.key] = id;
        return id;
    }

    apply(c: Contribution, entryId: string): void {
        for (const message of c.notes ?? []) this.notes.push({ key: c.key, message });
        const entry = this.get(entryId);
        if (entry === undefined) return;
        const slots = c.items.length + (c.extensions === undefined ? 0 : 1);
        if (entry.review.status !== "draft") {
            this.counts.blockedByReview += slots;
            return;
        }
        for (const item of [...c.items].sort((a, b) => compare(a.key, b.key))) {
            this.applyItem(entryId, `${c.key}|${item.key}`, item);
        }
        if (c.extensions !== undefined) this.applyExtensions(entryId, c.key, c.extensions);
    }

    result(): ImportResult {
        const changed = new Map<string, LexicalEntry>();
        for (const [id, entry] of this.working) {
            const original = this.entries.get(id);
            if (original === undefined || stableStringify(original) !== stableStringify(entry)) {
                changed.set(id, entry);
            }
        }
        return { changed, idMap: this.idMap, counts: this.counts, notes: this.notes };
    }

    // #region Items

    private applyItem(entryId: string, fullKey: string, item: ItemDraft): void {
        const value = this.resolveRelations(entryId, nfcDeep(item.value));
        const prev = this.idMap.items[fullKey];
        const list = LIST[item.kind];
        if (prev !== undefined) {
            const current = (this.get(entryId)?.[list] as WithId[] | undefined)?.find(
                (x) => x.id === prev.id,
            );
            if (current === undefined || itemHash(current) !== prev.hash) {
                this.counts.editedByHuman++;
                return;
            }
            const built = buildItem(item.kind, prev.id, value);
            const hash = itemHash(built);
            if (hash === prev.hash) {
                this.counts.unchanged++;
                return;
            }
            const items = this.edit(entryId)[list] as WithId[];
            items.splice(
                items.findIndex((x) => x.id === prev.id),
                1,
                built,
            );
            this.idMap.items[fullKey] = { id: prev.id, hash };
            this.counts.updated++;
        } else {
            const id = this.allocate(entryId, item.kind);
            const built = buildItem(item.kind, id, value);
            (this.edit(entryId)[list] as WithId[]).push(built);
            this.idMap.items[fullKey] = { id, hash: itemHash(built) };
            this.counts.created++;
        }
        this.ensureEntrySource(entryId);
    }

    private applyExtensions(entryId: string, recordKey: string, value: unknown): void {
        const fullKey = `${recordKey}|ext`;
        const prev = this.idMap.items[fullKey];
        const hash = itemHash(value);
        const current = extensionsOf(this.get(entryId))[this.source];
        const currentValue = isRecord(current) ? current[recordKey] : undefined;
        if (prev !== undefined) {
            if (currentValue === undefined || itemHash(currentValue) !== prev.hash) {
                this.counts.editedByHuman++;
                return;
            }
            if (hash === prev.hash) {
                this.counts.unchanged++;
                return;
            }
            this.counts.updated++;
        } else {
            this.counts.created++;
        }
        const entry = this.edit(entryId);
        const extensions = extensionsOf(entry);
        const bySource = extensions[this.source];
        extensions[this.source] = { ...(isRecord(bySource) ? bySource : {}), [recordKey]: value };
        entry.extensions = extensions;
        this.idMap.items[fullKey] = { id: `${entryId}:ext`, hash };
        this.ensureEntrySource(entryId);
    }

    /** `{ lemma }` targets become `{ entry }` when exactly one other entry has that lemma. */
    private resolveRelations<T>(entryId: string, value: T): T {
        if (!isRecord(value) || !Array.isArray(value["relations"])) return value;
        const relations = (value["relations"] as Relation[]).map((rel): Relation => {
            if (!("lemma" in rel.target)) return rel;
            const ids = this.lemmaIndex.get(rel.target.lemma.normalize("NFC")) ?? [];
            const target = ids[0];
            return ids.length === 1 && target !== undefined && target !== entryId
                ? { ...rel, target: { entry: target } }
                : rel;
        });
        return { ...value, relations };
    }

    // #endregion

    // #region Entries and IDs

    private get(id: string): LexicalEntry | undefined {
        return this.working.get(id) ?? this.entries.get(id);
    }

    private edit(id: string): LexicalEntry {
        let entry = this.working.get(id);
        if (entry === undefined) {
            const original = this.entries.get(id);
            if (original === undefined) throw new Error(`Unknown entry ${id}`);
            entry = structuredClone(original);
            this.working.set(id, entry);
        }
        return entry;
    }

    private createEntry(lemma: string): string {
        const id = `bn:${String(this.nextEntry++).padStart(6, "0")}`;
        this.working.set(id, {
            id,
            lemma,
            language: "bn",
            senses: [],
            forms: [],
            pronunciations: [],
            etymologies: [],
            sources: [{ source: this.source }],
            review: { status: "draft" },
        });
        this.indexLemma(lemma, id);
        this.counts.newEntries++;
        return id;
    }

    private ensureEntrySource(entryId: string): void {
        const entry = this.get(entryId);
        if (entry === undefined || entry.sources.some((s) => s.source === this.source)) return;
        this.edit(entryId).sources.push({ source: this.source });
    }

    /** Next unused number for this entry and kind; never reuses numbers of deleted items. */
    private allocate(entryId: string, kind: Kind): string {
        const prefix = `${entryId}:${PREFIX[kind]}`;
        for (const item of (this.get(entryId)?.[LIST[kind]] ?? []) as WithId[]) {
            this.bumpHighWater(item.id);
        }
        const next = (this.highWater.get(prefix) ?? 0) + 1;
        this.highWater.set(prefix, next);
        return `${prefix}${next}`;
    }

    private bumpHighWater(itemId: string): void {
        const m = /^(.*:[sfpy])(\d+)$/.exec(itemId);
        if (m === null || m[1] === undefined || m[2] === undefined) return;
        const n = Number(m[2]);
        if (n > (this.highWater.get(m[1]) ?? 0)) this.highWater.set(m[1], n);
    }

    private indexLemma(lemma: string, id: string): void {
        const key = lemma.normalize("NFC");
        const ids = this.lemmaIndex.get(key);
        if (ids === undefined) this.lemmaIndex.set(key, [id]);
        else ids.push(id);
    }

    // #endregion
}

function buildItem(kind: Kind, id: string, value: unknown): WithId & Record<string, unknown> {
    if (kind === "sense" && isRecord(value) && Array.isArray(value["examples"])) {
        const examples = (value["examples"] as unknown[]).map((ex, i) => ({
            id: `${id}:e${i + 1}`,
            ...(isRecord(ex) ? ex : {}),
        }));
        return { id, ...value, examples };
    }
    return { id, ...(isRecord(value) ? value : {}) };
}

function extensionsOf(entry: LexicalEntry | undefined): Record<string, unknown> {
    return { ...((entry?.extensions ?? {}) as Record<string, unknown>) };
}

function idMapIn(map: IdMap): IdMap["items"] {
    return map.items;
}

function entryNumber(id: string): number {
    const m = /^bn:(\d+)$/.exec(id);
    return m?.[1] === undefined ? 0 : Number(m[1]);
}

function nfcDeep<T>(value: T): T {
    if (typeof value === "string") return value.normalize("NFC") as T;
    if (Array.isArray(value)) return value.map(nfcDeep) as T;
    if (isRecord(value)) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value)) out[k] = nfcDeep(v);
        return out as T;
    }
    return value;
}

function stableStringify(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
    if (isRecord(value)) {
        const keys = Object.keys(value)
            .filter((k) => value[k] !== undefined)
            .sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
    }
    return JSON.stringify(value);
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}

function compare(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}
