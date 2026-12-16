import { defineMiddleware } from "astro:middleware";
import { sessionUser } from "../../src/auth/sessions";
import { SESSION_COOKIE } from "./lib/auth";
import { db } from "./lib/db";
import { isMediaPath, serveMedia } from "./lib/media";
import { LANG_COOKIE, langOf, withLang } from "./lib/text";

/**
 * Puts the signed-in user and the interface language in `Astro.locals` on every request, and
 * serves `/media/` files (which need the user but are not pages).
 */
export const onRequest = defineMiddleware((context, next) => {
    context.locals.lang = langOf(context.cookies.get(LANG_COOKIE)?.value);
    const token = context.cookies.get(SESSION_COOKIE)?.value;
    context.locals.user = token === undefined ? null : sessionUser(db(), token);
    if (token !== undefined && context.locals.user === null)
        context.cookies.delete(SESSION_COOKIE, { path: "/" });
    if (isMediaPath(context.url.pathname)) {
        return serveMedia(context.url.pathname, context.request, context.locals.user);
    }
    return withLang(context.locals.lang, next);
});
