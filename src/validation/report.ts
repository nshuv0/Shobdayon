import type { Finding, ValidationReport } from "./types";

/** Warnings become errors (`--strict`). */
export function applyStrict(findings: Finding[]): Finding[] {
    return findings.map((f) => (f.severity === "warning" ? { ...f, severity: "error" } : f));
}

export function hasErrors(report: ValidationReport): boolean {
    return report.findings.some(
        (f) => f.severity === "error" || (report.strict && f.severity === "warning"),
    );
}

/** Findings grouped by file and sorted by path, then a summary with counts per code. */
export function renderText(report: ValidationReport): string {
    const lines: string[] = [];
    const byFile = new Map<string, Finding[]>();
    for (const f of report.findings) {
        const group = byFile.get(f.file);
        if (group === undefined) byFile.set(f.file, [f]);
        else group.push(f);
    }
    for (const file of [...byFile.keys()].sort(byString)) {
        lines.push(file);
        const group = [...(byFile.get(file) ?? [])].sort((a, b) => byString(a.path, b.path));
        for (const f of group) {
            lines.push(
                `  ${f.severity} ${f.code} ${f.path === "" ? "(file)" : f.path}: ${f.message}`,
            );
        }
        lines.push("");
    }

    const errors = report.findings.filter((f) => f.severity === "error").length;
    const warnings = report.findings.length - errors;
    const codes = new Map<string, { count: number; severity: string }>();
    for (const f of report.findings) {
        codes.set(f.code, { count: (codes.get(f.code)?.count ?? 0) + 1, severity: f.severity });
    }

    lines.push(
        `${report.entryCount} ${report.entryCount === 1 ? "entry" : "entries"} checked: ${plural(errors, "error")}, ${plural(warnings, "warning")}${report.strict ? " (strict)" : ""}`,
    );
    for (const code of [...codes.keys()].sort(byString)) {
        const info = codes.get(code);
        lines.push(`  ${code} (${info?.severity}): ${info?.count}`);
    }
    return `${lines.join("\n")}\n`;
}

export function renderJson(report: ValidationReport): string {
    const errors = report.findings.filter((f) => f.severity === "error").length;
    const byCode: Record<string, number> = {};
    for (const f of report.findings) byCode[f.code] = (byCode[f.code] ?? 0) + 1;
    return `${JSON.stringify(
        {
            entryCount: report.entryCount,
            strict: report.strict,
            summary: { errors, warnings: report.findings.length - errors, byCode },
            findings: report.findings,
        },
        null,
        2,
    )}\n`;
}

function byString(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function plural(n: number, word: string): string {
    return `${n} ${word}${n === 1 ? "" : "s"}`;
}
