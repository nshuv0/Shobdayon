import type { FileLogger } from "../logging/logger";
import type { Db } from "./open";
import { entries } from "./schema";

/** Whether the site can read its database. Asked every minute, so it costs one small read. */
export class HealthCheck {
    #failing = false;

    constructor(
        private readonly open: () => Db,
        private readonly log: FileLogger,
    ) {}

    /** Logs the first failure only: the next ones say nothing new. */
    ok(): boolean {
        try {
            this.open().select({ id: entries.id }).from(entries).limit(1).get();
            this.#failing = false;
        } catch (error) {
            if (!this.#failing) this.log.write("error", { event: "health.failed" }, error);
            this.#failing = true;
        }
        return !this.#failing;
    }
}
