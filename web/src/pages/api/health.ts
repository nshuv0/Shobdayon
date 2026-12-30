import type { APIRoute } from "astro";
import { HealthCheck } from "../../../../src/db/health";
import { logger } from "../../../../src/logging/logger";
import { db } from "../../lib/db";

const health = new HealthCheck(db, logger);

/** For Docker and uptime services: 200 while the site can read its database, else 503. */
export const GET: APIRoute = () => {
    const ok = health.ok();
    return new Response(ok ? "ok" : "error", {
        status: ok ? 200 : 503,
        headers: { "content-type": "text/plain", "cache-control": "no-store" },
    });
};
