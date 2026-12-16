import { describe, expect, test } from "bun:test";
import { inspectAudio } from "../../src/media/audio";
import { inspectImage } from "../../src/media/image";
import { MAX_AUDIO_BYTES, MAX_IMAGE_BYTES } from "../../src/media/limits";
import { contains, exifSegment, jpeg, opus, png, webp } from "../helpers/media";

function problemOf(r: ReturnType<typeof inspectImage>): string {
    return r.ok ? "none" : r.problem;
}

describe("inspectImage: JPEG", () => {
    test("accepts a JPEG and drops EXIF, comments and trailing data", () => {
        const r = inspectImage(jpeg({ orientation: 1, trailing: "hidden payload" }));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.ext).toBe(".jpg");
        expect(contains(r.bytes, "Make-and-GPS-secret")).toBe(false);
        expect(contains(r.bytes, "comment")).toBe(false);
        expect(contains(r.bytes, "hidden payload")).toBe(false);
        expect(contains(r.bytes, "JFIF")).toBe(true);
        expect(r.bytes.at(-1)).toBe(0xd9);
        expect(inspectImage(r.bytes).ok).toBe(true); // still a valid file
    });

    test("keeps only the orientation of a rotated photo", () => {
        const r = inspectImage(jpeg({ orientation: 6 }));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(contains(r.bytes, "Make-and-GPS-secret")).toBe(false);
        const again = Buffer.from(r.bytes).indexOf("Exif");
        expect(again).toBeGreaterThan(0);
        // The one entry we write: tag 0x0112, SHORT, count 1, value 6.
        const entry = Buffer.from(r.bytes).subarray(again + 6 + 8 + 2, again + 6 + 8 + 2 + 12);
        expect([...entry]).toEqual([0x01, 0x12, 0x00, 0x03, 0, 0, 0, 1, 0x00, 0x06, 0, 0]);
    });

    test("writes no EXIF for an upright photo", () => {
        const r = inspectImage(jpeg({ orientation: 1 }));
        expect(r.ok && contains(r.bytes, "Exif")).toBe(false);
    });

    test("refuses a JPEG with no end marker, with a bad segment length, or too large a side", () => {
        const good = jpeg();
        expect(problemOf(inspectImage(good.subarray(0, good.length - 2)))).toBe("corrupt");
        const broken = Uint8Array.from(good);
        broken[4] = 0xff; // JFIF segment length far past the end
        expect(problemOf(inspectImage(broken))).toBe("corrupt");
        expect(problemOf(inspectImage(jpeg({ width: 6001 })))).toBe("dimensions");
        expect(problemOf(inspectImage(jpeg({ width: 6000, height: 6000 })))).toBe("none");
    });

    test("a JPEG with no picture size is corrupt", () => {
        expect(problemOf(inspectImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])))).toBe("corrupt");
    });
});

describe("inspectImage: PNG and WebP", () => {
    test("PNG keeps the picture chunks and drops text and EXIF chunks", () => {
        const r = inspectImage(png());
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.ext).toBe(".png");
        expect(contains(r.bytes, "secret")).toBe(false);
        expect(contains(r.bytes, "IDAT")).toBe(true);
        expect(inspectImage(r.bytes).ok).toBe(true);
    });

    test("PNG: animated, oversize and truncated are refused", () => {
        expect(problemOf(inspectImage(png({ animated: true })))).toBe("animated");
        expect(problemOf(inspectImage(png({ height: 7000 })))).toBe("dimensions");
        const good = png();
        expect(problemOf(inspectImage(good.subarray(0, good.length - 5)))).toBe("corrupt");
    });

    test("WebP drops EXIF and clears its flag, keeping a valid size field", () => {
        const r = inspectImage(webp({ exif: true }));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.ext).toBe(".webp");
        expect(contains(r.bytes, "secret")).toBe(false);
        const dv = new DataView(r.bytes.buffer, r.bytes.byteOffset, r.bytes.byteLength);
        expect(dv.getUint32(4, true) + 8).toBe(r.bytes.length);
        expect((r.bytes[20] ?? 0) & 0x0c).toBe(0); // VP8X flags
        expect(inspectImage(r.bytes).ok).toBe(true);
    });

    test("WebP: animated and oversize are refused", () => {
        expect(problemOf(inspectImage(webp({ animated: true })))).toBe("animated");
        expect(problemOf(inspectImage(webp({ width: 7000 })))).toBe("dimensions");
    });
});

describe("inspectImage: anything else", () => {
    test("empty, too large and unknown formats", () => {
        expect(problemOf(inspectImage(new Uint8Array()))).toBe("empty");
        expect(problemOf(inspectImage(new Uint8Array(MAX_IMAGE_BYTES + 1)))).toBe("too-large");
        expect(problemOf(inspectImage(Buffer.from("GIF89a....")))).toBe("unsupported");
        expect(problemOf(inspectImage(Buffer.from("<svg onload=alert(1)>")))).toBe("unsupported");
        expect(problemOf(inspectImage(Buffer.from("%PDF-1.7")))).toBe("unsupported");
    });

    test("the file's content decides, not a name", () => {
        const r = inspectImage(png());
        expect(r.ok && r.ext).toBe(".png");
    });

    test("exifSegment helper is itself a well-formed APP1", () => {
        const seg = exifSegment(3);
        expect(seg[0]).toBe(0xff);
        expect(((seg[2] ?? 0) << 8) + (seg[3] ?? 0)).toBe(seg.length - 2);
    });
});

describe("inspectAudio", () => {
    test("accepts Ogg Opus and stores it unchanged", () => {
        const file = opus({ seconds: 3 });
        const r = inspectAudio(file);
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.ext).toBe(".opus");
            expect(r.bytes).toEqual(file);
        }
    });

    test("a recording of exactly 30 seconds passes, longer is refused", () => {
        expect(inspectAudio(opus({ seconds: 30 })).ok).toBe(true);
        const long = inspectAudio(opus({ seconds: 31 }));
        expect(long.ok ? "none" : long.problem).toBe("too-long");
    });

    test("other formats, mixed streams, truncation and size", () => {
        const bad = (r: ReturnType<typeof inspectAudio>): string => (r.ok ? "none" : r.problem);
        expect(bad(inspectAudio(new Uint8Array()))).toBe("empty");
        expect(bad(inspectAudio(new Uint8Array(MAX_AUDIO_BYTES + 1)))).toBe("too-large");
        expect(bad(inspectAudio(Buffer.from("ID3\u0004mp3 file")))).toBe("unsupported");
        expect(bad(inspectAudio(opus({ otherSerial: 9 })))).toBe("unsupported");
        const good = opus();
        expect(bad(inspectAudio(good.subarray(0, good.length - 3)))).toBe("corrupt");
        const vorbis = Uint8Array.from(good);
        vorbis.set(Buffer.from("\u0001vorbis"), 28 + 0);
        expect(bad(inspectAudio(vorbis))).toBe("unsupported");
    });
});
