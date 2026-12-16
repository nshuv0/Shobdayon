import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { media_files } from "../../src/db/schema";
import { UPLOADS_PER_DAY } from "../../src/media/limits";
import { isUploadedBy, storeUpload } from "../../src/media/store";
import { editDb, makeUser } from "../helpers/edit";
import { contains, jpeg, opus } from "../helpers/media";

const dirs: string[] = [];
async function dataDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "shobdayon-media-"));
    dirs.push(dir);
    return dir;
}
afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("storeUpload", () => {
    test("stores a cleaned image under a content-hash name and notes the uploader", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const dir = await dataDir();

        const r = storeUpload(db, dir, alice.id, "image", jpeg({ orientation: 1 }));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.file).toMatch(/^[0-9a-f]{2}\/[0-9a-f]{32}\.jpg$/);
        expect(r.file.slice(0, 2)).toBe(r.file.slice(3, 5));
        const stored = new Uint8Array(await readFile(join(dir, "images", r.file)));
        expect(contains(stored, "Make-and-GPS-secret")).toBe(false);
        expect(isUploadedBy(db, alice.id, "image", r.file)).toBe(true);
        expect(readdirSync(join(dir, "images", r.file.slice(0, 2)))).toHaveLength(1); // no temp left
    });

    test("audio goes to the audio directory", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const dir = await dataDir();
        const r = storeUpload(db, dir, alice.id, "audio", opus());
        expect(r.ok && r.file.endsWith(".opus")).toBe(true);
        if (r.ok) expect(existsSync(join(dir, "audio", r.file))).toBe(true);
    });

    test("the same bytes give the same name, one ledger row per uploader", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const bob = await makeUser(db, "bob");
        const dir = await dataDir();
        const a = storeUpload(db, dir, alice.id, "image", jpeg());
        const a2 = storeUpload(db, dir, alice.id, "image", jpeg());
        const b = storeUpload(db, dir, bob.id, "image", jpeg());
        expect(a.ok && a2.ok && b.ok).toBe(true);
        if (!a.ok || !a2.ok || !b.ok) return;
        expect(a.file).toBe(a2.file);
        expect(b.file).toBe(a.file);
        expect(db.select().from(media_files).all()).toHaveLength(2);
        expect(isUploadedBy(db, bob.id, "image", a.file)).toBe(true);
    });

    test("a file nobody uploaded, or someone else's, is not yours", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const bob = await makeUser(db, "bob");
        const dir = await dataDir();
        const r = storeUpload(db, dir, alice.id, "image", jpeg());
        if (!r.ok) throw new Error("store failed");
        expect(isUploadedBy(db, bob.id, "image", r.file)).toBe(false);
        expect(isUploadedBy(db, alice.id, "audio", r.file)).toBe(false);
        expect(isUploadedBy(db, alice.id, "image", "00/forged.jpg")).toBe(false);
    });

    test("a bad file stores nothing", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const dir = await dataDir();
        const r = storeUpload(db, dir, alice.id, "image", Buffer.from("not a picture"));
        expect(r).toEqual({ ok: false, problem: "unsupported" });
        expect(existsSync(join(dir, "images"))).toBe(false);
        expect(db.select().from(media_files).all()).toEqual([]);
    });

    test("a person is limited to a fixed number of uploads per 24 hours", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const dir = await dataDir();
        const start = new Date("2026-12-16T10:00:00Z");
        for (let i = 0; i < UPLOADS_PER_DAY; i++) {
            const r = storeUpload(db, dir, alice.id, "image", jpeg({ width: 10 + i }), start);
            expect(r.ok).toBe(true);
        }
        const over = storeUpload(db, dir, alice.id, "image", jpeg({ width: 999 }), start);
        expect(over).toEqual({ ok: false, problem: "daily-limit" });
        const later = new Date(start.getTime() + 25 * 60 * 60 * 1000);
        expect(storeUpload(db, dir, alice.id, "image", jpeg({ width: 999 }), later).ok).toBe(true);
    });
});
