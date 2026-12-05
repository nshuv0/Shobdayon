import type { APIRoute } from "astro";
import { searchBangla, searchEnglish } from "../../lib/db";

/** `?q=` searches Bangla lemmas, or English glosses when the query has Latin letters. */
export const GET: APIRoute = ({ url }) => {
    const q = (url.searchParams.get("q") ?? "").slice(0, 100);
    const rows = /[a-z]/iu.test(q) ? searchEnglish(q) : searchBangla(q);
    return new Response(JSON.stringify(rows), {
        headers: { "content-type": "application/json; charset=utf-8" },
    });
};
