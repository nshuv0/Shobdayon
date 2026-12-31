import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { deleteAccount } from "../../src/auth/users";
import { runExport } from "../../src/cli/commands/export";
import { readEntry, writeEntry } from "../../src/db/entries";
import { openDatabase } from "../../src/db/open";
import { currentVersion, getVersion } from "../../src/edit/history";
import { getProposal, saveProposal } from "../../src/edit/proposals";
import { reviewRevision } from "../../src/edit/revision";
import { removeWord, restoreWord, revertWord } from "../../src/edit/words";
import { newAudio, newImage } from "../../src/media/items";
import { creditsCurrent, EXPORT_ENTRIES } from "../../src/store/exports";
import { cleanupDatasets, dbPath, makeDataset } from "../helpers/dataset";
import { editDeps, makeUser, PASSWORD, plain } from "../helpers/edit";
import { externalSource, first, loadFixture } from "../helpers/factory";

afterEach(cleanupDatasets);

for (const removed of [false, true]) {
    test(`account deletion scrubs generated credits and invalidates exports for a ${removed ? "removed" : "live"} word`, async () => {
        const data = await makeDataset({}, [], [externalSource]);
        const db = openDatabase(dbPath(data));
        try {
            const reviewer = await makeUser(db, "reviewer", "maintainer");
            const other = await makeUser(db, "other", "maintainer");
            const entry = plain(loadFixture("with-media.json"));
            const id = entry.id;
            entry.review = {
                status: "approved",
                reviewed_by: reviewer.username,
                reviewed_at: new Date().toISOString(),
            };
            entry.sources.push(
                { source: "shobdayon", note: "Edited by reviewer" },
                { source: externalSource.id, note: "Edited by reviewer" },
            );
            first(entry.senses).sources.push({ source: "shobdayon", note: "Added by reviewer" });
            const image = first(first(entry.senses).images);
            Object.assign(image, newImage(image.file, "Photo by reviewer", reviewer.username), {
                id: image.id,
            });
            first(entry.pronunciations).audio = newAudio(
                "000/bn-000003-p1.opus",
                reviewer.username,
            );
            writeEntry(db, entry);
            const p = saveProposal(db, editDeps(), other, {
                entryId: id,
                baseN: 0,
                summary: "fix",
                entry,
            });
            if (!p.ok) throw new Error(JSON.stringify(p));
            const opts = { db: dbPath(data), out: join(data, "exports") };
            expect(await runExport(opts)).toBe(0);
            expect(creditsCurrent(db, opts.out)).toBe(true);
            if (removed) expect(removeWord(db, other, id, 0, "duplicate")).toBeNull();
            expect(await deleteAccount(db, reviewer, PASSWORD)).toBeNull();
            expect(creditsCurrent(db, opts.out)).toBe(false);
            expect(currentVersion(db, id)).toBe(2);
            const reuse = await makeUser(db, "reviewer");
            expect(reuse.id).not.toBe(reviewer.id);
            if (removed) expect(restoreWord(db, other, id, "restore")).toBeNull();
            else {
                const stale = saveProposal(db, editDeps(), other, {
                    entryId: id,
                    baseN: 0,
                    entry,
                    summary: "old form",
                    revision: reviewRevision(p.proposal, 0),
                });
                expect(stale).toEqual({ ok: false, refusal: "stale" });
                expect(revertWord(db, other, id, 1, 2, "revert")).toBeNull();
            }
            for (const e of [
                readEntry(db, id),
                getVersion(db, id, 1)?.entry,
                getVersion(db, id, 2)?.entry,
                getProposal(db, p.proposal.id)?.entry,
            ]) {
                if (!e) throw new Error("expected word");
                expect(e.review.reviewed_by).toBe("deleted user");
                expect(e.sources).toContainEqual({
                    source: "shobdayon",
                    note: "Edited by deleted user",
                });
                expect(e.sources).toContainEqual({
                    source: externalSource.id,
                    note: "Edited by reviewer",
                });
                expect(first(e.senses).sources).toContainEqual({
                    source: "shobdayon",
                    note: "Added by deleted user",
                });
                expect(first(first(e.senses).images)).toMatchObject({
                    author: "deleted user",
                    caption_bn: "Photo by reviewer",
                });
                expect(first(e.pronunciations).audio?.contributor).toBe("deleted user");
                expect(JSON.stringify(e)).not.toContain("Uploaded by reviewer");
            }
            expect(await runExport(opts)).toBe(0);
            expect(creditsCurrent(db, opts.out)).toBe(true);
            const exported = await Bun.file(join(opts.out, EXPORT_ENTRIES)).text();
            expect(exported).not.toContain("Uploaded by reviewer");
            expect(exported).toContain("Edited by deleted user");
        } finally {
            db.$client.close();
        }
    });
}
