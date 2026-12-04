import { parseArgs } from "node:util";
import { runFormat } from "./commands/format";
import { runSchema } from "./commands/schema";
import { runValidate } from "./commands/validate";

const USAGE = `Usage: shobdayon <command> [options]

Commands:
  validate [--strict] [--format text|json] [--data <dir>]
  schema build
  schema check
  format [--check] [--data <dir>]

Options:
  -h, --help  Show this help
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
            case "format":
                return await formatCommand(rest);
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
            data: { type: "string" },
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
    return runValidate({ strict: values.strict ?? false, format, data: values.data ?? "data" });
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

async function formatCommand(args: string[]): Promise<number> {
    const { values } = parseArgs({
        args,
        strict: true,
        allowPositionals: false,
        options: {
            check: { type: "boolean" },
            data: { type: "string" },
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        out(USAGE);
        return 0;
    }
    return runFormat({ check: values.check ?? false, data: values.data ?? "data" });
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

if (import.meta.main) process.exit(await main(Bun.argv.slice(2)));
