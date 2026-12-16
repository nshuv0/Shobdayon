import type { Db } from "../db/open";
import type { LexicalEntry } from "../schema/entry";
import { MAX_AUDIO_BYTES, MAX_IMAGE_BYTES, type MediaProblem } from "./limits";
import { isUploadedBy, type MediaKind, storeUpload } from "./store";

/** Files accepted in one save; more are refused so one request cannot keep the server busy. */
const MAX_FILES_PER_SAVE = 10;

const NEW_IMAGE = /^senses\[(\d+)\]\[new_image\]$/u;
const NEW_AUDIO = /^pronunciations\[(\d+)\]\[new_audio\]$/u;
const UPLOAD_FIELD = /\[new_(image|audio|image_caption)\]$/u;

/** A file the saving person did not upload and the word did not already have. */
export type ForeignFile = { field: string; kind: MediaKind; file: string };

/**
 * The editor's file inputs, handled before the form is read as an entry: every file is checked
 * and stored, and becomes an ordinary row of the form (`senses[i][images][j][file]`, or the
 * pronunciation's `audio_file`), so a failed save shows the form again with the files attached.
 * Problems are keyed by the field that held the file. Any upload needs the declaration box.
 */
export async function receiveUploads(
    db: Db,
    dataDir: string,
    userId: number,
    form: FormData,
): Promise<{ form: FormData; problems: Map<string, MediaProblem> }> {
    const out = new FormData();
    const problems = new Map<string, MediaProblem>();
    const files: [string, File][] = [];
    form.forEach((value, name) => {
        if (typeof value === "string") {
            // Captions of new pictures are read below, with their file; the rest passes through.
            if (!UPLOAD_FIELD.test(name)) out.append(name, value);
        } else if (value.size > 0 && (NEW_IMAGE.test(name) || NEW_AUDIO.test(name))) {
            files.push([name, value]);
        }
    });

    const declared = form.get("declaration") === "1" || form.get("media_declaration") === "1";
    for (const [n, [name, file]] of files.entries()) {
        const image = NEW_IMAGE.exec(name);
        const audio = NEW_AUDIO.exec(name);
        const index = image?.[1] ?? audio?.[1];
        if (index === undefined) continue;
        if (!declared) {
            problems.set(name, "declaration");
            continue;
        }
        if (n >= MAX_FILES_PER_SAVE) {
            problems.set(name, "daily-limit");
            continue;
        }
        const kind: MediaKind = image === null ? "audio" : "image";
        if (file.size > (kind === "image" ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES)) {
            problems.set(name, "too-large");
            continue;
        }
        const stored = storeUpload(
            db,
            dataDir,
            userId,
            kind,
            new Uint8Array(await file.arrayBuffer()),
        );
        if (!stored.ok) {
            problems.set(name, stored.problem);
            continue;
        }
        if (kind === "audio") {
            out.set(`pronunciations[${index}][audio_file]`, stored.file);
            out.delete(`pronunciations[${index}][audio_remove]`);
        } else {
            const row = nextRow(out, `senses[${index}][images]`);
            const caption = form.get(`senses[${index}][new_image_caption]`);
            out.append(`${row}[id]`, "");
            out.append(`${row}[file]`, stored.file);
            out.append(`${row}[caption_bn]`, typeof caption === "string" ? caption : "");
        }
    }
    return { form: out, problems };
}

/**
 * Files in `entry` that the person may not use. An item carried over from `base` (the word or
 * proposal being edited) keeps its own file; anything new, however it got into the form, must be
 * a file this person uploaded. Otherwise someone could add a picture already on the word as
 * their own and take its credit.
 */
export function foreignFiles(
    db: Db,
    userId: number,
    entry: LexicalEntry,
    base: LexicalEntry | null,
): ForeignFile[] {
    const imageFile = new Map<string, string>();
    for (const s of base?.senses ?? []) for (const im of s.images) imageFile.set(im.id, im.file);
    const audioFile = new Map<string, string>();
    for (const p of base?.pronunciations ?? []) {
        if (p.audio !== null) audioFile.set(p.id, p.audio.file);
    }
    const found: ForeignFile[] = [];
    const check = (field: string, kind: MediaKind, file: string, kept: boolean): void => {
        if (!kept && !isUploadedBy(db, userId, kind, file)) found.push({ field, kind, file });
    };
    entry.senses.forEach((s, i) => {
        s.images.forEach((im, j) => {
            const kept = im.id !== "" && imageFile.get(im.id) === im.file;
            check(`senses[${i}][images][${j}][file]`, "image", im.file, kept);
        });
    });
    entry.pronunciations.forEach((p, i) => {
        if (p.audio === null) return;
        const kept = p.id !== "" && audioFile.get(p.id) === p.audio.file;
        check(`pronunciations[${i}][audio_file]`, "audio", p.audio.file, kept);
    });
    return found;
}

/** `senses[0][images][3]` when rows 0 to 2 exist in `form`. */
function nextRow(form: FormData, list: string): string {
    let next = 0;
    for (const name of form.keys()) {
        if (!name.startsWith(`${list}[`)) continue;
        const m = /^\[(\d+)\]/u.exec(name.slice(list.length));
        if (m?.[1] !== undefined) next = Math.max(next, Number(m[1]) + 1);
    }
    return `${list}[${next}]`;
}
