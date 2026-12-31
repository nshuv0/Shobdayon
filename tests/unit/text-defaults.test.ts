import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import en from "../../locales/en.json";
import { openDatabase } from "../../src/db/open";
import { localizations } from "../../src/db/schema";
import { loadSiteText } from "../../web/src/lib/text-defaults";

test("an older database gets the texts of newer pages, in both languages", () => {
    const db = openDatabase(":memory:");
    const store = loadSiteText(db);
    for (const lang of ["bn", "en"] as const) {
        for (const key of [
            "reports.title",
            "reports.facts.status",
            "reports.types.missing",
            "reports.hints.idea",
            "reports.reasons.not_needed",
            "reports.problem.url",
            "nav.reports",
            "admin.dashboard.reportsOpen",
            "admin.dashboard.reportsWaiting",
            "admin.text.areas.reports",
            "footer.reports",
            "footer.privacy",
            "footer.terms",
            "privacy.heading",
            "terms.heading",
            "register.terms",
            "admin.text.areas.privacy",
            "admin.text.areas.terms",
            "nav.reportsWaiting",
            "word.report",
            "word.openReports",
            "word.baseForm",
            "word.noForms",
            "word.persons.polite",
            "word.styles.sadhu",
            "features.perfective",
            "review.quick.approve",
            "editor.guide.variant",
            "formTypes.construction",
            "relationTypes.expression",
            "fields.evidence",
        ]) {
            expect(store.has(lang, key) ? "" : `${lang} ${key}`).toBe("");
        }
    }
    expect(store.get("en", "reports.title")).toBe(en.reports.title);
    db.$client.close();
});

test("texts a maintainer edited stay", () => {
    const db = openDatabase(":memory:");
    loadSiteText(db);
    db.update(localizations)
        .set({ text: "Issues" })
        .where(eq(localizations.key, "reports.title"))
        .run();
    expect(loadSiteText(db).get("en", "reports.title")).toBe("Issues");
    db.$client.close();
});
