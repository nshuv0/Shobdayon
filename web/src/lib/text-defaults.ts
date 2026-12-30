import bn from "../../../locales/bn.json";
import en from "../../../locales/en.json";
import type { Db } from "../../../src/db/open";
import { localizations } from "../../../src/db/schema";
import { LANGS, TextStore } from "../../../src/text/i18n";

type TextNode = { [name: string]: string | TextNode };

/** Adds the texts listed here that the database lacks; existing texts are never changed. */
export function loadSiteText(db: Db): TextStore {
    const current = TextStore.load(db);
    const updated_at = new Date().toISOString();
    const missing = LANGS.flatMap((lang) => {
        const text = lang === "bn" ? bn : en;
        const { admin, footer, form, mail, nav, register, review, verify, errors, site, word } =
            text;
        const defaults: Record<string, string> = {
            ...section("search", text.search),
            ...section("limit", text.limit),
            ...section("reports", text.reports),
            ...section("privacy", text.privacy),
            ...section("terms", text.terms),
            ...section("review.quick", review.quick),
            ...section("form.validation", form.validation),
            "admin.users.search": admin.users.search,
            "admin.text.areas.limit": admin.text.areas.limit,
            "admin.text.areas.reports": admin.text.areas.reports,
            "admin.nav.reports": admin.nav.reports,
            "admin.dashboard.reportsOpen": admin.dashboard.reportsOpen,
            "admin.dashboard.reportsWaiting": admin.dashboard.reportsWaiting,
            "admin.text.areas.privacy": admin.text.areas.privacy,
            "admin.text.areas.terms": admin.text.areas.terms,
            "footer.reports": footer.reports,
            "footer.privacy": footer.privacy,
            "footer.terms": footer.terms,
            "register.terms": register.terms,
            "nav.reportsWaiting": nav.reportsWaiting,
            "word.report": word.report,
            "word.openReports": word.openReports,
            "site.wordmark": site.wordmark,
            "mail.verify.subject": mail.verify.subject,
            "mail.reset.subject": mail.reset.subject,
            "mail.registrationFailed": mail.registrationFailed,
            "mail.verify.body": mail.verify.body,
            "mail.verify.action": mail.verify.action,
            "mail.reset.body": mail.reset.body,
            "mail.reset.action": mail.reset.action,
            "verify.failedHint": verify.failedHint,
            "verify.resend": verify.resend,
            "verify.requested": verify.requested,
            "errors.unverified": errors.unverified,
        };
        return Object.entries(defaults)
            .filter(([key]) => !current.has(lang, key))
            .map(([key, text]) => ({ lang, key, text, updated_at }));
    });
    if (!missing.length) return current;
    db.insert(localizations).values(missing).onConflictDoNothing().run();
    return TextStore.load(db);
}

/** Every text under `path`, by its full key. */
function section(path: string, node: TextNode): Record<string, string> {
    return Object.fromEntries(
        Object.entries(node).flatMap(([name, value]) =>
            typeof value === "string"
                ? [[`${path}.${name}`, value]]
                : Object.entries(section(`${path}.${name}`, value)),
        ),
    );
}
