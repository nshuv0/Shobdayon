import { describe, expect, test } from "bun:test";
import { writeEntry } from "../../src/db/entries";
import { media_files } from "../../src/db/schema";
import { mediaAccess } from "../../src/media/access";
import { editDb, makeUser, plain } from "../helpers/edit";
import { first, loadFixture } from "../helpers/factory";

async function setup() {
    const db = editDb();
    const entry = plain(loadFixture("with-media.json"));
    writeEntry(db, entry);
    const alice = await makeUser(db, "alice");
    const bob = await makeUser(db, "bob");
    const maint = await makeUser(db, "maint", "maintainer");
    const published = first(first(entry.senses).images).file;
    const audio = entry.pronunciations[0]?.audio?.file ?? "";
    const pending = "ab/pending.jpg";
    db.insert(media_files)
        .values({
            kind: "image",
            file: pending,
            user_id: alice.id,
            size: 1,
            created_at: "2026-12-16T00:00:00Z",
        })
        .run();
    return { db, alice, bob, maint, published, audio, pending };
}

describe("mediaAccess", () => {
    test("a file a published word uses is public, for anyone", async () => {
        const { db, published, audio } = await setup();
        expect(mediaAccess(db, null, "image", published)).toBe("public");
        expect(mediaAccess(db, null, "audio", audio)).toBe("public");
    });

    test("a pending upload is visible to its uploader and to reviewers only", async () => {
        const { db, alice, bob, maint, pending } = await setup();
        expect(mediaAccess(db, alice, "image", pending)).toBe("private");
        expect(mediaAccess(db, maint, "image", pending)).toBe("private");
        expect(mediaAccess(db, bob, "image", pending)).toBeNull();
        expect(mediaAccess(db, null, "image", pending)).toBeNull();
    });

    test("an unknown file, or the wrong kind, is not served", async () => {
        const { db, maint, published, pending } = await setup();
        expect(mediaAccess(db, maint, "image", "zz/none.jpg")).toBeNull();
        expect(mediaAccess(db, maint, "audio", published)).toBeNull();
        expect(mediaAccess(db, maint, "audio", pending)).toBeNull();
    });
});
