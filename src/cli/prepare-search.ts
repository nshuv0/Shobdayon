// Run before the HTTP server starts, so the first reader never waits for a rebuild.
import { dbPathOf, settings } from "../config/settings";
import { openDatabase } from "../db/open";
import { ensureSearchIndex } from "../db/search-index";
import { logger } from "../logging/logger";

const db = openDatabase(dbPathOf(settings()));
try {
    db.$client.run("PRAGMA busy_timeout = 5000");
    ensureSearchIndex(db);
} catch (error) {
    // The rebuild is transactional. Old versions are ignored by the grouped search route.
    logger.write("error", { event: "search.fallback" }, error);
    await logger.flush();
} finally {
    db.$client.close();
}
