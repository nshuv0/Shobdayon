import { logAudit } from "../../auth/audit";
import { KeyError } from "../../auth/crypto";
import { isRole, ROLES, type Role } from "../../auth/permissions";
import { type RekeyResult, rekeyAccounts } from "../../auth/rekey";
import { forceRole, getUserByUsername, markVerified, registerUser } from "../../auth/users";
import type { Connection } from "../../db/open";
import { DatasetIOError } from "../../validation/validate";
import { openExisting, openOrCreate } from "./db";

/**
 * `user create`: an account with a verified email and any role (how the first super admin is
 * made). The password comes from `$SHOBDAYON_PASSWORD`, else a hidden prompt.
 * Exit: 0 ok, 1 refused, 2 usage or IO.
 */
export async function runUserCreate(opts: {
    username: string;
    email: string;
    role: string;
    db: string;
}): Promise<number> {
    if (!isRole(opts.role)) return badRole(opts.role);
    const role: Role = opts.role;
    try {
        const password = process.env["SHOBDAYON_PASSWORD"] ?? (await askPassword());
        if (password === null) {
            process.stderr.write("Passwords did not match.\n");
            return 1;
        }
        const db = openAccounts(opts.db);
        try {
            const r = await registerUser(db, {
                username: opts.username,
                email: opts.email,
                password,
            });
            if (!r.ok) {
                process.stderr.write(`Not created: ${r.errors.join(", ")}\n`);
                return 1;
            }
            markVerified(db, r.user.id);
            logAudit(db, {
                action: "user.register",
                targetUserId: r.user.id,
                details: { via: "cli" },
            });
            if (role !== "contributor") forceRole(db, r.user.id, role);
            process.stdout.write(`Created ${r.user.username} (${role}).\n`);
            return 0;
        } finally {
            db.$client.close();
        }
    } catch (e) {
        return ioError(e);
    }
}

/** `user role`: the emergency way to change a role. Still never removes the last super admin. */
export async function runUserRole(opts: {
    username: string;
    role: string;
    db: string;
}): Promise<number> {
    if (!isRole(opts.role)) return badRole(opts.role);
    const role: Role = opts.role;
    try {
        const db = openAccounts(opts.db);
        try {
            const user = getUserByUsername(db, opts.username);
            if (user === null) {
                process.stderr.write(`No user named ${opts.username}.\n`);
                return 1;
            }
            const refusal = forceRole(db, user.id, role);
            if (refusal !== null) {
                process.stderr.write(`Refused: ${refusal}\n`);
                return 1;
            }
            process.stdout.write(`${user.username} is now ${role}.\n`);
            return 0;
        } finally {
            db.$client.close();
        }
    } catch (e) {
        return ioError(e);
    }
}

/** `user rekey`: brings stored account data under the current key and says which one that is. */
export function runUserRekey(opts: { db: string }): number {
    try {
        const db = openExisting(opts.db);
        try {
            db.$client.run("PRAGMA busy_timeout = 5000");
            const result = rekeyAccounts(db, undefined, { compact: true });
            process.stdout.write(`${rekeyMessage(result)}\n`);
            return 0;
        } finally {
            db.$client.close();
        }
    } catch (e) {
        return ioError(e);
    }
}

export function rekeyMessage(r: RekeyResult): string {
    const done = `Key "${r.key}" is in use. Re-encrypted: accounts ${r.users}, audit log ${r.auditRows}.`;
    return r.compacted
        ? done
        : `${done}\nThe database was busy, so old copies may remain in the file. Stop the site and run \`shobdayon user rekey\`.`;
}

/** Opens the database with its account data under the current key, as sign-in lookups need. */
function openAccounts(path: string): Connection {
    const db = openOrCreate(path);
    try {
        db.$client.run("PRAGMA busy_timeout = 5000");
        rekeyAccounts(db);
        return db;
    } catch (e) {
        db.$client.close();
        throw e;
    }
}

function ioError(e: unknown): number {
    if (e instanceof DatasetIOError || e instanceof KeyError) {
        process.stderr.write(`${e.message}\n`);
        return 2;
    }
    throw e;
}

function badRole(role: string): number {
    process.stderr.write(`Unknown role "${role}" (expected ${ROLES.join(", ")}).\n`);
    return 2;
}

/** Asks twice without echoing; null if the two entries differ. */
async function askPassword(): Promise<string | null> {
    const first = await readHidden("Password: ");
    const second = await readHidden("Repeat password: ");
    return first === second ? first : null;
}

function readHidden(prompt: string): Promise<string> {
    const stdin = process.stdin;
    process.stderr.write(prompt);
    return new Promise((resolve) => {
        let value = "";
        const raw = stdin.isTTY === true;
        if (raw) stdin.setRawMode(true);
        stdin.resume();
        stdin.setEncoding("utf8");
        const onData = (chunk: string) => {
            for (const ch of chunk) {
                if (ch === "\r" || ch === "\n" || ch === "\u0004") {
                    stdin.off("data", onData);
                    if (raw) stdin.setRawMode(false);
                    stdin.pause();
                    process.stderr.write("\n");
                    resolve(value);
                    return;
                }
                if (ch === "\u0003") process.exit(130);
                if (ch === "\u007f") value = value.slice(0, -1);
                else value += ch;
            }
        };
        stdin.on("data", onData);
    });
}
