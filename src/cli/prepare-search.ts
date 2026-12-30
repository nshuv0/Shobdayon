// Run before the HTTP server starts: account data is brought under the current key, and the search
// index is rebuilt if needed, so the first reader never waits for it.
import { KeyError } from "../auth/crypto";
import { rekeyAccounts } from "../auth/rekey";
import { dbPathOf, settings } from "../config/settings";
import { openDatabase } from "../db/open";
import { ensureSearchIndex } from "../db/search-index";
import { logger } from "../logging/logger";
import { rekeyMessage } from "./commands/user";

const db = openDatabase(dbPathOf(settings()));
db.$client.run("PRAGMA busy_timeout = 5000");
try {
    const result = rekeyAccounts(db);
    if (result.users + result.auditRows > 0) process.stdout.write(`${rekeyMessage(result)}\n`);
} catch (error) {
    // Without the right key nobody could sign in, so the server must not start.
    if (!(error instanceof KeyError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
}
try {
    ensureSearchIndex(db);
} catch (error) {
    // The site can start: until a rebuild succeeds, search leaves out sounds (see `indexReady`).
    logger.write("error", { event: "search.fallback" }, error);
    await logger.flush();
} finally {
    db.$client.close();
}
