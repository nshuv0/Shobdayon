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
            ...section("editor.guide", text.editor.guide),
            "formTypes.construction": text.formTypes.construction,
            "relationTypes.expression": text.relationTypes.expression,
            "fields.area": text.fields.area,
            "fields.register": text.fields.register,
            "fields.evidence": text.fields.evidence,
            "fields.example_bn": text.fields.example_bn,
            "fields.sense_id": text.fields.sense_id,
            "fields.form_id": text.fields.form_id,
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
            "admin.dashboard.reportsOpen": admin.dashboard.reportsOpen,
            "admin.dashboard.reportsWaiting": admin.dashboard.reportsWaiting,
            "admin.text.areas.privacy": admin.text.areas.privacy,
            "admin.text.areas.terms": admin.text.areas.terms,
            "footer.reports": footer.reports,
            "footer.privacy": footer.privacy,
            "footer.terms": footer.terms,
            "register.terms": register.terms,
            "nav.reports": nav.reports,
            "nav.reportsWaiting": nav.reportsWaiting,
            ...section("features", text.features),
            ...section("word.persons", word.persons),
            ...section("word.styles", word.styles),
            "word.baseForm": word.baseForm,
            "word.degree": word.degree,
            "word.gender": word.gender,
            "word.noForms": word.noForms,
            "word.otherForms": word.otherForms,
            "word.formStyle": word.formStyle,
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
            "verify.confirm": verify.confirm,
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
