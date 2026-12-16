import { type Inspected, MAX_AUDIO_BYTES, MAX_AUDIO_SECONDS } from "./limits";

const OPUS_RATE = 48000;

/**
 * Accepts a recording only if it is an Ogg file holding one Opus stream no longer than
 * {@link MAX_AUDIO_SECONDS}. The bytes are stored as they are: the comment header normally holds
 * only the encoder's name.
 */
export function inspectAudio(bytes: Uint8Array): Inspected {
    if (bytes.length === 0) return refuse("empty");
    if (bytes.length > MAX_AUDIO_BYTES) return refuse("too-large");
    if (text(bytes, 0, 4) !== "OggS") return refuse("unsupported");

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 0;
    let serial: number | null = null;
    let preSkip = 0;
    let lastGranule = -1n;
    let pages = 0;
    while (pos < bytes.length) {
        if (pos + 27 > bytes.length || text(bytes, pos, pos + 4) !== "OggS")
            return refuse("corrupt");
        if (bytes[pos + 4] !== 0) return refuse("corrupt");
        const flags = bytes[pos + 5] ?? 0;
        const granule = view.getBigInt64(pos + 6, true);
        const stream = view.getUint32(pos + 14, true);
        const segments = bytes[pos + 26] ?? 0;
        const tableEnd = pos + 27 + segments;
        if (tableEnd > bytes.length) return refuse("corrupt");
        let size = 0;
        for (let i = pos + 27; i < tableEnd; i++) size += bytes[i] ?? 0;
        const next = tableEnd + size;
        if (next > bytes.length) return refuse("corrupt");

        if (pages === 0) {
            if ((flags & 0x02) === 0 || text(bytes, tableEnd, tableEnd + 8) !== "OpusHead") {
                return refuse("unsupported");
            }
            if (size < 19 || ((bytes[tableEnd + 8] ?? 0) & 0xf0) !== 0) return refuse("corrupt");
            preSkip = view.getUint16(tableEnd + 10, true);
            serial = stream;
        } else if (stream !== serial) {
            return refuse("unsupported"); // chained or multiplexed streams
        }
        if (granule >= 0n) lastGranule = granule;
        pages++;
        pos = next;
    }
    if (pages < 2 || lastGranule < 0n) return refuse("corrupt");
    const seconds = Number(lastGranule - BigInt(preSkip)) / OPUS_RATE;
    if (seconds > MAX_AUDIO_SECONDS) return refuse("too-long");
    return { ok: true, ext: ".opus", bytes };
}

function refuse(problem: Extract<Inspected, { ok: false }>["problem"]): Inspected {
    return { ok: false, problem };
}

function text(b: Uint8Array, from: number, to: number): string {
    return String.fromCharCode(...b.subarray(from, to));
}
