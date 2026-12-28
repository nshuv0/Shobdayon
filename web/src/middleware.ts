import { defineMiddleware } from "astro:middleware";
import { sessionUser } from "../../src/auth/sessions";
import { currentRequestId, logger, withRequestId } from "../../src/logging/logger";
import { SESSION_COOKIE } from "./lib/auth";
import { db } from "./lib/db";
import { isMediaPath, serveMedia } from "./lib/media";
import { LANG_COOKIE, langOf, withLang } from "./lib/text";

/**
 * Puts the signed-in user and the interface language in `Astro.locals` on every request, and
 * serves `/media/` files (which need the user but are not pages).
 */
export const onRequest = defineMiddleware((context, next) => {
    const handle = async () => {
        context.locals.lang = langOf(context.cookies.get(LANG_COOKIE)?.value);
        const token = context.cookies.get(SESSION_COOKIE)?.value;
        context.locals.user = token === undefined ? null : sessionUser(db(), token);
        if (token !== undefined && context.locals.user === null)
            context.cookies.delete(SESSION_COOKIE, { path: "/" });
        const response = isMediaPath(context.url.pathname)
            ? await serveMedia(context.url.pathname, context.request, context.locals.user)
            : await withLang(context.locals.lang, next);
        return response;
    };

    // Astro can run middleware again while rendering an error page for this request.
    if (currentRequestId() !== undefined) return handle();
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
