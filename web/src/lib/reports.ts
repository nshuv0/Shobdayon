import type { AstroGlobal } from "astro";
import { RateLimiter, visitorKey } from "../../../src/limits/rate-limit";
import type { ReportInput } from "../../../src/reports/reports";
import { clientIp, field } from "./auth";
import { idOfSlug } from "./data";

const HOUR = 60 * 60_000;
const reportLimiter = new RateLimiter(10, HOUR);
const replyLimiter = new RateLimiter(30, HOUR);

/** Counts a report or reply against its sender; false once they sent too many this hour. */
export function mayPost(astro: AstroGlobal, what: "report" | "reply"): boolean {
    const user = astro.locals.user;
    const key = user === null ? `ip:${visitorKey(clientIp(astro))}` : `user:${user.id}`;
    return (what === "report" ? reportLimiter : replyLimiter).hit(key);
}

/** The report form as typed; `word` is a word page's slug. */
export function reportInput(form: FormData): ReportInput {
    const word = field(form, "word");
    return {
        type: field(form, "type"),
        title: field(form, "title"),
        body: field(form, "body"),
        url: field(form, "url"),
        // An unreadable slug is kept, so the check refuses it instead of dropping the word.
        entryId: word === "" ? null : (idOfSlug(word) ?? word),
    };
}
