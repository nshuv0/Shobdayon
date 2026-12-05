import { defineMiddleware } from "astro:middleware";
import { sessionUser } from "../../src/auth/sessions";
import { SESSION_COOKIE } from "./lib/auth";
import { db } from "./lib/db";

/** Looks up the session cookie on every request and puts the user in `Astro.locals`. */
export const onRequest = defineMiddleware((context, next) => {
    const token = context.cookies.get(SESSION_COOKIE)?.value;
    context.locals.user = token === undefined ? null : sessionUser(db(), token);
    if (token !== undefined && context.locals.user === null)
        context.cookies.delete(SESSION_COOKIE, { path: "/" });
    return next();
});
