import { describe, expect, test } from "bun:test";
import { count } from "drizzle-orm";
import { listAudit } from "../../src/auth/audit";
import type { Role } from "../../src/auth/permissions";
import {
    changeRole,
    deleteAccount,
    findUserByLogin,
    forceRole,
    getUser,
    isUsable,
    listUsers,
    registerUser,
    setPassword,
    setStatus,
    type User,
    verifyPassword,
} from "../../src/auth/users";
import { type Connection, openDatabase } from "../../src/db/open";
import { proposals, sessions } from "../../src/db/schema";

const PASSWORD = "correct horse battery";

async function makeUser(
    db: Connection,
    username: string,
    role: Role = "contributor",
): Promise<User> {
    const r = await registerUser(db, {
        username,
        email: `${username}@example.org`,
        password: PASSWORD,
    });
    if (!r.ok) throw new Error(r.errors.join(","));
    if (role !== "contributor") forceRole(db, r.user.id, role);
    const user = getUser(db, r.user.id);
    if (user === null) throw new Error("missing user");
    return user;
}

describe("registerUser", () => {
    test("creates an active, unverified contributor", async () => {
        const db = openDatabase(":memory:");
        const r = await registerUser(db, {
            username: "nayef",
            email: "Nayef@Example.org",
            password: PASSWORD,
        });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.user).toMatchObject({
            username: "nayef",
            email: "Nayef@Example.org",
            role: "contributor",
            status: "active",
            emailVerifiedAt: null,
        });
    });

    test("reports every field problem", async () => {
        const db = openDatabase(":memory:");
        const bad = await registerUser(db, { username: "a b", email: "nope", password: "short" });
        expect(bad).toEqual({
            ok: false,
            errors: ["username.invalid", "email.invalid", "password.short"],
        });
        const long = await registerUser(db, {
            username: "ok_name",
            email: "a@b.org",
            password: "x".repeat(201),
        });
        expect(long).toEqual({ ok: false, errors: ["password.long"] });
        const same = await registerUser(db, {
            username: "samename12",
            email: "a@b.org",
            password: "SameName12",
        });
        expect(same).toEqual({ ok: false, errors: ["password.same"] });
    });

    test("Bangla usernames are allowed", async () => {
        const db = openDatabase(":memory:");
        const r = await registerUser(db, {
            username: "শব্দপ্রেমী",
            email: "a@b.org",
            password: PASSWORD,
        });
        expect(r.ok).toBe(true);
    });

    test("username and email are unique regardless of case", async () => {
        const db = openDatabase(":memory:");
        await makeUser(db, "nayef");
        const r = await registerUser(db, {
            username: "NAYEF",
            email: "NAYEF@EXAMPLE.ORG",
            password: PASSWORD,
        });
        expect(r).toEqual({ ok: false, errors: ["username.taken", "email.taken"] });
    });
});

describe("passwords and sign-in lookup", () => {
    test("hash round trip, and lookup by username or email", async () => {
        const db = openDatabase(":memory:");
        const user = await makeUser(db, "nayef");
        expect(await verifyPassword(db, user.id, PASSWORD)).toBe(true);
        expect(await verifyPassword(db, user.id, "wrong password")).toBe(false);
        expect(findUserByLogin(db, "Nayef")?.id).toBe(user.id);
        expect(findUserByLogin(db, " NAYEF@example.org ")?.id).toBe(user.id);
        expect(await setPassword(db, user, "nayef")).toEqual(["password.short"]);
        expect(await setPassword(db, user, "a new long password")).toEqual([]);
        expect(await verifyPassword(db, user.id, "a new long password")).toBe(true);
    });
});

describe("roles and statuses", () => {
    test("an admin promotes a contributor to maintainer, and it is logged", async () => {
        const db = openDatabase(":memory:");
        const admin = await makeUser(db, "admin1", "admin");
        const c = await makeUser(db, "contrib");
        expect(changeRole(db, admin, c.id, "maintainer", "good work", "1.2.3.4")).toBeNull();
        expect(getUser(db, c.id)?.role).toBe("maintainer");
        const { entries } = listAudit(db, { action: "user.role_change", limit: 10, offset: 0 });
        expect(entries[0]).toMatchObject({
            actorName: "admin1",
            targetName: "contrib",
            ip: "1.2.3.4",
            details: { from: "contributor", to: "maintainer", reason: "good work" },
        });
    });

    test("admin limits: no raising to admin, no touching admins, not themself", async () => {
        const db = openDatabase(":memory:");
        const admin = await makeUser(db, "admin1", "admin");
        const other = await makeUser(db, "admin2", "admin");
        const c = await makeUser(db, "contrib");
        expect(changeRole(db, admin, c.id, "admin", "")).toBe("role");
        expect(changeRole(db, admin, other.id, "contributor", "")).toBe("rank");
        expect(setStatus(db, admin, other.id, { status: "blocked" }, "")).toBe("rank");
        expect(changeRole(db, admin, admin.id, "superadmin", "")).toBe("self");
        expect(changeRole(db, admin, 999, "trusted", "")).toBe("not-found");
    });

    test("the last super admin cannot be demoted or disabled", async () => {
        const db = openDatabase(":memory:");
        const root = await makeUser(db, "root1", "superadmin");
        expect(forceRole(db, root.id, "admin")).toBe("last-superadmin");
        const second = await makeUser(db, "root2", "superadmin");
        expect(setStatus(db, second, root.id, { status: "blocked" }, "")).toBeNull();
        // root1 is blocked now, so root2 is the last usable super admin.
        expect(forceRole(db, second.id, "admin")).toBe("last-superadmin");
        expect(setStatus(db, second, root.id, { status: "active" }, "")).toBeNull();
        expect(changeRole(db, second, root.id, "admin", "")).toBeNull();
    });

    test("suspension ends by itself; suspending and blocking sign the person out", async () => {
        const db = openDatabase(":memory:");
        const admin = await makeUser(db, "admin1", "admin");
        const c = await makeUser(db, "contrib");
        db.insert(sessions)
            .values({
                id_hash: "h",
                user_id: c.id,
                created_at: "",
                last_seen_at: "",
                expires_at: "",
            })
            .run();
        const until = new Date("2030-01-01T00:00:00Z");
        expect(setStatus(db, admin, c.id, { status: "suspended", until }, "spam")).toBeNull();
        const suspended = getUser(db, c.id);
        if (suspended === null) throw new Error("missing");
        expect(suspended.status).toBe("suspended");
        expect(isUsable(suspended, new Date("2029-12-31T00:00:00Z"))).toBe(false);
        expect(isUsable(suspended, new Date("2030-01-02T00:00:00Z"))).toBe(true);
        expect(db.select({ n: count() }).from(sessions).get()).toEqual({ n: 0 });
        const actions = listAudit(db, { userId: c.id, limit: 10, offset: 0 }).entries.map(
            (e) => e.action,
        );
        expect(actions).toContain("user.suspend");
    });

    test("listUsers filters by text, role and status", async () => {
        const db = openDatabase(":memory:");
        await makeUser(db, "alpha");
        await makeUser(db, "beta", "maintainer");
        expect(
            listUsers(db, { q: "ALP", limit: 10, offset: 0 }).users.map((u) => u.username),
        ).toEqual(["alpha"]);
        expect(listUsers(db, { role: "maintainer", limit: 10, offset: 0 }).total).toBe(1);
        expect(listUsers(db, { status: "blocked", limit: 10, offset: 0 }).total).toBe(0);
    });
});

describe("deleteAccount", () => {
    test("a wrong password is refused", async () => {
        const db = openDatabase(":memory:");
        const u = await makeUser(db, "nayef");
        expect(await deleteAccount(db, u, "wrong password!")).toBe("password");
        expect(getUser(db, u.id)?.deletedAt).toBeNull();
    });

    test("erases the account and frees its username and email", async () => {
        const db = openDatabase(":memory:");
        const u = await makeUser(db, "nayef");
        db.insert(sessions)
            .values({
                id_hash: "h",
                user_id: u.id,
                created_at: "",
                last_seen_at: "",
                expires_at: "",
            })
            .run();
        db.insert(proposals)
            .values({
                entry_id: "bn:000001",
                base_n: 0,
                json: "{}",
                summary: "s",
                author_id: u.id,
                status: "pending",
                created_at: "x",
                updated_at: "x",
            })
            .run();
        const now = new Date("2026-12-05T10:00:00Z");
        expect(await deleteAccount(db, u, PASSWORD, now)).toBeNull();
        const gone = getUser(db, u.id);
        expect(gone).toMatchObject({
            username: `deleted:${u.id}`,
            email: "",
            status: "blocked",
            deletedAt: "2026-12-05T10:00:00.000Z",
        });
        expect(findUserByLogin(db, "nayef")).toBeNull();
        expect(findUserByLogin(db, "nayef@example.org")).toBeNull();
        expect(await verifyPassword(db, u.id, "")).toBe(false);
        expect(db.select({ n: count() }).from(sessions).get()).toEqual({ n: 0 });
        expect(db.select({ status: proposals.status }).from(proposals).get()).toEqual({
            status: "withdrawn",
        });
        expect(listAudit(db, { action: "user.delete", limit: 5, offset: 0 }).total).toBe(1);
        const again = await registerUser(db, {
            username: "nayef",
            email: "nayef@example.org",
            password: PASSWORD,
        });
        expect(again.ok).toBe(true);
    });

    test("a super admin cannot delete their account, even with the right password", async () => {
        const db = openDatabase(":memory:");
        const u = await makeUser(db, "root", "superadmin");
        await makeUser(db, "second", "superadmin");
        expect(await deleteAccount(db, u, PASSWORD)).toBe("superadmin");
        expect(await deleteAccount(db, u, "wrong password!")).toBe("superadmin");
    });

    test("a deleted account cannot be unblocked", async () => {
        const db = openDatabase(":memory:");
        const admin = await makeUser(db, "admin1", "admin");
        const u = await makeUser(db, "nayef");
        await deleteAccount(db, u, PASSWORD);
        expect(setStatus(db, admin, u.id, { status: "active" }, "oops")).toBe("not-found");
    });
});
