import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { readEntry } from "../db/entries";
import type { Db } from "../db/open";
import { audit_log, citations, entries, entry_versions, proposals } from "../db/schema";
import { commitChange, currentVersion, storedJson } from "../edit/history";
import type { Citation, LexicalEntry } from "../schema/entry";
import { SHOBDAYON_SOURCE_ID } from "../schema/vocab";

const DELETED = "deleted user";
const REASON = "account deleted";

/** Only deletions that removed public credits have details in the audit log. */
export function creditRevision(db: Db): string {
    const last = db
        .select({ id: audit_log.id, at: audit_log.at })
        .from(audit_log)
        .where(and(eq(audit_log.action, "user.delete"), isNotNull(audit_log.details)))
        .orderBy(desc(audit_log.id))
        .limit(1)
        .get();
    return last ? `${last.id}:${last.at}` : "0";
}

/** Replace only generated account credits, never free text or third-party attributions. */
export function eraseCredits(db: Db, username: string, now: Date): boolean {
    let erased = false;
    const notes = ["Added by ", "Edited by ", "Uploaded by "].map((prefix) => prefix + username);
    const ids = new Set(
        db
            .select({ id: citations.entry_id })
            .from(citations)
            .where(and(eq(citations.source, SHOBDAYON_SOURCE_ID), inArray(citations.note, notes)))
            .all()
            .map((r) => r.id),
    );
    for (const { id } of db
        .select({ id: entries.id })
        .from(entries)
        .where(eq(entries.reviewed_by, username))
        .all())
        ids.add(id);

    for (const entryId of ids) {
        const entry = readEntry(db, entryId);
        if (!entry || !redact(entry, username)) continue;
        erased = true;
        // Advance the live revision so an open editor cannot put the old credit back.
        commitChange(
            db,
            {
                entryId,
                entry,
                baseN: currentVersion(db, entryId),
                kind: "edit",
                authorId: null,
                reason: REASON,
            },
            now,
        );
    }

    // Include the baseline just recorded, removed words and other authors' proposals.
    for (const row of db
        .select({ id: entry_versions.entry_id, n: entry_versions.n, json: entry_versions.json })
        .from(entry_versions)
        .where(sql`instr(${entry_versions.json}, ${username}) > 0`)
        .all()) {
        const entry = JSON.parse(row.json) as LexicalEntry;
        if (!redact(entry, username)) continue;
        erased = true;
        db.update(entry_versions)
            .set({ json: storedJson(entry) })
            .where(and(eq(entry_versions.entry_id, row.id), eq(entry_versions.n, row.n)))
            .run();
    }
    for (const row of db
        .select({ id: proposals.id, json: proposals.json })
        .from(proposals)
        .where(sql`instr(${proposals.json}, ${username}) > 0`)
        .all()) {
        const entry = JSON.parse(row.json) as LexicalEntry;
        if (redact(entry, username))
            db.update(proposals)
                .set({ json: storedJson(entry), updated_at: now.toISOString() })
                .where(eq(proposals.id, row.id))
                .run();
    }
    return erased;
}

function redact(entry: LexicalEntry, username: string): boolean {
    let changed = false;
    const clean = (sources: Citation[]) => {
        let uploaded = false;
        for (const c of sources) {
            if (c.source !== SHOBDAYON_SOURCE_ID) continue;
            for (const prefix of ["Added by ", "Edited by ", "Uploaded by "]) {
                if (c.note !== prefix + username) continue;
                c.note = prefix + DELETED;
                changed = true;
                if (prefix === "Uploaded by ") uploaded = true;
            }
        }
        return uploaded;
    };
    if (entry.review.reviewed_by === username) {
        entry.review.reviewed_by = DELETED;
        changed = true;
    }
    clean(entry.sources);
    for (const item of [
        ...entry.forms,
        ...entry.etymologies,
        ...entry.pronunciations,
        ...entry.senses,
    ])
        clean(item.sources);
    for (const p of entry.pronunciations) {
        if (p.audio && clean(p.audio.sources) && p.audio.contributor === username)
            p.audio.contributor = DELETED;
    }
    for (const s of entry.senses) {
        for (const item of [...s.examples, ...s.relations]) clean(item.sources);
        for (const image of s.images)
            if (clean(image.sources) && image.author === username) image.author = DELETED;
    }
    return changed;
}
