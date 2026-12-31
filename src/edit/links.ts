import { and, eq, ne } from "drizzle-orm";
import { readEntry } from "../db/entries";
import type { Db } from "../db/open";
import { relations, senses } from "../db/schema";
import type { LexicalEntry } from "../schema/entry";
import { checkDataset, toIndexEntry } from "../validation/dataset-rules";
import type { Finding } from "../validation/types";

/** Check references against the proposed state, including words outside the edit. */
export function checkLinks(db: Db, id: string, entry: LexicalEntry | null): Finding[] {
    const findings =
        entry === null
            ? []
            : checkDataset([toIndexEntry(id, entry)], (target) => {
                  const other = readEntry(db, target);
                  return other === null ? undefined : toIndexEntry(target, other);
              });
    for (const link of blockingLinks(db, id, entry)) {
        findings.push({
            code: "relation-target",
            severity: "error",
            file: id,
            entry_id: id,
            path: "/senses",
            message: `${link.from} still refers to ${link.target ?? id}.`,
        });
    }
    return findings;
}

/** Words that must be retargeted before this word or one of its senses can go away. */
export function blockingLinks(db: Db, id: string, entry: LexicalEntry | null) {
    const kept = new Set(entry?.senses.map((s) => s.id));
    return db
        .selectDistinct({ from: senses.entry_id, target: relations.target_sense })
        .from(relations)
        .innerJoin(senses, eq(senses.id, relations.sense_id))
        .where(and(eq(relations.target_entry, id), ne(senses.entry_id, id)))
        .all()
        .filter((link) => !entry || (link.target !== null && !kept.has(link.target)));
}
