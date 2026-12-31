import { defineMiddleware } from "astro:middleware";
import { sessionUser } from "../../src/auth/sessions";
import { isTooLarge } from "../../src/limits/request-limits";
import { currentRequestId, logger, withRequestId } from "../../src/logging/logger";
import { SESSION_COOKIE } from "./lib/auth";
import { db } from "./lib/db";
import { checkLimits, tooManyRequests } from "./lib/limits";
import { isMediaPath, serveMedia } from "./lib/media";
import { secure } from "./lib/security";
import { LANG_COOKIE, langOf, withLang } from "./lib/text";

const HEALTH_ROUTE = "/api/health";

/**
 * Puts the signed-in user and the interface language in `Astro.locals` on every request, refuses
 * visitors over their request limits, and serves `/media/` files (which need the user but are not
 * pages).
 */
export const onRequest = defineMiddleware((context, next) => {
    // Asked every minute, from one address: not worth a log line, and never over a limit.
    if (context.routePattern === HEALTH_ROUTE) return next();
    // Astro can run middleware again while rendering an error page for this request.
    const rerun = currentRequestId() !== undefined;
    let log = true;
    const answer = async () => {
        context.locals.lang = langOf(context.cookies.get(LANG_COOKIE)?.value);
        const token = context.cookies.get(SESSION_COOKIE)?.value;
        context.locals.user = token === undefined ? null : sessionUser(db(), token);
        if (token !== undefined && context.locals.user === null)
            context.cookies.delete(SESSION_COOKIE, { path: "/" });
        const limit = rerun ? "ok" : checkLimits(context);
        if (limit !== "ok") {
            log = limit === "refused"; // a flood must not fill the log
            return withLang(context.locals.lang, tooManyRequests);
        }
        if (isTooLarge(context.request.headers.get("content-length")))
            return new Response(null, { status: 413 });
        return isMediaPath(context.url.pathname)
            ? await serveMedia(context.url.pathname, context.request, context.locals.user)
            : await withLang(context.locals.lang, next);
    };

    const handle = async () => {
        const response = await answer();
        // The development server adds inline scripts of its own, which the policy would block.
        return import.meta.env.DEV ? response : secure(response);
    };

    if (rerun) return handle();
    return withRequestId(crypto.randomUUID(), async () => {
        const started = performance.now();
        let status = 500;
        let failure: unknown;
        try {
            const response = await handle();
            status = response.status;
            return response;
        } catch (error) {
            failure = error;
            throw error;
        } finally {
            if (log)
                logger.write(
                    status >= 500 ? "error" : status >= 400 ? "warn" : "info",
                    {
                        event: "http.request",
                        route: context.routePattern || "unmatched",
                        method: context.request.method,
                        status,
                        durationMs: Math.round(performance.now() - started),
                    },
                    failure,
                );
        }
    });
});
