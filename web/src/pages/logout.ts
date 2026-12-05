import type { APIRoute } from "astro";
import { logAudit } from "../../../src/auth/audit";
import { deleteSession } from "../../../src/auth/sessions";
import { SESSION_COOKIE } from "../lib/auth";
import { db } from "../lib/db";

/** POST only, so a link elsewhere can't sign people out. */
export const POST: APIRoute = ({ cookies, locals, redirect, clientAddress }) => {
    const token = cookies.get(SESSION_COOKIE)?.value;
    if (token !== undefined) deleteSession(db(), token);
    if (locals.user !== null) {
        logAudit(db(), {
            action: "user.logout",
            actorId: locals.user.id,
            targetUserId: locals.user.id,
            ip: clientAddress,
        });
    }
    cookies.delete(SESSION_COOKIE, { path: "/" });
    return redirect("/");
};
