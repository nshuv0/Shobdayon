/** Tiny files with valid structure (not decodable pictures), enough for the structure checks. */

function bytes(
    ...parts: (number | readonly number[] | Uint8Array | string)[]
): Uint8Array<ArrayBuffer> {
    const out: number[] = [];
    for (const p of parts) {
        if (typeof p === "number") out.push(p);
        else if (typeof p === "string") for (const c of p) out.push(c.charCodeAt(0));
        else out.push(...p);
    }
    return Uint8Array.from(out);
}

const u16be = (n: number): number[] => [(n >> 8) & 0xff, n & 0xff];
const u32be = (n: number): number[] => [
    (n >>> 24) & 0xff,
    (n >> 16) & 0xff,
    (n >> 8) & 0xff,
    n & 0xff,
];
const u16le = (n: number): number[] => [n & 0xff, (n >> 8) & 0xff];
const u32le = (n: number): number[] => [
    n & 0xff,
    (n >> 8) & 0xff,
    (n >> 16) & 0xff,
    (n >>> 24) & 0xff,
];

/** An EXIF APP1 segment (little-endian TIFF) with an orientation, a camera name and GPS text. */
export function exifSegment(orientation: number): Uint8Array<ArrayBuffer> {
    const make = bytes("Make-and-GPS-secret");
    const tiff = bytes(
        "II",
        u16le(42),
        u32le(8),
        u16le(2), // two entries
        u16le(0x010f),
        u16le(2),
        u32le(make.length),
        u32le(38), // Make: ASCII at offset 38
        u16le(0x0112),
        u16le(3),
        u32le(1),
        u16le(orientation),
        u16le(0), // Orientation
        u32le(0),
        make,
    );
    const body = bytes("Exif\0\0", tiff);
    return bytes(0xff, 0xe1, u16be(body.length + 2), body);
}

export function jpeg(
    opts: { width?: number; height?: number; orientation?: number; trailing?: string } = {},
): Uint8Array<ArrayBuffer> {
    const { width = 40, height = 30 } = opts;
    const comment = bytes(0xff, 0xfe, u16be(2 + 7), "comment");
    const sof = bytes(0xff, 0xc0, u16be(11), 8, u16be(height), u16be(width), 1, 1, 0x11, 0);
    const sos = bytes(0xff, 0xda, u16be(8), 1, 1, 0, 0, 63, 0);
    const scan = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]; // stuffed byte and a restart marker
    return bytes(
        0xff,
        0xd8,
        0xff,
        0xe0,
        u16be(16),
        "JFIF\0",
        1,
        1,
        0,
        u16be(1),
        u16be(1),
        0,
        0,
        opts.orientation === undefined ? [] : exifSegment(opts.orientation),
        comment,
        sof,
        sos,
        scan,
        0xff,
        0xd9,
        opts.trailing ?? "",
    );
}

function pngChunk(type: string, data: readonly number[]): number[] {
    return [...u32be(data.length), ...bytes(type), ...data, 0, 0, 0, 0]; // CRC not checked
}

export function png(
    opts: { width?: number; height?: number; animated?: boolean } = {},
): Uint8Array<ArrayBuffer> {
    const { width = 40, height = 30 } = opts;
    return bytes(
        [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        pngChunk("IHDR", [...u32be(width), ...u32be(height), 8, 2, 0, 0, 0]),
        pngChunk("tEXt", [...bytes("Author\0secret name")]),
        pngChunk("eXIf", [...bytes("secret gps")]),
        opts.animated ? pngChunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0]) : [],
        pngChunk("IDAT", [1, 2, 3]),
        pngChunk("IEND", []),
    );
}

function riffChunk(type: string, data: readonly number[]): number[] {
    return [...bytes(type), ...u32le(data.length), ...data, ...(data.length % 2 === 1 ? [0] : [])];
}

export function webp(
    opts: { width?: number; height?: number; animated?: boolean; exif?: boolean } = {},
): Uint8Array<ArrayBuffer> {
    const { width = 40, height = 30 } = opts;
    const flags = (opts.animated ? 0x02 : 0) | (opts.exif ? 0x08 : 0);
    const dims = (n: number): number[] => [
        (n - 1) & 0xff,
        ((n - 1) >> 8) & 0xff,
        ((n - 1) >> 16) & 0xff,
    ];
    const chunks = [
        ...riffChunk("VP8X", [flags, 0, 0, 0, ...dims(width), ...dims(height)]),
        ...riffChunk("VP8L", [0x2f, 1, 2, 3, 4]),
        ...(opts.exif ? riffChunk("EXIF", [...bytes("secret gps")]) : []),
    ];
    return bytes("RIFF", u32le(chunks.length + 4), "WEBP", chunks);
}

function oggPage(opts: {
    flags: number;
    granule: bigint;
    serial: number;
    seq: number;
    payload: readonly number[];
}): number[] {
    const g = new DataView(new ArrayBuffer(8));
    g.setBigInt64(0, opts.granule, true);
    return [
        ...bytes("OggS"),
        0,
        opts.flags,
        ...new Uint8Array(g.buffer),
        ...u32le(opts.serial),
        ...u32le(opts.seq),
        0,
        0,
        0,
        0,
        1,
        opts.payload.length,
        ...opts.payload,
    ];
}

/** Ogg Opus: header page, comment page and one audio page ending at `seconds`. */
export function opus(
    opts: { seconds?: number; serial?: number; otherSerial?: number } = {},
): Uint8Array<ArrayBuffer> {
    const { seconds = 2, serial = 7 } = opts;
    const head = [...bytes("OpusHead"), 1, 1, ...u16le(312), ...u32le(48000), 0, 0, 0];
    return bytes(
        oggPage({ flags: 0x02, granule: 0n, serial, seq: 0, payload: head }),
        oggPage({
            flags: 0,
            granule: 0n,
            serial,
            seq: 1,
            payload: [...bytes("OpusTags"), 0, 0, 0, 0, 0, 0, 0, 0],
        }),
        oggPage({
            flags: 0x04,
            granule: BigInt(Math.round(seconds * 48000)) + 312n,
            serial: opts.otherSerial ?? serial,
            seq: 2,
            payload: [1, 2, 3, 4],
        }),
    );
}

export function contains(haystack: Uint8Array, needle: string): boolean {
    return Buffer.from(haystack).includes(needle);
}
