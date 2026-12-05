import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SourceId } from "./types";

export type FetchPlan = {
    url: string;
    decompress: "gzip" | "bzip2";
    /** Output path relative to the repo root. */
    output: string;
    /** Turns one decompressed line into an output line, or null to drop it. Absent: keep all. */
    keep?: (line: string) => string | null;
};

/** The only network downloads the project makes (approved by the owner, 2026-12-05). */
export const FETCH_PLANS: Record<SourceId, FetchPlan> = {
    "wiktionary-en": {
        url: "https://kaikki.org/dictionary/raw-wiktextract-data.jsonl.gz",
        decompress: "gzip",
        output: "sources/wiktionary-en/bn.jsonl",
        keep: keepWiktextractBengali,
    },
    "wikidata-lexemes": {
        url: "https://dumps.wikimedia.org/wikidatawiki/entities/latest-lexemes.json.bz2",
        decompress: "bzip2",
        output: "sources/wikidata-lexemes/bn.jsonl",
        keep: keepWikidataBengali,
    },
    "wiktionary-bn": {
        url: "https://dumps.wikimedia.org/bnwiktionary/latest/bnwiktionary-latest-pages-articles.xml.bz2",
        decompress: "bzip2",
        output: "sources/wiktionary-bn/pages.xml",
    },
};

/** Downloads, decompresses and filters one source. Returns an exit code (0 ok, 2 failure). */
export async function runFetch(source: SourceId, opts: { root: string }): Promise<number> {
    const plan = FETCH_PLANS[source];
    const output = join(opts.root, plan.output);
    const archive = `${output}.download`;
    mkdirSync(dirname(output), { recursive: true });

    // Download to a temporary archive so a dropped connection can resume (-C -) and retry.
    process.stderr.write(`Downloading ${plan.url}\n`);
    const download = Bun.spawn(
        [
            "curl",
            "-sSfL",
            "--retry",
            "20",
            "--retry-all-errors",
            "-C",
            "-",
            "-o",
            archive,
            plan.url,
        ],
        { stdout: "inherit", stderr: "inherit" },
    );
    if ((await download.exited) !== 0) {
        process.stderr.write(`Download failed; run fetch again to resume.\n`);
        return 2;
    }

    const proc = Bun.spawn([plan.decompress, "-dc", archive], {
        stdout: "pipe",
        stderr: "inherit",
    });
    const writer = Bun.file(output).writer();
    let total = 0;
    let kept = 0;
    for await (const line of readLines(proc.stdout)) {
        total++;
        const out = plan.keep === undefined ? line : plan.keep(line);
        if (out !== null) {
            kept++;
            writer.write(`${out}\n`);
        }
    }
    await writer.end();
    if ((await proc.exited) !== 0) {
        process.stderr.write(`Decompression failed; delete ${archive} and fetch again.\n`);
        return 2;
    }
    rmSync(archive);
    process.stderr.write(`Kept ${kept} of ${total} lines in ${plan.output}\n`);
    return 0;
}

/** Keeps wiktextract records for Bengali (`lang_code` "bn"). */
export function keepWiktextractBengali(line: string): string | null {
    if (!line.includes('"lang_code": "bn"') && !line.includes('"lang_code":"bn"')) return null;
    try {
        const record: unknown = JSON.parse(line);
        return isRecord(record) && record["lang_code"] === "bn" ? line : null;
    } catch {
        return null;
    }
}

/** Keeps Bengali lexemes from the Wikidata array dump (one lexeme per line, trailing comma). */
export function keepWikidataBengali(line: string): string | null {
    if (!line.includes('"Q9610"')) return null;
    const trimmed = line.trim().replace(/,$/, "");
    try {
        const lexeme: unknown = JSON.parse(trimmed);
        return isRecord(lexeme) && lexeme["language"] === "Q9610" ? trimmed : null;
    } catch {
        return null;
    }
}

/** Splits a byte stream into lines without holding the whole stream. */
export async function* readLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of stream) {
        buffer += decoder.decode(chunk, { stream: true });
        let nl = buffer.indexOf("\n");
        while (nl !== -1) {
            yield buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            nl = buffer.indexOf("\n");
        }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) yield buffer;
}

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
