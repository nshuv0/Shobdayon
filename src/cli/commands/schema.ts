import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSchemaFiles, SCHEMA_DIR_PATH } from "../../schema/generate";

/** `build` writes the generated schema files; `check` exits 1 if they are out of date. */
export function runSchema(sub: "build" | "check", schemaDir: string = SCHEMA_DIR_PATH): number {
    if (!existsSync(schemaDir)) {
        process.stderr.write(
            `Schema directory not found: ${schemaDir} (schema build/check need the source checkout)\n`,
        );
        return 2;
    }
    const files = buildSchemaFiles();
    const differing: string[] = [];
    for (const [name, content] of Object.entries(files)) {
        const path = join(schemaDir, name);
        try {
            if (sub === "build") {
                writeFileSync(path, content);
                process.stdout.write(`wrote ${name}\n`);
            } else if (readFileSync(path, "utf8") !== content) {
                differing.push(name);
            }
        } catch (e) {
            if (sub === "check" && isMissing(e)) {
                differing.push(name);
                continue;
            }
            process.stderr.write(`${e instanceof Error ? e.message : `Cannot access ${path}`}\n`);
            return 2;
        }
    }
    if (differing.length === 0) return 0;
    process.stdout.write(
        `Schema files out of date (run \`shobdayon schema build\`):\n${differing.map((n) => `  ${n}`).join("\n")}\n`,
    );
    return 1;
}

function isMissing(e: unknown): boolean {
    return e instanceof Error && "code" in e && e.code === "ENOENT";
}
