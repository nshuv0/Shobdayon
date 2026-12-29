import bn from "../../../locales/bn.json";
import en from "../../../locales/en.json";
import type { Db } from "../../../src/db/open";
import { localizations } from "../../../src/db/schema";
import { LANGS, TextStore } from "../../../src/text/i18n";

/** Seed missing labels without changing existing translations or email templates. */
export function loadSiteText(db: Db): TextStore {
    const current = TextStore.load(db);
    const updated_at = new Date().toISOString();
    const missing = LANGS.flatMap((lang) => {
        const { admin, form, limit, mail, search, verify, errors, site } = lang === "bn" ? bn : en;
        const defaults: Record<string, string> = {
            ...Object.fromEntries(
                Object.entries(search).map(([name, text]) => [`search.${name}`, text]),
            ),
            ...Object.fromEntries(
                Object.entries(form.validation).map(([name, text]) => [
                    `form.validation.${name}`,
                    text,
                ]),
            ),
            "admin.users.search": admin.users.search,
            "limit.title": limit.title,
            "limit.text": limit.text,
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
