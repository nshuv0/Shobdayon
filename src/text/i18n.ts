import { and, eq, inArray, sql } from "drizzle-orm";
import { logAudit } from "../auth/audit";
import type { User } from "../auth/users";
import type { Db } from "../db/open";
import { localizations } from "../db/schema";
import { logger } from "../logging/logger";

export type Lang = (typeof LANGS)[number];
export type TextParams = Readonly<Record<string, string>>;
/** Interface text in one language: `t(key, params)`. */
export type TextFn = (key: string, params?: TextParams) => string;
export type TextResult = null | "unknown-key" | "blank" | "placeholders" | "stale";

/** What an import of one language file would do; `texts` is the file, flattened. */
export type ImportPlan = {
    lang: Lang;
    added: string[];
    changed: string[];
    removed: string[];
    texts: Map<string, string>;
};

export type ImportError = { path: string; problem: "not-object" | "not-text" | "blank" };

type Row = { text: string; updatedAt: string };

/** Interface languages; Bangla is the default. */
export const LANGS = ["bn", "en"] as const;

const PLACEHOLDER = /\{(\w+)\}/gu;
// Rows per statement (SQLite allows 32766 values in one).
const CHUNK = 1000;

/**
 * Interface text held in memory. The website loads it once and reads only from here; edits made
 * through `setText` and `applyImport` update it as well as the database.
 */
export class TextStore {
    private readonly warned = new Set<string>();

    private constructor(
        private readonly rows: Map<string, Map<Lang, Row>>,
        private readonly strict: boolean,
    ) {}

    /** `strict` makes a missing key throw (tests); otherwise the key itself is shown. */
    static load(db: Db, opts: { strict?: boolean } = {}): TextStore {
        const rows = new Map<string, Map<Lang, Row>>();
        for (const r of db.select().from(localizations).all()) {
            put(rows, r.key, r.lang as Lang, { text: r.text, updatedAt: r.updated_at });
        }
        return new TextStore(rows, opts.strict === true);
    }

    get(lang: Lang, key: string, params?: TextParams): string {
        const row = this.rows.get(key)?.get(lang);
        if (row === undefined) {
            if (this.strict) throw new Error(`Missing interface text ${lang}:${key}`);
            if (!this.warned.has(`${lang}:${key}`)) {
                this.warned.add(`${lang}:${key}`);
                logger.write("warn", { event: "text.missing", lang, key });
            }
            return key;
        }
        if (params === undefined) return row.text;
        return row.text.replace(PLACEHOLDER, (whole, name: string) => params[name] ?? whole);
    }

    has(lang: Lang, key: string): boolean {
        return this.rows.get(key)?.has(lang) === true;
    }

    keys(): string[] {
        return [...this.rows.keys()].sort();
    }

    row(key: string, lang: Lang): Row | null {
        return this.rows.get(key)?.get(lang) ?? null;
    }

    /** Keeps memory in step with a database write. Used by this module only. */
    update(key: string, lang: Lang, row: Row | null): void {
        if (row !== null) put(this.rows, key, lang, row);
        else {
            this.rows.get(key)?.delete(lang);
            if (this.rows.get(key)?.size === 0) this.rows.delete(key);
        }
    }
}

/** Placeholder names in a text, sorted and unique. */
export function placeholders(text: string): string[] {
    return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1] ?? ""))].sort();
}

/**
 * Edits one existing text. It must stay non-blank, keep its placeholders, and start from the
 * current version (`baseUpdatedAt`). Returns null when saved and logged.
 */
export function setText(
    db: Db,
    store: TextStore,
    user: User,
    input: { key: string; lang: Lang; text: string; baseUpdatedAt: string },
    now = new Date(),
): TextResult {
    // Browsers send a textarea's line breaks as CR LF.
    const text = input.text.replace(/\r\n?/gu, "\n").normalize("NFC").trim();
    const current = db
        .select({ text: localizations.text, updated_at: localizations.updated_at })
        .from(localizations)
        .where(and(eq(localizations.key, input.key), eq(localizations.lang, input.lang)))
        .get();
    if (current === undefined) return "unknown-key";
    if (text === "") return "blank";
    if (placeholders(text).join() !== placeholders(current.text).join()) return "placeholders";
    if (current.updated_at !== input.baseUpdatedAt) return "stale";
    const at = now.toISOString();
    db.transaction(() => {
        db.update(localizations)
            .set({ text, updated_at: at, updated_by: user.id })
            .where(and(eq(localizations.key, input.key), eq(localizations.lang, input.lang)))
            .run();
        logAudit(
            db,
            {
                action: "text.change",
                actorId: user.id,
                details: { key: input.key, lang: input.lang, before: current.text, after: text },
            },
            now,
        );
    });
    store.update(input.key, input.lang, { text, updatedAt: at });
    return null;
}

/**
 * Saves one key's languages from one form. A language whose text was not edited is left alone
 * (`"unchanged"`); each of the others is saved or refused on its own, as by {@link setText}.
 */
export function setTexts(
    db: Db,
    store: TextStore,
    user: User,
    key: string,
    cells: readonly { lang: Lang; text: string; baseUpdatedAt: string }[],
    now = new Date(),
): Map<Lang, TextResult | "unchanged"> {
    const results = new Map<Lang, TextResult | "unchanged">();
    for (const cell of cells) {
        const typed = cell.text.replace(/\r\n?/gu, "\n").normalize("NFC").trim();
        if (store.row(key, cell.lang)?.text.trim() === typed) results.set(cell.lang, "unchanged");
        else results.set(cell.lang, setText(db, store, user, { key, ...cell }, now));
    }
    return results;
}

/** Checks a language file and works out what importing it would change. Writes nothing. */
export function planImport(
    db: Db,
    lang: Lang,
    json: unknown,
): { ok: true; plan: ImportPlan } | { ok: false; errors: ImportError[] } {
    if (!isObject(json)) return { ok: false, errors: [{ path: "", problem: "not-object" }] };
    const texts = new Map<string, string>();
    const errors: ImportError[] = [];
    flatten(json, [], texts, errors);
    if (errors.length > 0) return { ok: false, errors };
    const current = currentTexts(db, lang);
    const plan: ImportPlan = { lang, added: [], changed: [], removed: [], texts };
    for (const [key, text] of [...texts].sort(byKey)) {
        const before = current.get(key);
        if (before === undefined) plan.added.push(key);
        else if (before !== text) plan.changed.push(key);
    }
    plan.removed = [...current.keys()].filter((k) => !texts.has(k)).sort();
    return { ok: true, plan };
}

/**
 * Makes the language's texts match the planned file exactly (the file wins), in one transaction.
 * Returns keys whose placeholders now differ from the other language.
 */
export function applyImport(
    db: Db,
    store: TextStore | null,
    plan: ImportPlan,
    user: User | null,
    now = new Date(),
): { placeholderWarnings: string[] } {
    const at = now.toISOString();
    const userId = user?.id ?? null;
    db.transaction(() => {
        for (let i = 0; i < plan.removed.length; i += CHUNK) {
            db.delete(localizations)
                .where(
                    and(
                        eq(localizations.lang, plan.lang),
                        inArray(localizations.key, plan.removed.slice(i, i + CHUNK)),
                    ),
                )
                .run();
        }
        const rows = [...plan.added, ...plan.changed].map((key) => ({
            key,
            lang: plan.lang,
            text: plan.texts.get(key) ?? "",
            updated_at: at,
            updated_by: userId,
        }));
        for (let i = 0; i < rows.length; i += CHUNK) {
            db.insert(localizations)
                .values(rows.slice(i, i + CHUNK))
                .onConflictDoUpdate({
                    target: [localizations.lang, localizations.key],
                    set: {
                        text: sql`excluded.text`,
                        updated_at: sql`excluded.updated_at`,
                        updated_by: sql`excluded.updated_by`,
                    },
                })
                .run();
        }
        logAudit(
            db,
            {
                action: "text.import",
                actorId: userId,
                details: {
                    lang: plan.lang,
                    added: plan.added.length,
                    changed: plan.changed.length,
                    removed: plan.removed.length,
                },
            },
            now,
        );
    });
    if (store !== null) {
        for (const key of plan.removed) store.update(key, plan.lang, null);
        for (const key of [...plan.added, ...plan.changed]) {
            store.update(key, plan.lang, { text: plan.texts.get(key) ?? "", updatedAt: at });
        }
    }
    const other = currentTexts(db, plan.lang === "bn" ? "en" : "bn");
    const placeholderWarnings = [...plan.texts]
        .filter(([key, text]) => {
            const there = other.get(key);
            return there !== undefined && placeholders(there).join() !== placeholders(text).join();
        })
        .map(([key]) => key)
        .sort();
    return { placeholderWarnings };
}

/** One language as a nested JSON file: keys sorted, 4-space indent, final newline. */
export function exportTexts(db: Db, lang: Lang): string {
    const root: Record<string, unknown> = {};
    for (const [key, text] of [...currentTexts(db, lang)].sort(byKey)) {
        const parts = key.split(".");
        let node = root;
        for (const part of parts.slice(0, -1)) {
            const next = node[part];
            if (isObject(next)) node = next;
            else {
                const created: Record<string, unknown> = {};
                node[part] = created;
                node = created;
            }
        }
        node[parts[parts.length - 1] ?? key] = text;
    }
    return `${JSON.stringify(root, null, 4)}\n`;
}

function put(rows: Map<string, Map<Lang, Row>>, key: string, lang: Lang, row: Row): void {
    let langs = rows.get(key);
    if (langs === undefined) {
        langs = new Map();
        rows.set(key, langs);
    }
    langs.set(lang, row);
}

function currentTexts(db: Db, lang: Lang): Map<string, string> {
    const rows = db
        .select({ key: localizations.key, text: localizations.text })
        .from(localizations)
        .where(eq(localizations.lang, lang))
        .all();
    return new Map(rows.map((r) => [r.key, r.text]));
}

function flatten(
    node: Record<string, unknown>,
    path: string[],
    out: Map<string, string>,
    errors: ImportError[],
): void {
    for (const [name, value] of Object.entries(node)) {
        const here = [...path, name];
        const pointer = `/${here.join("/")}`;
        if (isObject(value)) flatten(value, here, out, errors);
        else if (typeof value !== "string") errors.push({ path: pointer, problem: "not-text" });
        else if (value.trim() === "") errors.push({ path: pointer, problem: "blank" });
        else out.set(here.join("."), value.normalize("NFC"));
    }
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function byKey(a: [string, string], b: [string, string]): number {
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
}
