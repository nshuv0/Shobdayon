import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entryFromForm, formFromEntry } from "../../src/edit/form";
import { UPLOAD_LICENSE } from "../../src/media/limits";
import { foreignFiles, receiveUploads } from "../../src/media/uploads";
import type { LexicalEntry } from "../../src/schema/entry";
import { editDb, makeUser } from "../helpers/edit";
import { first, loadFixture } from "../helpers/factory";
import { jpeg, opus } from "../helpers/media";

const dirs: string[] = [];
async function dataDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "shobdayon-editmedia-"));
    dirs.push(dir);
    return dir;
}
afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function base(): LexicalEntry {
    const { $schema: _, ...rest } = loadFixture("with-media.json");
    return rest;
}

function formOf(entry: LexicalEntry): FormData {
    const form = new FormData();
    for (const [k, v] of formFromEntry(entry)) form.append(k, v);
    return form;
}

describe("entryFromForm: media rows", () => {
    test("round trip keeps the existing picture and recording unchanged", () => {
        const b = base();
        const out = entryFromForm(formOf(b), b, { base: b, uploader: "alice" });
        expect(out.senses[0]?.images).toEqual(b.senses[0]?.images ?? []);
        expect(out.pronunciations[0]?.audio).toEqual(b.pronunciations[0]?.audio ?? null);
    });

    test("a caption can change and nothing else about an existing picture", () => {
        const b = base();
        const form = formOf(b);
        form.set("senses[0][images][0][caption_bn]", "নতুন ক্যাপশন");
        form.set("senses[0][images][0][file]", "forged/other.png");
        form.set("senses[0][images][0][author]", "someone else");
        const out = entryFromForm(form, b, { base: b, uploader: "alice" });
        const before = first(first(b.senses).images);
        expect(first(first(out.senses).images)).toEqual({ ...before, caption_bn: "নতুন ক্যাপশন" });
    });

    test("remove drops a picture and a recording", () => {
        const b = base();
        const form = formOf(b);
        form.set("senses[0][images][0][remove]", "1");
        form.set("pronunciations[0][audio_remove]", "1");
        const out = entryFromForm(form, b, { base: b, uploader: "alice" });
        expect(out.senses[0]?.images).toEqual([]);
        expect(out.pronunciations[0]?.audio).toBeNull();
    });

    test("a new file becomes an item with the fixed licence, author and citation", () => {
        const b = base();
        const form = formOf(b);
        form.append("senses[0][images][1][id]", "");
        form.append("senses[0][images][1][file]", "ab/abcdef.jpg");
        form.append("senses[0][images][1][caption_bn]", "একটি ছবি");
        form.set("pronunciations[0][audio_file]", "cd/new.opus");
        const out = entryFromForm(form, b, { base: b, uploader: "alice" });
        const added = out.senses[0]?.images[1];
        expect(added).toEqual({
            id: "",
            file: "ab/abcdef.jpg",
            caption_bn: "একটি ছবি",
            author: "alice",
            license: UPLOAD_LICENSE,
            original_url: null,
            sources: [{ source: "shobdayon", note: "Uploaded by alice" }],
        });
        expect(out.pronunciations[0]?.audio).toEqual({
            file: "cd/new.opus",
            contributor: "alice",
            sources: [{ source: "shobdayon", note: "Uploaded by alice" }],
        });
    });

    test("a row naming an ID the base does not have is dropped, and no uploader means no new files", () => {
        const b = base();
        const form = formOf(b);
        form.append("senses[0][images][1][id]", "bn:000003:s1:i9");
        form.append("senses[0][images][1][caption_bn]", "x");
        form.append("senses[0][images][2][id]", "");
        form.append("senses[0][images][2][file]", "ab/abcdef.jpg");
        const out = entryFromForm(form, b);
        expect(out.senses[0]?.images).toEqual(b.senses[0]?.images ?? []);
    });

    test("a pronunciation with only a recording is not blank", () => {
        const b = base();
        const form = new FormData();
        form.append("lemma", "x");
        form.append("pronunciations[0][id]", "");
        form.append("pronunciations[0][audio_file]", "cd/new.opus");
        const out = entryFromForm(form, b, { base: b, uploader: "alice" });
        expect(out.pronunciations).toHaveLength(1);
    });

    test("editing a proposal keeps its media: the base for media is the proposal's entry", () => {
        const live = base();
        const proposal = structuredClone(live);
        first(first(proposal.senses).images).caption_bn = "proposal caption";
        const out = entryFromForm(formOf(proposal), live, { base: proposal, uploader: "alice" });
        expect(first(first(out.senses).images).caption_bn).toBe("proposal caption");
    });
});

describe("receiveUploads", () => {
    test("stores files and turns them into rows of the form", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const dir = await dataDir();
        const form = formOf(base());
        form.set("media_declaration", "1");
        form.set("senses[0][new_image]", new File([jpeg()], "photo.jpg", { type: "image/jpeg" }));
        form.set("senses[0][new_image_caption]", "ছবি");
        form.set("pronunciations[0][new_audio]", new File([opus()], "say.opus"));

        const r = await receiveUploads(db, dir, alice.id, form);
        expect(r.problems.size).toBe(0);
        expect([...r.form.keys()].some((k) => k.includes("new_"))).toBe(false);
        const out = entryFromForm(r.form, base(), { base: base(), uploader: "alice" });
        expect(out.senses[0]?.images).toHaveLength(2);
        const added = out.senses[0]?.images[1];
        expect(added?.file).toMatch(/^[0-9a-f]{2}\/[0-9a-f]{32}\.jpg$/);
        expect(added?.caption_bn).toBe("ছবি");
        expect(out.pronunciations[0]?.audio?.file).toMatch(/\.opus$/);
        expect(foreignFiles(db, alice.id, out, base())).toEqual([]);
    });

    test("an empty file input is ignored; a bad file is a problem on its own field", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const dir = await dataDir();
        const form = formOf(base());
        form.set("media_declaration", "1");
        form.set("senses[0][new_image]", new File([], ""));
        form.set("pronunciations[0][new_audio]", new File([Buffer.from("not audio")], "x.opus"));

        const r = await receiveUploads(db, dir, alice.id, form);
        expect([...r.problems]).toEqual([["pronunciations[0][new_audio]", "unsupported"]]);
        const out = entryFromForm(r.form, base(), { base: base(), uploader: "alice" });
        expect(out.senses[0]?.images).toEqual(base().senses[0]?.images ?? []);
    });

    test("an upload without the declaration is refused and stores nothing", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const dir = await dataDir();
        const form = formOf(base());
        form.set("senses[0][new_image]", new File([jpeg()], "photo.jpg"));

        const r = await receiveUploads(db, dir, alice.id, form);
        expect([...r.problems]).toEqual([["senses[0][new_image]", "declaration"]]);
        expect(await Bun.file(join(dir, "images")).exists()).toBe(false);
    });

    test("only the known file fields are read, and only so many files per save", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const dir = await dataDir();
        const form = formOf(base());
        form.set("media_declaration", "1");
        form.set("lemma_file", new File([jpeg()], "x.jpg"));
        form.append("senses[0][images][0][file]", new File([jpeg()], "y.jpg"));
        const r = await receiveUploads(db, dir, alice.id, form);
        expect(r.problems.size).toBe(0);
        expect([...r.form.keys()].includes("lemma_file")).toBe(false);
        expect(r.form.get("senses[0][images][0][file]")).toBe(
            formOf(base()).get("senses[0][images][0][file]"),
        );
    });
});

describe("foreignFiles", () => {
    test("a file the user did not upload, and is not already in the base, is foreign", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const b = base();
        const form = formOf(b);
        form.append("senses[0][images][1][id]", "");
        form.append("senses[0][images][1][file]", "ab/forged.jpg");
        form.set("pronunciations[0][audio_file]", "cd/forged.opus");
        const out = entryFromForm(form, b, { base: b, uploader: "alice" });
        expect(foreignFiles(db, alice.id, out, b)).toEqual([
            { field: "senses[0][images][1][file]", kind: "image", file: "ab/forged.jpg" },
            { field: "pronunciations[0][audio_file]", kind: "audio", file: "cd/forged.opus" },
        ]);
    });

    test("a new row naming a file the word already has is foreign: it would take its credit", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const b = base();
        const existing = first(first(b.senses).images).file;
        const form = formOf(b);
        form.append("senses[0][images][1][id]", "");
        form.append("senses[0][images][1][file]", existing);
        form.append("pronunciations[1][id]", "");
        form.append("pronunciations[1][ipa]", "x");
        form.append("pronunciations[1][audio_file]", b.pronunciations[0]?.audio?.file ?? "");
        const out = entryFromForm(form, b, { base: b, uploader: "alice" });
        expect(foreignFiles(db, alice.id, out, b)).toEqual([
            { field: "senses[0][images][1][file]", kind: "image", file: existing },
            {
                field: "pronunciations[1][audio_file]",
                kind: "audio",
                file: b.pronunciations[0]?.audio?.file ?? "",
            },
        ]);
    });

    test("files already in the base are fine for anyone", async () => {
        const db = editDb();
        const alice = await makeUser(db, "alice");
        const b = base();
        const out = entryFromForm(formOf(b), b, { base: b, uploader: "alice" });
        expect(foreignFiles(db, alice.id, out, b)).toEqual([]);
    });
});
