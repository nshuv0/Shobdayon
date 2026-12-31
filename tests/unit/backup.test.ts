import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createBackup, outdatedBackups } from "../../src/backup/backup";
import { entryCount, readEntry } from "../../src/db/entries";
import { openDatabase } from "../../src/db/open";
import { entries } from "../../src/db/schema";
import { cleanupDatasets, dbPath, makeDataset } from "../helpers/dataset";
import { loadFixture } from "../helpers/factory";

afterEach(cleanupDatasets);

const NOW = new Date("2026-12-29T09:31:31.093Z");
const NAME = "shobdayon-2026-12-29T09-31-31Z.db.gz";
const PICTURE = "images/ab/abcd.webp";
const RECORDING = "audio/cd/cdef.opus";

function nameAt(iso: string): string {
    return `shobdayon-${iso.replaceAll(":", "-")}.db.gz`;
}

async function dataset(files: Record<string, string | Uint8Array> = {}) {
    const data = await makeDataset(files, [loadFixture("matha.json"), loadFixture("bhalo.json")]);
    return { data, db: dbPath(data), out: join(data, "backups") };
}

describe("createBackup", () => {
    test("a backup unpacks to a database with everything in it", async () => {
        const d = await dataset();
        const made = await createBackup({ ...d, now: NOW });
        expect(made.file).toBe(join(d.out, NAME));
        expect(made.bytes).toBe((await stat(made.file)).size);

        const restored = join(d.data, "restored.db");
        await writeFile(restored, gunzipSync(await readFile(made.file)));
        const db = openDatabase(restored);
        const live = openDatabase(d.db);
        const id = loadFixture("matha.json").id;
        expect(entryCount(db)).toBe(2);
        expect(readEntry(db, id)).toEqual(readEntry(live, id));
        db.$client.close();
        live.$client.close();
    });

    test("restored image and audio references resolve inside the backup", async () => {
        const entry = loadFixture("with-media.json");
        const image = entry.senses[0]?.images[0]?.file;
        const audio = entry.pronunciations[0]?.audio?.file;
        if (!image || !audio) throw new Error("fixture");
        const data = await makeDataset(
            { [`images/${image}`]: "picture", [`audio/${audio}`]: "recording" },
            [entry],
        );
        const out = join(data, "backups");
        const made = await createBackup({ db: dbPath(data), data, out, now: NOW });
        const copy = join(out, "restored.db");
        await writeFile(copy, gunzipSync(await readFile(made.file)));
        const db = openDatabase(copy);
        const restored = readEntry(db, entry.id);
        db.$client.close();
        expect(
            await readFile(join(out, "images", restored?.senses[0]?.images[0]?.file ?? ""), "utf8"),
        ).toBe("picture");
        expect(
            await readFile(
                join(out, "audio", restored?.pronunciations[0]?.audio?.file ?? ""),
                "utf8",
            ),
        ).toBe("recording");
    });

    test("includes what a running site saved but has not moved into the main file", async () => {
        const d = await dataset();
        const live = openDatabase(d.db);
        live.update(entries).set({ review_note: "just saved" }).run();
        expect((await stat(`${d.db}-wal`)).size).toBeGreaterThan(0);
        const made = await createBackup({ ...d, now: NOW });
        live.$client.close();
        expect(gunzipSync(await readFile(made.file)).includes("just saved")).toBe(true);
    });

    test("copies uploads once and keeps them after they are deleted from the site", async () => {
        const d = await dataset({
            [PICTURE]: "picture",
            [RECORDING]: "sound",
            "images/.gitkeep": "",
        });
        expect((await createBackup({ ...d, now: NOW })).uploads).toBe(2);
        expect(await readFile(join(d.out, PICTURE), "utf8")).toBe("picture");
        expect(await readFile(join(d.out, RECORDING), "utf8")).toBe("sound");
        expect(existsSync(join(d.out, "images/.gitkeep"))).toBe(false);

        await rm(join(d.data, PICTURE));
        expect((await createBackup({ ...d, now: NOW })).uploads).toBe(0);
        expect(existsSync(join(d.out, PICTURE))).toBe(true);
    });

    test("copies an upload again when the saved copy is incomplete", async () => {
        const d = await dataset({ [PICTURE]: "picture" });
        await mkdir(join(d.out, "images/ab"), { recursive: true });
        await writeFile(join(d.out, PICTURE), "pic");
        expect((await createBackup({ ...d, now: NOW })).uploads).toBe(1);
        expect(await readFile(join(d.out, PICTURE), "utf8")).toBe("picture");
    });

    test("removes outdated backups and abandoned work files, and nothing else", async () => {
        const d = await dataset();
        await mkdir(d.out);
        const old = Array.from({ length: 12 }, (_, i) => nameAt(`2026-12-${10 + i}T03:00:00Z`));
        const work = `${NAME}.00000000-1111-4222-8333-444444444444.partial`;
        for (const n of [...old, work, "notes.txt", "crashed.partial", "running.partial"]) {
            await writeFile(join(d.out, n), "x");
        }
        const longAgo = new Date(NOW.getTime() - 25 * 60 * 60 * 1000);
        await utimes(join(d.out, work), longAgo, longAgo);
        await utimes(join(d.out, "crashed.partial"), longAgo, longAgo);
        await utimes(join(d.out, "running.partial"), NOW, NOW);

        const made = await createBackup({ ...d, now: NOW });
        const left = await readdir(d.out);
        expect(made.removed.length).toBeGreaterThan(0);
        expect(left).not.toContain(work);
        expect(left).toContain("crashed.partial");
        expect(left).toEqual(expect.arrayContaining([NAME, "notes.txt", "running.partial"]));
        for (const n of made.removed) expect(left).not.toContain(n);
    });

    test("failed media copies never publish a fresh backup or prune the previous one", async () => {
        const d = await dataset();
        const before = await createBackup({ ...d, now: NOW });
        await mkdir(join(d.data, "images/ab"), { recursive: true });
        await writeFile(join(d.data, PICTURE), "picture");
        await writeFile(join(d.out, "images"), "cannot create directory");
        await expect(
            createBackup({ ...d, now: new Date(NOW.getTime() + 86400000) }),
        ).rejects.toThrow();
        expect((await readdir(d.out)).sort()).toEqual(["images", NAME]);
        expect((await stat(before.file)).size).toBe(before.bytes);
    });

    test("a damaged database is refused, and the older backups stay", async () => {
        const d = await dataset();
        await mkdir(d.out);
        const old = Array.from({ length: 12 }, (_, i) => nameAt(`2026-11-${10 + i}T03:00:00Z`));
        for (const n of old) await writeFile(join(d.out, n), "x");
        const live = openDatabase(d.db);
        live.$client.run("PRAGMA wal_checkpoint(TRUNCATE)");
        live.$client.close();
        const size = (await stat(d.db)).size;
        const file = await open(d.db, "r+");
        await file.write(Buffer.alloc(size - 8192, 0x5a), 0, size - 8192, 8192);
        await file.close();

        await expect(createBackup({ ...d, now: NOW })).rejects.toThrow();
        expect((await readdir(d.out)).sort()).toEqual(old);
    });

    test("a table whose rows are out of order copies without an error, and is refused", async () => {
        const d = await dataset();
        const live = openDatabase(d.db);
        live.$client.run("PRAGMA wal_checkpoint(TRUNCATE)");
        const page = live.$client
            .query<{ rootpage: number }, []>(
                "SELECT rootpage FROM sqlite_master WHERE name = 'entries'",
            )
            .get()?.rootpage;
        live.$client.close();

        // The page lists where its rows start, two bytes each, after an 8-byte header.
        const bytes = await readFile(d.db);
        const at = ((page ?? 0) - 1) * 4096 + 8;
        const [first, second] = [bytes.readUInt16BE(at), bytes.readUInt16BE(at + 2)];
        bytes.writeUInt16BE(second, at);
        bytes.writeUInt16BE(first, at + 2);
        await writeFile(d.db, bytes);

        await expect(createBackup({ ...d, now: NOW })).rejects.toThrow("The database is damaged");
        expect(await readdir(d.out)).toEqual([]);
    });
});

describe("outdatedBackups", () => {
    /** One backup a day at 03:00, the last one on `NOW`'s day. */
    const daily = Array.from({ length: 60 }, (_, i) =>
        nameAt(`${new Date(NOW.getTime() - i * 86_400_000).toISOString().slice(0, 10)}T03:00:00Z`),
    );

    test("keeps the last 7 days and the newest of each of the last 4 weeks", () => {
        const out = new Set(outdatedBackups(daily, NOW));
        const kept = daily.filter((n) => !out.has(n)).map((n) => n.slice(10, 20));
        expect(kept).toEqual([
            "2026-12-29",
            "2026-12-28",
            "2026-12-27",
            "2026-12-26",
            "2026-12-25",
            "2026-12-24",
            "2026-12-23",
            "2026-12-20",
            "2026-12-13",
        ]);
    });

    test("removing them day after day still leaves a copy that is about three weeks old", () => {
        let held: string[] = [];
        for (const name of daily.toReversed()) {
            const at = new Date(`${name.slice(10, 20)}T03:00:00Z`);
            held.push(name);
            const out = new Set(outdatedBackups(held, at));
            held = held.filter((n) => !out.has(n));
        }
        expect(held).toHaveLength(9);
        expect(held[0]).toBe(nameAt("2026-12-13T03:00:00Z"));
    });

    test("keeps every copy from the last 24 hours, then one a day", () => {
        const today = [nameAt("2026-12-29T08:00:00Z"), nameAt("2026-12-29T09:00:00Z")];
        const earlier = [nameAt("2026-12-27T01:00:00Z"), nameAt("2026-12-27T22:00:00Z")];
        expect(outdatedBackups([...today, ...earlier], NOW)).toEqual([
            nameAt("2026-12-27T01:00:00Z"),
        ]);
    });

    test("old backups are not removed just because no new ones were made", () => {
        const names = ["2025-01-01", "2025-01-02", "2025-01-03"].map((d) =>
            nameAt(`${d}T03:00:00Z`),
        );
        expect(outdatedBackups(names, NOW)).toEqual([]);
    });

    test("never names a file it did not make", () => {
        const others = ["notes.txt", "shobdayon.db", "shobdayon-old.db.gz", "images"];
        expect(outdatedBackups([...others, ...daily], NOW)).toEqual(outdatedBackups(daily, NOW));
    });
});
