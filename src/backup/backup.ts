import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
    copyFileSync,
    createReadStream,
    createWriteStream,
    existsSync,
    mkdirSync,
    readdirSync,
    renameSync,
    rmSync,
    statSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";

/** What one run did: the new file, uploads copied for the first time, old backups deleted. */
export type BackupResult = { file: string; bytes: number; uploads: number; removed: string[] };

const DAY = 24 * 60 * 60 * 1000;
const KEEP_DAYS = 7;
const KEEP_WEEKS = 4;
const NAME = /^shobdayon-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z\.db\.gz$/;
const WORK_FILE = ".partial";
const UPLOADS = ["images", "audio"];

/**
 * Saves a checked, compressed copy of the database in `out`, copies uploads that are not there
 * yet, then deletes outdated backups. The database is opened read-only and the site can keep
 * running. When anything fails it throws, and the older backups stay.
 */
export async function createBackup(opts: {
    db: string;
    data: string;
    out: string;
    now: Date;
}): Promise<BackupResult> {
    const { out, now } = opts;
    mkdirSync(out, { recursive: true, mode: 0o700 });
    const file = join(out, fileName(now));
    // Only the final filename counts for health checks and retention.
    const packed = workFile(file);
    let uploads = 0;
    try {
        await copyDatabase(opts.db, file, packed);
        for (const d of UPLOADS) uploads += copyNew(join(opts.data, d), join(out, d));
        renameSync(packed, file);
    } finally {
        rmSync(packed, { force: true });
    }

    const names = readdirSync(out);
    const removed = outdatedBackups(names, now);
    for (const n of removed) rmSync(join(out, n));
    removeAbandoned(out, names, now);
    return { file, bytes: statSync(file).size, uploads, removed };
}

/**
 * The backups in `names` to delete. Kept are all from the last 24 hours, the newest of each of
 * the last 7 days that have one, and the newest of each of the last 4 weeks that have one (UTC,
 * weeks from Monday). Other files are never named.
 */
export function outdatedBackups(names: readonly string[], now: Date): string[] {
    const backups = names
        .flatMap((name) => {
            const at = timeOf(name);
            return at === null ? [] : [{ name, at }];
        })
        .sort((a, b) => b.at - a.at);
    const keep = new Set(backups.filter((b) => b.at > now.getTime() - DAY).map((b) => b.name));
    const keepNewest = (period: (at: number) => number, count: number) => {
        const newest = new Map<number, string>();
        for (const b of backups) {
            const p = period(b.at);
            if (!newest.has(p)) newest.set(p, b.name);
        }
        for (const name of [...newest.values()].slice(0, count)) keep.add(name);
    };
    keepNewest(dayOf, KEEP_DAYS);
    // Day 0 (1 January 1970) was a Thursday, three days after a Monday.
    keepNewest((at) => Math.floor((dayOf(at) + 3) / 7), KEEP_WEEKS);
    return backups.filter((b) => !keep.has(b.name)).map((b) => b.name);
}

// #region Files

/** Compress the checked snapshot under a temporary name while uploads are copied. */
async function copyDatabase(source: string, target: string, packed: string): Promise<void> {
    const copy = workFile(target);
    try {
        const db = new Database(source, { readonly: true });
        try {
            // The site may be writing; wait for it instead of failing.
            db.run("PRAGMA busy_timeout = 10000");
            db.run("VACUUM INTO ?", [copy]);
        } finally {
            db.close();
        }
        checkDatabase(copy);
        await pipeline(
            createReadStream(copy),
            createGzip(),
            createWriteStream(packed, { mode: 0o600, flush: true }),
        );
    } finally {
        rmSync(copy, { force: true });
    }
}

function checkDatabase(path: string): void {
    const db = new Database(path, { readonly: true });
    try {
        const problem = db
            .query<{ integrity_check: string }, []>("PRAGMA integrity_check(1)")
            .get()?.integrity_check;
        if (problem !== "ok") throw new Error(`The database is damaged: ${problem}`);
    } finally {
        db.close();
    }
}

/** Uploads never change once written, so only missing (or half-copied) ones are copied. */
function copyNew(from: string, to: string): number {
    if (!existsSync(from)) return 0;
    let copied = 0;
    for (const entry of readdirSync(from, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith(".")) continue;
        const source = join(entry.parentPath, entry.name);
        const target = join(to, source.slice(from.length));
        const size = statSync(source).size;
        if (statSync(target, { throwIfNoEntry: false })?.size === size) continue;
        mkdirSync(dirname(target), { recursive: true });
        const work = workFile(target);
        try {
            copyFileSync(source, work);
            renameSync(work, target);
        } finally {
            rmSync(work, { force: true });
        }
        copied++;
    }
    return copied;
}

/** Work files left by a run that was killed; a day old, so never those of a run in progress. */
function removeAbandoned(out: string, names: readonly string[], now: Date): void {
    for (const name of names) {
        const base = /^(.*)\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.partial$/u.exec(
            name,
        )?.[1];
        if (!base || !NAME.test(base)) continue;
        const path = join(out, name);
        const made = statSync(path, { throwIfNoEntry: false })?.mtimeMs;
        if (made !== undefined && made < now.getTime() - DAY) rmSync(path, { force: true });
    }
}

function workFile(target: string): string {
    return `${target}.${randomUUID()}${WORK_FILE}`;
}

// #endregion

// #region Names and times

function fileName(now: Date): string {
    return `shobdayon-${now.toISOString().slice(0, 19).replaceAll(":", "-")}Z.db.gz`;
}

function timeOf(name: string): number | null {
    const [, date, h, m, s] = NAME.exec(name) ?? [];
    const at = Date.parse(`${date}T${h}:${m}:${s}Z`);
    return Number.isNaN(at) ? null : at;
}

function dayOf(at: number): number {
    return Math.floor(at / DAY);
}

// #endregion
