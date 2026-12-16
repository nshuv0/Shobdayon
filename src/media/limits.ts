/** What an upload may be. Constants, not settings: the data model and the review process assume them. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 6000;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 30;
/** Uploads one person may make in 24 hours. */
export const UPLOADS_PER_DAY = 30;

/** The licence every upload carries (owner decision 2026-12-16). */
export const UPLOAD_LICENSE = {
    name: "CC BY-SA 4.0",
    spdx: "CC-BY-SA-4.0",
    url: "https://creativecommons.org/licenses/by-sa/4.0/",
} as const;

/** Why a file was refused; the editor shows the text `media.problem.<code>`. */
export const MEDIA_PROBLEMS = [
    "empty",
    "too-large",
    "unsupported",
    "corrupt",
    "dimensions",
    "animated",
    "too-long",
    "daily-limit",
    "declaration",
    "not-yours",
] as const;

export type MediaProblem = (typeof MEDIA_PROBLEMS)[number];

/** A checked upload, ready to store, or the reason it was refused. */
export type Inspected =
    | { ok: true; ext: ".jpg" | ".png" | ".webp" | ".opus"; bytes: Uint8Array }
    | { ok: false; problem: MediaProblem };
