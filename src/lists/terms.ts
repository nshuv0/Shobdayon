import { and, asc, eq } from "drizzle-orm";
import { logAudit } from "../auth/audit";
import { can } from "../auth/permissions";
import type { User } from "../auth/users";
import type { Db } from "../db/open";
import { list_terms } from "../db/schema";
import { SOURCE_ID_PATTERN } from "../schema/entry";
import { USAGE_LABELS } from "../schema/vocab";

export type TermKind = (typeof TERM_KINDS)[number];

/** A usage label or region a maintainer added, renamed or retired. */
export type Term = {
    kind: TermKind;
    code: string;
    nameBn: string;
    nameEn: string;
    retired: boolean;
};

export type TermProblem = "forbidden" | "code" | "name" | "taken" | "unknown";

export const TERM_KINDS = ["label", "region"] as const;

const CODE = new RegExp(SOURCE_ID_PATTERN, "u");
const NAME_MAX = 60;

/** The stored terms (of one kind, or all), by code. */
export function listTerms(db: Db, kind?: TermKind): Term[] {
    return db
        .select()
        .from(list_terms)
        .where(kind === undefined ? undefined : eq(list_terms.kind, kind))
        .orderBy(asc(list_terms.kind), asc(list_terms.code))
        .all()
        .map((r) => ({
            kind: r.kind === "region" ? "region" : "label",
            code: r.code,
            nameBn: r.name_bn,
            nameEn: r.name_en,
            retired: r.retired === 1,
        }));
}

/** Every usage label a word may carry: built in or added, retired ones included. */
export function knownLabels(db: Db): Set<string> {
    return new Set([...USAGE_LABELS, ...listTerms(db, "label").map((t) => t.code)]);
}

/**
 * Adds a term (`create`), or renames or retires one. `builtIn` are the codes the site has
 * without any row; a change to one of those stores a row that overrides it.
 */
export function saveTerm(
    db: Db,
    user: User,
    term: Term,
    opts: { create: boolean; builtIn: ReadonlySet<string> },
    now = new Date(),
): TermProblem | null {
    if (!can(user.role, "lists.manage")) return "forbidden";
    if (!CODE.test(term.code)) return "code";
    const nameBn = term.nameBn.normalize("NFC").trim();
    const nameEn = term.nameEn.normalize("NFC").trim();
    if ([nameBn, nameEn].some((n) => n === "" || n.length > NAME_MAX)) return "name";
    const stored =
        db
            .select({ code: list_terms.code })
            .from(list_terms)
            .where(and(eq(list_terms.kind, term.kind), eq(list_terms.code, term.code)))
            .get() !== undefined;
    const exists = stored || opts.builtIn.has(term.code);
    if (opts.create && exists) return "taken";
    if (!opts.create && !exists) return "unknown";

    const at = now.toISOString();
    const values = {
        name_bn: nameBn,
        name_en: nameEn,
        retired: term.retired ? 1 : 0,
        updated_at: at,
        updated_by: user.id,
    };
    db.transaction(() => {
        db.insert(list_terms)
            .values({ kind: term.kind, code: term.code, ...values })
            .onConflictDoUpdate({ target: [list_terms.kind, list_terms.code], set: values })
            .run();
        logAudit(
            db,
            {
                action: opts.create ? "term.add" : "term.change",
                actorId: user.id,
                details: {
                    kind: term.kind,
                    code: term.code,
                    bn: nameBn,
                    en: nameEn,
                    retired: term.retired,
                },
            },
            now,
        );
    });
    return null;
}
