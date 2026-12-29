import type { APIContext } from "astro";
import { can } from "../../../src/auth/permissions";
import { escapeHtml } from "../../../src/content/doc";
import { type LimitResult, RequestLimits } from "../../../src/limits/request-limits";
import { clientIp } from "./auth";
import { currentLang, t } from "./text";

const SEARCH_ROUTES = new Set(["/search", "/api/search.json"]);

const limits = new RequestLimits();

/** Counts this request against its visitor's limits. Needs `locals.user`. */
export function checkLimits(context: APIContext): LimitResult {
    const { request, routePattern, url, locals } = context;
    return limits.check({
        method: request.method,
        // The home page searches too when its address has `?q=`.
        search:
            SEARCH_ROUTES.has(routePattern) || (routePattern === "/" && url.searchParams.has("q")),
        userId: locals.user?.id ?? null,
        reviewer: locals.user !== null && can(locals.user.role, "changes.review"),
        ip: clientIp(context),
    });
}

/** The answer over the limit: a small fixed page, because a flood gets it many times a second. */
export function tooManyRequests(): Response {
    const title = escapeHtml(t("limit.title"));
    return new Response(
        `<!doctype html><html lang="${currentLang()}"><meta charset="utf-8">` +
            `<meta name="viewport" content="width=device-width"><title>${title}</title>` +
            "<style>:root{color-scheme:light}body{max-width:34rem;margin:15vh auto;" +
            "padding:0 1rem;font:1rem/1.6 system-ui,sans-serif}h1{font-size:1.4rem}</style>" +
            `<h1>${title}</h1><p>${escapeHtml(t("limit.text"))}</p></html>`,
        {
            status: 429,
            headers: {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "no-store",
                "retry-after": "60",
            },
        },
    );
}
