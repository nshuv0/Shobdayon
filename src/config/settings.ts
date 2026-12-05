import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Ajv2020 } from "ajv/dist/2020";
import { type Static, Type } from "typebox";

/** Settings from `config/settings.json` and `config/settings.<Env>.json`, like .NET appsettings. */
export type Settings = Static<typeof SettingsSchema>;

/** A settings file is unreadable, not JSON, or has an unknown key or a wrong type. */
export class SettingsError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SettingsError";
    }
}

const NullableString = Type.Union([Type.String({ minLength: 1 }), Type.Null()]);
const strict = { additionalProperties: false } as const;

const SettingsSchema = Type.Object(
    {
        data: Type.Object({ dir: Type.String({ minLength: 1 }), db: NullableString }, strict),
        site: Type.Object({ domain: NullableString }, strict),
        mail: Type.Object({ smtpUrl: NullableString, from: Type.String({ minLength: 1 }) }, strict),
    },
    strict,
);

/** One file may set any subset of the keys. */
const FileSchema = Type.Partial(
    Type.Object(
        {
            data: Type.Partial(SettingsSchema.properties.data, strict),
            site: Type.Partial(SettingsSchema.properties.site, strict),
            mail: Type.Partial(SettingsSchema.properties.mail, strict),
        },
        strict,
    ),
    strict,
);

const DEFAULTS: Settings = {
    data: { dir: "data", db: null },
    site: { domain: null },
    mail: { smtpUrl: null, from: "Shobdayon <no-reply@localhost>" },
};
const PACKAGE_NAME = "shobdayon";

const checkFile = new Ajv2020({ allErrors: true, strict: true }).compile(FileSchema);
let cached: Settings | undefined;

/**
 * Defaults, then `config/settings.json`, then `config/settings.<env>.json` (env from
 * `SHOBDAYON_ENV`, default `Development`). Relative data paths are resolved against `root`.
 */
export function loadSettings(opts: { root?: string; env?: string } = {}): Settings {
    const root = opts.root ?? findRoot();
    const env = opts.env ?? process.env["SHOBDAYON_ENV"] ?? "Development";
    let merged: Record<string, unknown> = structuredClone(DEFAULTS);
    for (const name of ["settings.json", `settings.${env}.json`]) {
        const path = join(root, "config", name);
        if (existsSync(path)) merged = mergeDeep(merged, readFile(path, name));
    }
    const s = merged as Settings;
    return {
        ...s,
        data: {
            dir: resolve(root, s.data.dir),
            db: s.data.db === null ? null : resolve(root, s.data.db),
        },
    };
}

/** The settings of this process, read once. */
export function settings(): Settings {
    cached ??= loadSettings();
    return cached;
}

export function dbPathOf(s: Settings): string {
    return s.data.db ?? join(s.data.dir, "shobdayon.db");
}

/**
 * The repository root: the nearest folder at or above `start` whose package.json is named
 * `shobdayon`. Found by walking up because the website runs from `web/` and from a build folder.
 */
export function findRoot(start = process.cwd()): string {
    let dir = resolve(start);
    for (;;) {
        const pkg = join(dir, "package.json");
        if (existsSync(pkg) && packageName(pkg) === PACKAGE_NAME) return dir;
        const parent = dirname(dir);
        if (parent === dir)
            throw new SettingsError(`No ${PACKAGE_NAME} package.json above ${start}.`);
        dir = parent;
    }
}

function readFile(path: string, name: string): Record<string, unknown> {
    let value: unknown;
    try {
        value = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
        throw new SettingsError(`config/${name}: ${(error as Error).message}`);
    }
    if (!checkFile(value)) {
        const problems = (checkFile.errors ?? []).map((e) => {
            const extra =
                e.keyword === "additionalProperties"
                    ? `/${String(e.params["additionalProperty"])}`
                    : "";
            return `${e.instancePath}${extra} ${e.keyword === "additionalProperties" ? "is not a setting" : (e.message ?? "is invalid")}`;
        });
        throw new SettingsError(`config/${name}: ${problems.join("; ")}`);
    }
    return value as Record<string, unknown>;
}

function mergeDeep(
    base: Record<string, unknown>,
    over: Record<string, unknown>,
): Record<string, unknown> {
    const out: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(over)) {
        const current = out[key];
        out[key] = isObject(current) && isObject(value) ? mergeDeep(current, value) : value;
    }
    return out;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageName(path: string): unknown {
    try {
        const pkg: unknown = JSON.parse(readFileSync(path, "utf8"));
        return isObject(pkg) ? pkg["name"] : undefined;
    } catch {
        return undefined;
    }
}
