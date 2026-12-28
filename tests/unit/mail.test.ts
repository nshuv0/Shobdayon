import { expect, test } from "bun:test";
import { openDatabase } from "../../src/db/open";
import { localizations } from "../../src/db/schema";
import { accountEmail, smtpOptions } from "../../src/mail/mail";
import type { TextFn } from "../../src/text/i18n";
import { loadSiteText } from "../../web/src/lib/text-defaults";

const mail = { smtpUrl: null, from: "Shobdayon <no-reply@example.org>" };

test("development and test environments cannot pick up production credentials", () => {
    for (const env of ["Development", "Testing", "Preview"]) {
        const config = smtpOptions(mail, env, "unused-key");
        expect(config).toMatchObject({
            host: "127.0.0.1",
            port: 1025,
            secure: false,
            ignoreTLS: true,
        });
        expect(config).not.toHaveProperty("auth");
    }
});

test("production authenticates to Resend over implicit TLS", () => {
    expect(smtpOptions(mail, "Production", "test-key")).toMatchObject({
        host: "smtp.resend.com",
        port: 465,
        secure: true,
        auth: { user: "resend", pass: "test-key" },
    });
});

test("missing production settings never fall back to local delivery", () => {
    expect(() => smtpOptions(mail, "production", " ")).toThrow("RESEND_API_KEY");
    expect(() =>
        smtpOptions({ ...mail, from: "Shobdayon <no-reply@localhost>" }, "Production", "test-key"),
    ).toThrow("mail.from");
});

test("an existing SMTP URL takes priority", () => {
    const smtpUrl = "smtp://mailpit:1025";
    expect(smtpOptions({ ...mail, smtpUrl }, "Production", undefined)).toBe(smtpUrl);
});

test("both languages include a safe action button, fallback link and correct expiry", () => {
    const db = openDatabase(":memory:");
    const store = loadSiteText(db);
    for (const lang of ["bn", "en"] as const) {
        const t: TextFn = (key, params) => store.get(lang, key, params);
        for (const purpose of ["verify", "reset"] as const) {
            const url = `https://example.org/${purpose}/?token=sample`;
            const msg = accountEmail(
                purpose,
                t,
                { username: "<Alice>", email: "alice@example.org" },
                url,
            );
            expect(msg.text).toContain(url);
            expect(msg.text).toContain("<Alice>");
            expect(msg.text).toContain(
                purpose === "verify"
                    ? lang === "bn"
                        ? "২৪ ঘণ্টা"
                        : "24 hours"
                    : lang === "bn"
                      ? "১ ঘণ্টা"
                      : "1 hour",
            );
            expect(msg.html).toContain(`href="${url}"`);
            expect(msg.html).toContain(t(`mail.${purpose}.action`));
            expect(msg.html).toContain("&lt;Alice&gt;");
            expect(msg.html).not.toContain("<Alice>");
        }
    }
    db.$client.close();
});

test("loading site text preserves both original and customized email templates", () => {
    const db = openDatabase(":memory:");
    const key = "mail.verify.body";
    const old =
        "{username},\n\nTo verify your email address, open this link (valid for 24 hours):\n\n{link}\n\nIf you did not create a Shobdayon account, ignore this email.\n";
    const updated_at = new Date().toISOString();
    db.insert(localizations)
        .values([
            { lang: "en", key, text: old, updated_at },
            { lang: "bn", key, text: "Custom {link}", updated_at },
        ])
        .run();
    const store = loadSiteText(db);
    expect(store.get("en", key)).toBe(old);
    expect(store.get("bn", key)).toBe("Custom {link}");
    const reloaded = loadSiteText(db);
    expect(reloaded.get("en", key)).toBe(old);
    expect(reloaded.get("bn", key)).toBe("Custom {link}");
    db.$client.close();
});
