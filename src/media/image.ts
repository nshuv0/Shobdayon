import { type Inspected, MAX_IMAGE_BYTES, MAX_IMAGE_SIDE } from "./limits";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Chunks that change how the picture looks; everything else (text, time, EXIF) is dropped.
const PNG_KEEP = new Set([
    "IHDR",
    "PLTE",
    "IDAT",
    "IEND",
    "tRNS",
    "gAMA",
    "cHRM",
    "sRGB",
    "iCCP",
    "sBIT",
    "pHYs",
    "bKGD",
]);
// A minimal EXIF holding only the orientation (big-endian TIFF, one entry), so rotated phone
// photos still show upright after the rest of the metadata is gone.
const EXIF_HEAD = [
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00,
    0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00,
] as const;
const EXIF_TAIL = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00] as const;

/**
 * Decides what an uploaded picture is from its own bytes (JPEG, PNG or WebP, not animated, within
 * the size limits) and returns it without location, camera or text metadata. It does not decode
 * the picture: a file with valid structure but broken pixels is shown as broken by the browser.
 */
export function inspectImage(bytes: Uint8Array): Inspected {
    if (bytes.length === 0) return refuse("empty");
    if (bytes.length > MAX_IMAGE_BYTES) return refuse("too-large");
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return stripJpeg(bytes);
    if (PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return stripPng(bytes);
    if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return stripWebp(bytes);
    return refuse("unsupported");
}

// #region JPEG

function stripJpeg(b: Uint8Array): Inspected {
    const out: Uint8Array[] = [];
    let copiedTo = 0;
    let pos = 2;
    let inScan = false;
    let ended = false;
    let width = 0;
    let height = 0;
    let orientation = 1;
    const flush = (to: number): void => {
        if (to > copiedTo) out.push(b.subarray(copiedTo, to));
    };
    while (pos < b.length) {
        if (b[pos] !== 0xff) {
            if (!inScan) return refuse("corrupt");
            pos++; // entropy-coded picture data
            continue;
        }
        const marker = b[pos + 1];
        if (marker === undefined) return refuse("corrupt");
        if (marker === 0xff) {
            pos++; // fill byte
        } else if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
            if (!inScan) return refuse("corrupt");
            pos += 2; // stuffed byte or restart marker inside a scan
        } else if (marker === 0xd9) {
            pos += 2;
            ended = true;
            break;
        } else if (marker === 0xd8 || marker === 0x01) {
            return refuse("corrupt");
        } else {
            if (pos + 4 > b.length) return refuse("corrupt");
            const end = pos + 2 + u16be(b, pos + 2);
            if (end > b.length || end < pos + 4) return refuse("corrupt");
            if (isStartOfFrame(marker)) {
                if (end < pos + 9) return refuse("corrupt");
                height = u16be(b, pos + 5);
                width = u16be(b, pos + 7);
            }
            if (marker === 0xe1)
                orientation = exifOrientation(b.subarray(pos + 4, end)) ?? orientation;
            // Drop EXIF/XMP (E1), IPTC (ED), other application data (E3-EC) and comments (FE).
            // Kept: JFIF (E0), colour profiles (E2), Adobe colour transform (EE, EF).
            if (
                marker === 0xe1 ||
                marker === 0xed ||
                marker === 0xfe ||
                (marker >= 0xe3 && marker <= 0xec)
            ) {
                flush(pos);
                copiedTo = end;
            }
            if (marker === 0xda) inScan = true;
            pos = end;
        }
    }
    if (!ended || width === 0 || height === 0) return refuse("corrupt");
    if (Math.max(width, height) > MAX_IMAGE_SIDE) return refuse("dimensions");
    flush(pos); // up to and including the end marker; anything after it is dropped
    const body = concat(out);
    const withOrientation =
        orientation > 1 && orientation <= 8
            ? concat([body.subarray(0, 2), orientationExif(orientation), body.subarray(2)])
            : body;
    return { ok: true, ext: ".jpg", bytes: withOrientation };
}

function isStartOfFrame(marker: number): boolean {
    return (
        marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    );
}

/** The orientation (1-8) in an APP1 segment's payload, or null when it holds none. */
function exifOrientation(seg: Uint8Array): number | null {
    if (ascii(seg, 0, 4) !== "Exif") return null;
    const t = 6; // the TIFF header starts after "Exif\0\0"
    const little = ascii(seg, t, t + 2) === "II";
    if (!little && ascii(seg, t, t + 2) !== "MM") return null;
    const u16 = (at: number): number => (little ? u16le(seg, at) : u16be(seg, at));
    const u32 = (at: number): number => (little ? u32le(seg, at) : u32be(seg, at));
    if (seg.length < t + 8 || u16(t + 2) !== 42) return null;
    const ifd = t + u32(t + 4);
    if (ifd + 2 > seg.length) return null;
    const count = u16(ifd);
    for (let i = 0; i < count; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > seg.length) return null;
        if (u16(entry) === 0x0112) {
            const value = u16(entry + 8);
            return value >= 1 && value <= 8 ? value : null;
        }
    }
    return null;
}

function orientationExif(orientation: number): Uint8Array {
    return Uint8Array.from([...EXIF_HEAD, orientation, ...EXIF_TAIL]);
}

// #endregion

// #region PNG

function stripPng(b: Uint8Array): Inspected {
    const out: Uint8Array[] = [b.subarray(0, 8)];
    let pos = 8;
    let width = 0;
    let height = 0;
    let first = true;
    while (pos + 12 <= b.length) {
        const length = u32be(b, pos);
        const type = ascii(b, pos + 4, pos + 8);
        const end = pos + 12 + length;
        if (end > b.length) return refuse("corrupt");
        if (first) {
            if (type !== "IHDR" || length < 8) return refuse("corrupt");
            width = u32be(b, pos + 8);
            height = u32be(b, pos + 12);
            first = false;
        }
        if (type === "acTL") return refuse("animated");
        if (PNG_KEEP.has(type)) out.push(b.subarray(pos, end));
        pos = end;
        if (type === "IEND") {
            if (width === 0 || height === 0) return refuse("corrupt");
            if (Math.max(width, height) > MAX_IMAGE_SIDE) return refuse("dimensions");
            return { ok: true, ext: ".png", bytes: concat(out) };
        }
    }
    return refuse("corrupt");
}

// #endregion

// #region WebP

function stripWebp(b: Uint8Array): Inspected {
    if (b.length < 20 || u32le(b, 4) + 8 > b.length) return refuse("corrupt");
    const end = u32le(b, 4) + 8;
    const chunks: Uint8Array[] = [];
    let pos = 12;
    let width = 0;
    let height = 0;
    while (pos + 8 <= end) {
        const type = ascii(b, pos, pos + 4);
        const size = u32le(b, pos + 4);
        const next = pos + 8 + size + (size % 2);
        if (next > end) return refuse("corrupt");
        const data = b.subarray(pos + 8, pos + 8 + size);
        if (chunks.length === 0) {
            const dims = webpDimensions(type, data);
            if (dims === "animated") return refuse("animated");
            if (dims === null) return refuse("corrupt");
            [width, height] = dims;
        }
        if (type === "ANIM" || type === "ANMF") return refuse("animated");
        if (type !== "EXIF" && type !== "XMP ") {
            const chunk = b.slice(pos, next);
            // VP8X flags: bit 3 = EXIF present, bit 2 = XMP present; both are gone now.
            if (type === "VP8X" && chunk[8] !== undefined) chunk[8] &= ~0x0c;
            chunks.push(chunk);
        }
        pos = next;
    }
    if (chunks.length === 0 || width === 0 || height === 0) return refuse("corrupt");
    if (Math.max(width, height) > MAX_IMAGE_SIDE) return refuse("dimensions");
    const body = concat(chunks);
    const head = new Uint8Array(12);
    head.set([0x52, 0x49, 0x46, 0x46]); // "RIFF"
    new DataView(head.buffer).setUint32(4, body.length + 4, true);
    head.set([0x57, 0x45, 0x42, 0x50], 8); // "WEBP"
    return { ok: true, ext: ".webp", bytes: concat([head, body]) };
}

/** Width and height from the first chunk, "animated", or null when it is not a picture chunk. */
function webpDimensions(type: string, d: Uint8Array): [number, number] | "animated" | null {
    if (type === "VP8X" && d.length >= 10) {
        if (((d[0] ?? 0) & 0x02) !== 0) return "animated";
        return [1 + u24le(d, 4), 1 + u24le(d, 7)];
    }
    if (type === "VP8L" && d.length >= 5 && d[0] === 0x2f) {
        const bits = u32le(d, 1);
        return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
    if (type === "VP8 " && d.length >= 10 && d[3] === 0x9d && d[4] === 0x01 && d[5] === 0x2a) {
        return [u16le(d, 6) & 0x3fff, u16le(d, 8) & 0x3fff];
    }
    return null;
}

// #endregion

function refuse(problem: Extract<Inspected, { ok: false }>["problem"]): Inspected {
    return { ok: false, problem };
}

function ascii(b: Uint8Array, from: number, to: number): string {
    return String.fromCharCode(...b.subarray(from, to));
}

function u16be(b: Uint8Array, at: number): number {
    return ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
}

function u16le(b: Uint8Array, at: number): number {
    return (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
}

function u24le(b: Uint8Array, at: number): number {
    return u16le(b, at) | ((b[at + 2] ?? 0) << 16);
}

function u32be(b: Uint8Array, at: number): number {
    return (u16be(b, at) * 65536 + u16be(b, at + 2)) >>> 0;
}

function u32le(b: Uint8Array, at: number): number {
    return (u16le(b, at) + u16le(b, at + 2) * 65536) >>> 0;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}
