import type { APIRoute } from "astro";
import { exportTexts } from "../../../../../../src/text/i18n";
import { requireUser } from "../../../../lib/auth";
import { db } from "../../../../lib/db";

/** Downloads this language's interface text as it is in the database. */
export const GET: APIRoute = (context) => {
    const user = requireUser(context, "text.edit");
    if (user instanceof Response) return user;
    return new Response(exportTexts(db(), "en"), {
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": 'attachment; filename="en.json"',
        },
    });
};
