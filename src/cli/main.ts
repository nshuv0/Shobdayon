import { join } from "node:path";
import { parseArgs } from "node:util";
import { dbPathOf, settings } from "../config/settings";
import { defaultDbPath } from "../db/open";
import { runFetch } from "../import/fetch";
import { SOURCE_IDS, type SourceId } from "../import/types";
import { runBackup } from "./commands/backup";
import { runExport } from "./commands/export";
import { type ImportOptions, runImport } from "./commands/import";
import { runLoad } from "./commands/load";
import { runLogs } from "./commands/logs";
import { runMediaPrune } from "./commands/media";
import { runSchema } from "./commands/schema";
import { runTextExport, runTextImport } from "./commands/text";
import { runUserCreate, runUserRekey, runUserRole } from "./commands/user";
import { runValidate } from "./commands/validate";

const DATA_OPTIONS = {
    data: { type: "string" },
    db: { type: "string" },
} as const;

const USAGE = `Usage: shobdayon <command> [options]

Commands:
  validate [--strict] [--format text|json]
  schema build
  schema check
  fetch <source>        Download and filter one source into sources/ (network)
  import <source> [--input <file>] [--dry-run]
  export [--output <dir>]   Write the public download (default data/exports/)
  load <file.jsonl>         Fill an empty database from a download
  backup [--output <dir>]   Save a compressed copy of the database, and new uploads (default
                            <data>/backups/); keeps 7 daily and 4 weekly copies
  logs [--days <n>]         What happened on the site (default 1 day): failed requests, slowest pages,
                            emails
  media prune [--days <n>] [--dry-run]   Delete uploads (older than n days, default 7) that no
                            word, version or proposal uses
  text import <dir>         Make interface text match <dir>/bn.json and en.json
  text export <dir>         Write interface text to <dir>/bn.json and en.json
  user create <username> <email> [--role <role>]   Password from $SHOBDAYON_PASSWORD or a prompt
  user role <username> <role>                      Emergency role change
  user rekey                Encrypt account data with the first key in $SHOBDAYON_DATA_KEYS

Sources: wiktionary-en, wikidata-lexemes, wiktionary-bn
Roles: contributor, trusted, maintainer, admin, superadmin

Options:
  --data <dir>  Data directory: source registry and media (default: data.dir in config/)
  --db <file>   Database (default: data.db in config/, else <data>/shobdayon.db)
  -h, --help    Show this help
`;

/** Runs one CLI command and returns its exit code: 0 ok, 1 findings, 2 usage or IO failure. */
export async function main(argv: string[]): Promise<number> {
    const command = argv[0];
    if (command === undefined) return usageError("Missing command.");
    if (command === "--help" || command === "-h") {
        out(USAGE);
        return 0;
    }
    const rest = argv.slice(1);
    try {
        switch (command) {
            case "validate":
                return await validateCommand(rest);
            case "schema":
                return schemaCommand(rest);
            case "fetch":
                return await fetchCommand(rest);
            case "import":
                return await importCommand(rest);
            case "export":
                return await exportCommand(rest);
            case "load":
                return await loadCommand(rest);
            case "backup":
                return await backupCommand(rest);
            case "logs":
                return await logsCommand(rest);
            case "media":
                return mediaCommand(rest);
            case "text":
                return textCommand(rest);
            case "user":
                return await userCommand(rest);
            default:
                return usageError(`Unknown command: ${command}`);
        }
    } catch (e) {
        if (e instanceof TypeError && "code" in e && String(e.code).startsWith("ERR_PARSE_ARGS")) {
            return usageError(e.message);
        }
        // A bug or unexpected environment failure, not a validation result: exit 2, never 1.
        err(`Internal error: ${e instanceof Error ? e.message : String(e)}\n`);
        return 2;
    }
}

// #region Commands

async function validateCommand(args: string[]): Promise<number> {
    const { values } = parseArgs({
        args,
        strict: true,
        allowPositionals: false,
        options: {
            strict: { type: "boolean" },
            format: { type: "string" },
            ...DATA_OPTIONS,
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    const format = values.format ?? "text";
    if (format !== "text" && format !== "json") {
        return usageError(`Invalid --format: ${format} (expected text or json).`);
    }
    return runValidate({ strict: values.strict ?? false, format, ...dataPaths(values) });
}

function schemaCommand(args: string[]): number {
    const { values, positionals } = parseArgs({
        args,
        strict: true,
        allowPositionals: true,
        options: { help: { type: "boolean", short: "h" } },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    const [sub, ...extra] = positionals;
    if ((sub !== "build" && sub !== "check") || extra.length > 0) {
        return usageError("Expected: schema build | schema check.");
    }
    return runSchema(sub);
}

async function fetchCommand(args: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args,
        strict: true,
        allowPositionals: true,
        options: { help: { type: "boolean", short: "h" } },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    const source = parseSource(positionals);
    if (source === null) return usageError(`Expected: fetch <${SOURCE_IDS.join(" | ")}>.`);
    return runFetch(source, { root: process.cwd() });
}

async function importCommand(args: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args,
        strict: true,
        allowPositionals: true,
        options: {
            input: { type: "string" },
            ...DATA_OPTIONS,
            "dry-run": { type: "boolean" },
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    const source = parseSource(positionals);
    if (source === null) return usageError(`Expected: import <${SOURCE_IDS.join(" | ")}>.`);
    const opts: ImportOptions = {
        ...dataPaths(values),
        dryRun: values["dry-run"] ?? false,
        root: process.cwd(),
    };
    if (values.input !== undefined) opts.input = values.input;
    return runImport(source, opts);
}

async function exportCommand(args: string[]): Promise<number> {
    const { values } = parseArgs({
        args,
        strict: true,
        allowPositionals: false,
        options: {
            output: { type: "string" },
            ...DATA_OPTIONS,
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    const paths = dataPaths(values);
    return runExport({ db: paths.db, out: values.output ?? join(paths.data, "exports") });
}

async function loadCommand(args: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args,
        strict: true,
        allowPositionals: true,
        options: { ...DATA_OPTIONS, help: { type: "boolean", short: "h" } },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    const [file, ...extra] = positionals;
    if (file === undefined || extra.length > 0) return usageError("Expected: load <file.jsonl>.");
    return runLoad(file, dataPaths(values));
}

async function backupCommand(args: string[]): Promise<number> {
    const { values } = parseArgs({
        args,
        strict: true,
        allowPositionals: false,
        options: {
            output: { type: "string" },
            ...DATA_OPTIONS,
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    const paths = dataPaths(values);
    return runBackup({ ...paths, out: values.output ?? join(paths.data, "backups") });
}

async function logsCommand(args: string[]): Promise<number> {
    const { values } = parseArgs({
        args,
        strict: true,
        allowPositionals: false,
        options: {
            days: { type: "string" },
            data: DATA_OPTIONS.data,
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    const days = wholeDays(values.days, 1);
    if (days === null) return invalidDays(values.days);
    return runLogs({ data: dataPaths(values).data, days });
}

function mediaCommand(args: string[]): number {
    const { values, positionals } = parseArgs({
        args,
        strict: true,
        allowPositionals: true,
        options: {
            days: { type: "string" },
            "dry-run": { type: "boolean" },
            ...DATA_OPTIONS,
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    if (positionals.length !== 1 || positionals[0] !== "prune") {
        return usageError("Expected: media prune [--days <n>] [--dry-run].");
    }
    const days = wholeDays(values.days, 7);
    if (days === null) return invalidDays(values.days);
    return runMediaPrune({ ...dataPaths(values), days, dryRun: values["dry-run"] ?? false });
}

function textCommand(args: string[]): number {
    const { values, positionals } = parseArgs({
        args,
        strict: true,
        allowPositionals: true,
        options: { ...DATA_OPTIONS, help: { type: "boolean", short: "h" } },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    const [sub, dir, ...extra] = positionals;
    if (dir === undefined || extra.length > 0 || (sub !== "import" && sub !== "export")) {
        return usageError("Expected: text import <dir> | text export <dir>.");
    }
    const { db } = dataPaths(values);
    return sub === "import" ? runTextImport({ db, dir }) : runTextExport({ db, dir });
}

async function userCommand(args: string[]): Promise<number> {
    const { values, positionals } = parseArgs({
        args,
        strict: true,
        allowPositionals: true,
        options: {
            role: { type: "string" },
            ...DATA_OPTIONS,
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    const { db } = dataPaths(values);
    const [sub, ...rest] = positionals;
    if (sub === "create" && rest.length === 2) {
        const [username = "", email = ""] = rest;
        return runUserCreate({ username, email, role: values.role ?? "contributor", db });
    }
    if (sub === "role" && rest.length === 2 && values.role === undefined) {
        const [username = "", role = ""] = rest;
        return runUserRole({ username, role, db });
    }
    if (sub === "rekey" && rest.length === 0 && values.role === undefined) {
        return runUserRekey({ db });
    }
    return usageError(
        "Expected: user create <username> <email> [--role <role>] | user role <username> <role> | user rekey.",
    );
}

/** `--data` and `--db`, shared by every command that touches the data; defaults from settings. */
function dataPaths(values: { data?: string | undefined; db?: string | undefined }): {
    data: string;
    db: string;
} {
    if (values.data !== undefined) {
        return { data: values.data, db: values.db ?? defaultDbPath(values.data) };
    }
    const s = settings();
    return { data: s.data.dir, db: values.db ?? dbPathOf(s) };
}

/** The number in `--days`, or null if it is not a whole number of at least 1. */
function wholeDays(value: string | undefined, fallback: number): number | null {
    const days = value === undefined ? fallback : Number(value);
    return Number.isInteger(days) && days >= 1 ? days : null;
}

function invalidDays(value: string | undefined): number {
    return usageError(`Invalid --days: ${value} (expected a whole number, at least 1).`);
}

function parseSource(positionals: string[]): SourceId | null {
    const [name, ...extra] = positionals;
    if (extra.length > 0) return null;
    return SOURCE_IDS.find((s) => s === name) ?? null;
}

// #endregion

// #region Output

function out(text: string): void {
    process.stdout.write(text);
}

function err(text: string): void {
    process.stderr.write(text);
}

function usageError(message: string): number {
    err(`${message}\n\n${USAGE}`);
    return 2;
}

// #endregion

// exitCode (not exit()) so large piped output is flushed before the process ends.
if (import.meta.main) process.exitCode = await main(Bun.argv.slice(2));
