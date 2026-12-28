import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { listAudit, logAudit } from "../../src/auth/audit";
import { KeyError, parseKeys } from "../../src/auth/crypto";
import { rekeyAccounts } from "../../src/auth/rekey";
import {
    deleteAccount,
    findUserByLogin,
    getUser,
    registerUser,
    verifyPassword,
} from "../../src/auth/users";
import { type Connection, openDatabase } from "../../src/db/open";
import { audit_log, users } from "../../src/db/schema";

const PASSWORD = "correct horse battery";
const K1 = `k1:${randomBytes(32).toString("base64")}`;
const K2 = `k2:${randomBytes(32).toString("base64")}`;
const ORIGINAL = process.env["SHOBDAYON_DATA_KEYS"];
const dirs: string[] = [];

afterEach(() => {
    useKeys(ORIGINAL);
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function useKeys(value: string | undefined): void {
    if (value === undefined) delete process.env["SHOBDAYON_DATA_KEYS"];
    else process.env["SHOBDAYON_DATA_KEYS"] = value;
}

async function register(db: Connection, username: string): Promise<number> {
    const r = await registerUser(db, {
        username,
        email: `${username}@example.org`,
        password: PASSWORD,
    });
    if (!r.ok) throw new Error(r.errors.join(","));
    return r.user.id;
}

function rows(db: Connection): unknown {
    return { users: db.select().from(users).all(), audit: db.select().from(audit_log).all() };
}

/** An account and a log entry as they were stored before encryption. */
async function insertPlain(db: Connection, username: string): Promise<void> {
    db.insert(users)
        .values({
            username,
            username_key: username.toLowerCase(),
            email: `${username}@Example.org`,
            email_key: `${username}@example.org`.toLowerCase(),
            password_hash: await Bun.password.hash(PASSWORD, { algorithm: "argon2id" }),
            role: "contributor",
            status: "active",
            created_at: "2026-12-01T00:00:00.000Z",
        })
        .run();
    db.insert(audit_log)
        .values({
            at: "2026-12-01T00:00:00.000Z",
            action: "user.login_failed",
            ip: "203.0.113.7",
            details: '{"login":"typed-name"}',
        })
        .run();
}

describe("accounts from before encryption", () => {
    test("become encrypted, and nothing readable stays in the file", async () => {
        const dir = mkdtempSync(join(tmpdir(), "shobdayon-rekey-"));
        dirs.push(dir);
        const path = join(dir, "accounts.db");
        const db = openDatabase(path);
        await insertPlain(db, "Nayef");
        useKeys(K1);
        expect(rekeyAccounts(db)).toEqual({ key: "k1", users: 1, auditRows: 1, compacted: true });
        const user = findUserByLogin(db, "nayef@example.org");
        expect(user?.email).toBe("Nayef@Example.org");
        expect(findUserByLogin(db, "NAYEF")?.id).toBe(user?.id);
        expect(await verifyPassword(db, user?.id ?? 0, PASSWORD)).toBe(true);
        expect(listAudit(db, { limit: 1, offset: 0 }).entries[0]).toMatchObject({
            ip: "203.0.113.7",
            details: { login: "typed-name" },
        });
        const bytes = [path, `${path}-wal`]
            .filter((f) => existsSync(f))
            .map((f) => readFileSync(f).toString("latin1").toLowerCase())
            .join("");
        for (const secret of ["@example.org", "203.0.113.7", "$argon2id$", "typed-name"]) {
            expect(bytes.includes(secret)).toBe(false);
        }
        db.$client.close();
    });
});

describe("changing the key", () => {
    test("sign-in and duplicate checks work after the old key is gone", async () => {
        const db = openDatabase(":memory:");
        useKeys(K1);
        const id = await register(db, "nayef");
        logAudit(db, { action: "user.login", actorId: id, ip: "203.0.113.7" });
        useKeys(`${K2},${K1}`);
        expect(rekeyAccounts(db)).toMatchObject({ key: "k2", users: 1, auditRows: 1 });
        useKeys(K2);
        expect(findUserByLogin(db, " NAYEF@example.org ")?.id).toBe(id);
        expect(findUserByLogin(db, "NAYEF")?.id).toBe(id);
        expect(await verifyPassword(db, id, PASSWORD)).toBe(true);
        const again = await registerUser(db, {
            username: "NAYEF",
            email: "Nayef@Example.org",
            password: PASSWORD,
        });
        expect(again).toEqual({ ok: false, errors: ["username.taken", "email.taken"] });
        expect(rekeyAccounts(db)).toMatchObject({ key: "k2", users: 0, auditRows: 0 });
    });

    test("a key that is not listed stops it, is named, and nothing changes", async () => {
        const db = openDatabase(":memory:");
        useKeys(K1);
        await register(db, "nayef");
        const before = rows(db);
        useKeys(K2);
        expect(() => rekeyAccounts(db)).toThrow(KeyError);
        expect(() => rekeyAccounts(db)).toThrow(/"k1"/u);
        expect(rows(db)).toEqual(before);
    });

    test("a failure halfway leaves every row as it was", async () => {
        const db = openDatabase(":memory:");
        useKeys(K1);
        await register(db, "first");
        const second = await register(db, "second");
        const [row] = db.select().from(users).where(eq(users.id, second)).all();
        const damaged = (row?.email ?? "").replace(/^enc:k1:./u, (m) =>
            m.endsWith("A") ? "enc:k1:B" : "enc:k1:A",
        );
        db.update(users).set({ email: damaged }).where(eq(users.id, second)).run();
        const before = rows(db);
        expect(() => rekeyAccounts(db, parseKeys(`${K2},${K1}`, "Production"))).toThrow(KeyError);
        expect(rows(db)).toEqual(before);
    });

    test("deleted accounts stay erased", async () => {
        const db = openDatabase(":memory:");
        useKeys(K1);
        const id = await register(db, "nayef");
        const user = getUser(db, id);
        if (user === null) throw new Error("missing user");
        expect(await deleteAccount(db, user, PASSWORD)).toBeNull();
        useKeys(`${K2},${K1}`);
        expect(rekeyAccounts(db)).toMatchObject({ users: 0 });
        expect(db.select().from(users).get()).toMatchObject({
            email: "",
            password_hash: "",
            email_key: `deleted:${id}`,
            username_key: `deleted:${id}`,
        });
    });
});
