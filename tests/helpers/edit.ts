import type { Database } from "bun:sqlite";
import type { Role } from "../../src/auth/permissions";
import { forceRole, getUser, markVerified, registerUser, type User } from "../../src/auth/users";
import { openDatabase } from "../../src/db/open";
import { syncSources } from "../../src/db/sources";
import type { LexicalEntry } from "../../src/schema/entry";
import { createSchemaValidators } from "../../src/validation/schema-validator";
import type { EntryDeps } from "../../src/validation/validate";
import { defaultSources, externalSource } from "./factory";

export const PASSWORD = "correct horse battery";

/** An in-memory database with the test sources registered. */
export function editDb(): Database {
    const db = openDatabase(":memory:");
    syncSources(db, [...defaultSources().values(), externalSource]);
    return db;
}

/** What the validator needs, with the test sources and every media file present. */
export function editDeps(): EntryDeps {
    const sources = defaultSources();
    sources.set(externalSource.id, externalSource);
    return {
        validators: createSchemaValidators(),
        sources,
        mediaExists: () => true,
    };
}

/** A verified account with the given role. */
export async function makeUser(
    db: Database,
    username: string,
    role: Role = "contributor",
    verified = true,
): Promise<User> {
    const r = await registerUser(db, {
        username,
        email: `${username}@example.org`,
        password: PASSWORD,
    });
    if (!r.ok) throw new Error(r.errors.join(","));
    if (role !== "contributor") forceRole(db, r.user.id, role);
    if (verified) markVerified(db, r.user.id);
    const user = getUser(db, r.user.id);
    if (user === null) throw new Error("missing user");
    return user;
}

/** The entry as the database gives it back: without the `$schema` file hint. */
export function plain(entry: LexicalEntry): LexicalEntry {
    const { $schema: _, ...rest } = entry;
    return rest;
}
