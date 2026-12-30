import {
    createCipheriv,
    createDecipheriv,
    createHash,
    createHmac,
    hkdfSync,
    randomBytes,
} from "node:crypto";

/** Columns stored encrypted. The name is part of what is authenticated, so never rename one. */
export type SealedColumn =
    | "users.email"
    | "users.password_hash"
    | "audit_log.ip"
    | "audit_log.details";

/** Columns that hold a keyed hash, to find or compare a value without storing it readable. */
export type LookupColumn = "users.email_key" | "users.username_key";

/** The data keys by ID. New values use `current`; the others only read old ones. */
export type KeyRing = { current: string; keys: ReadonlyMap<string, DataKey> };

type DataKey = { encrypt: Buffer; lookup: Buffer };

/** The key setting is wrong, or a value cannot be opened. Messages name key IDs, never keys. */
export class KeyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "KeyError";
    }
}

const SETTING = "SHOBDAYON_DATA_KEYS";
const DEV_ID = "dev";
// Public on purpose: contributors and CI need no setup, and Production never writes with it.
const DEV_KEY = createHash("sha256").update("shobdayon development key, not secret").digest();
const KEY_ID_RE = /^[a-z0-9]{1,16}$/u;
const KEY_RE = /^[A-Za-z0-9+/]{43}=$/u;
const SEALED_RE = /^enc:([a-z0-9]{1,16}):([A-Za-z0-9_-]+)$/u;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

let cached: { value: string | undefined; environment: string; ring: KeyRing } | undefined;

/**
 * Reads `id:key,id:key` (base64 of 32 bytes each), the current key first. Without it, Production
 * is refused and other environments use the public development key.
 */
export function parseKeys(value: string | undefined, environment: string): KeyRing {
    const keys = new Map<string, DataKey>();
    const items = value === undefined || value.trim() === "" ? [] : value.trim().split(",");
    items.forEach((item, i) => {
        const [id = "", key = "", ...rest] = item.trim().split(":");
        const where = `${SETTING}, key ${i + 1}`;
        if (!KEY_ID_RE.test(id)) {
            throw new KeyError(`${where}: expected <id>:<key>, the ID in a-z and 0-9.`);
        }
        if (id === DEV_ID) throw new KeyError(`${where}: the ID "${DEV_ID}" is reserved.`);
        if (keys.has(id)) throw new KeyError(`${where}: the ID "${id}" is used twice.`);
        if (rest.length > 0 || !KEY_RE.test(key)) {
            throw new KeyError(
                `${where} ("${id}") is not 32 bytes in base64 (make one with \`openssl rand -base64 32\`).`,
            );
        }
        keys.set(id, dataKey(Buffer.from(key, "base64")));
    });
    const [first] = keys.keys();
    if (first === undefined && environment.toLowerCase() === "production") {
        throw new KeyError(
            `Set ${SETTING} in Production (see "Encryption keys" in docs/deployment.md).`,
        );
    }
    // Always readable, so a database made on a laptop can move to the server.
    keys.set(DEV_ID, dataKey(DEV_KEY));
    return { current: first ?? DEV_ID, keys };
}

/** The keys of this process, from the environment. */
export function keyRing(): KeyRing {
    const value = process.env[SETTING];
    const environment = process.env["SHOBDAYON_ENV"] ?? "Development";
    if (cached === undefined || cached.value !== value || cached.environment !== environment) {
        cached = { value, environment, ring: parseKeys(value, environment) };
    }
    return cached.ring;
}

/** Encrypts a value for `column` with the current key: `enc:<key id>:<nonce, text and tag>`. */
export function seal(column: SealedColumn, plain: string, ring = keyRing()): string {
    const id = ring.current;
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", keyOf(ring, id).encrypt, nonce, {
        authTagLength: TAG_BYTES,
    });
    cipher.setAAD(Buffer.from(`${column}:${id}`));
    const data = Buffer.concat([nonce, cipher.update(plain, "utf8"), cipher.final()]);
    return `enc:${id}:${Buffer.concat([data, cipher.getAuthTag()]).toString("base64url")}`;
}

/** Opens a value `seal` made for the same column; anything else is a `KeyError`. */
export function unseal(column: SealedColumn, stored: string, ring = keyRing()): string {
    const [, id, text] = SEALED_RE.exec(stored) ?? [];
    if (id === undefined || text === undefined) {
        throw new KeyError(`A value in ${column} is not encrypted (run \`shobdayon user rekey\`).`);
    }
    const key = keyOf(ring, id);
    const data = Buffer.from(text, "base64url");
    try {
        const decipher = createDecipheriv(
            "aes-256-gcm",
            key.encrypt,
            data.subarray(0, NONCE_BYTES),
            { authTagLength: TAG_BYTES },
        );
        decipher.setAAD(Buffer.from(`${column}:${id}`));
        decipher.setAuthTag(data.subarray(-TAG_BYTES));
        const body = data.subarray(NONCE_BYTES, -TAG_BYTES);
        return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    } catch {
        throw new KeyError(
            `A value in ${column} cannot be opened with key "${id}": it was changed, or the key is not the one that made it.`,
        );
    }
}

/** The ID of the key a value was encrypted with, or null when it is not an encrypted value. */
export function sealedWith(stored: string): string | null {
    return SEALED_RE.exec(stored)?.[1] ?? null;
}

/** `<key id>:<HMAC-SHA-256>`: equal values in one column give equal keys, and reveal nothing else. */
export function lookupKey(column: LookupColumn, value: string, ring = keyRing()): string {
    const hmac = createHmac("sha256", keyOf(ring, ring.current).lookup);
    return `${ring.current}:${hmac.update(`${column}:${value}`).digest("hex")}`;
}

/** One key per use, so encryption and lookup never share one. */
function dataKey(master: Buffer): DataKey {
    const derive = (use: string) =>
        Buffer.from(hkdfSync("sha256", master, "", `shobdayon/${use}`, 32));
    return { encrypt: derive("encrypt"), lookup: derive("lookup") };
}

function keyOf(ring: KeyRing, id: string): DataKey {
    const key = ring.keys.get(id);
    if (key === undefined) {
        throw new KeyError(`Data is encrypted with key "${id}", which is not in ${SETTING}.`);
    }
    return key;
}
