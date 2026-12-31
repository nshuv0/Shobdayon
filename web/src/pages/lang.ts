import type { APIRoute } from "astro";
import { safeNext } from "../lib/security";
import { LANG_COOKIE, langOf } from "../lib/text";

/** The language switch: stores the choice for a year and returns to the page. */
export const POST: APIRoute = async ({ request, cookies, redirect }) => {
    const form = await request.formData();
    const lang = langOf(String(form.get("lang") ?? ""));
    cookies.set(LANG_COOKIE, lang, {
        path: "/",
        maxAge: 365 * 24 * 60 * 60,
        sameSite: "lax",
        httpOnly: true,
    });
    return redirect(safeNext(String(form.get("next") ?? "/")), 303);
};
