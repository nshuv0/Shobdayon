import type { ImportResult } from "./apply";
import type { Skipped, SourceId } from "./types";

export type ImportReport = {
    source: SourceId;
    dryRun: boolean;
    counts: ImportResult["counts"] & { changedEntries: number; skipped: number };
    skippedByReason: Record<string, number>;
    skipped: Skipped[];
    notes: ImportResult["notes"];
};

export function buildImportReport(
    source: SourceId,
    result: ImportResult,
    skipped: Skipped[],
    dryRun: boolean,
): ImportReport {
    const skippedByReason: Record<string, number> = {};
    for (const s of skipped) skippedByReason[s.reason] = (skippedByReason[s.reason] ?? 0) + 1;
    return {
        source,
        dryRun,
        counts: { ...result.counts, changedEntries: result.changed.size, skipped: skipped.length },
        skippedByReason,
        skipped,
        notes: result.notes,
    };
}

/** Short human summary; the JSON report has every skipped record and note. */
export function renderImportReport(report: ImportReport): string {
    const c = report.counts;
    const lines = [
        `Import ${report.source}${report.dryRun ? " (dry run: nothing written)" : ""}`,
        `  entries: ${c.newEntries} new, ${c.changedEntries} changed`,
        `  items:   ${c.created} created, ${c.updated} updated, ${c.unchanged} unchanged`,
        `  kept as edited by a human: ${c.editedByHuman}; blocked by review status: ${c.blockedByReview}`,
        `  records skipped: ${c.skipped}`,
    ];
    for (const [reason, n] of Object.entries(report.skippedByReason).sort((a, b) => b[1] - a[1])) {
        lines.push(`    ${reason}: ${n}`);
    }
    lines.push(`  notes for reviewers: ${report.notes.length}`);
    return `${lines.join("\n")}\n`;
}
