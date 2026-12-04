import { ENTRY_NUMBER } from "../schema/entry";

const ID_RE = new RegExp(`^bn:${ENTRY_NUMBER}$`);
const PATH_RE = new RegExp(`^entries/(\\d{3,})/bn-${ENTRY_NUMBER}\\.json$`);

/** Maps an entry ID to its path relative to the data dir. Throws on an invalid ID. */
export function entryIdToPath(id: string): string {
    const m = ID_RE.exec(id);
    const digits = m?.[1];
    if (digits === undefined) {
        throw new Error(`Invalid entry ID: ${id}`);
    }
    return `entries/${bucketOf(digits)}/bn-${digits}.json`;
}

/** Inverse of {@link entryIdToPath}; null unless the path is exactly the canonical location. */
export function pathToEntryId(relPath: string): string | null {
    const m = PATH_RE.exec(relPath);
    const bucket = m?.[1];
    const digits = m?.[2];
    if (bucket === undefined || digits === undefined) {
        return null;
    }
    return bucket === bucketOf(digits) ? `bn:${digits}` : null;
}

function bucketOf(digits: string): string {
    return String(Math.floor(Number(digits) / 1000)).padStart(3, "0");
}
