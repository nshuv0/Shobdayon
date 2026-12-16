import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeEntry } from "../../src/db/entries";
import { media_files, proposals } from "../../src/db/schema";
import { pruneMedia } from "../../src/media/prune";
import { storeUpload } from "../../src/media/store";
import { editDb, makeUser, plain } from "../helpers/edit";
import { first, loadFixture } from "../helpers/factory";
import { jpeg } from "../helpers/media";

const dirs: string[] = [];
async function dataDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "shobdayon-prune-"));
    dirs.push(dir);
    return dir;
}
afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const LONG_AGO = new Date("2026-11-01T00:00:00Z");
const NOW = new Date("2026-12-16T00:00:00Z");

describe("pruneMedia", () => {
    test("removes old uploads that no word, version or proposal uses, and keeps everything else", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const dir = await dataDir();
        const put = (width: number, at: Date) => {
            const r = storeUpload(db, dir, alice.id, "image", jpeg({ width }), at);
            if (!r.ok) throw new Error("store failed");
            return r.file;
        };
        const orphan = put(11, LONG_AGO);
        const inProposal = put(12, LONG_AGO);
        const recent = put(13, new Date("2026-12-15T00:00:00Z"));
        const live = put(14, LONG_AGO);

        const entry = plain(loadFixture("matha.json"));
        const sample = first(first(plain(loadFixture("with-media.json")).senses).images);
        first(entry.senses).images = [{ ...sample, file: live }];
        writeEntry(db, entry);
        db.insert(proposals)
            .values({
                entry_id: null,
                base_n: null,
                json: JSON.stringify({ note: `uses ${inProposal}` }),
                summary: "s",
                author_id: alice.id,
                status: "pending",
                warnings: 0,
                created_at: LONG_AGO.toISOString(),
                updated_at: LONG_AGO.toISOString(),
            })
            .run();

        const stray = join(dir, "images", "zz", "not-in-ledger.jpg");
        await mkdir(join(dir, "images", "zz"), { recursive: true });
        await writeFile(stray, "imported file");

        const dry = pruneMedia(db, dir, NOW, 7, true);
        expect(dry.removed.map((r) => r.file)).toEqual([orphan]);
        expect(existsSync(join(dir, "images", orphan))).toBe(true);

        const done = pruneMedia(db, dir, NOW, 7, false);
        expect(done.removed.map((r) => r.file)).toEqual([orphan]);
        expect(existsSync(join(dir, "images", orphan))).toBe(false);
        for (const kept of [inProposal, recent, live]) {
            expect(existsSync(join(dir, "images", kept)), kept).toBe(true);
        }
        expect(existsSync(stray)).toBe(true);
        const left = db
            .select()
            .from(media_files)
            .all()
            .map((r) => r.file);
        expect(left.sort()).toEqual([inProposal, recent, live].sort());
    });

    test("a missing file is not an error", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const dir = await dataDir();
        db.insert(media_files)
            .values({
                kind: "image",
                file: "ab/gone.jpg",
                user_id: alice.id,
                size: 1,
                created_at: LONG_AGO.toISOString(),
            })
            .run();
        expect(pruneMedia(db, dir, NOW, 7, false).removed).toHaveLength(1);
        expect(db.select().from(media_files).all()).toEqual([]);
    });
});
