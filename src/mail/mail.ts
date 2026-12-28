import { createTransport } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import type { Settings } from "../config/settings";
import { logger } from "../logging/logger";
import type { TextFn } from "../text/i18n";

export type MailMessage = {
    purpose: "verify" | "reset";
    to: string;
    subject: string;
    text: string;
    html?: string;
};
export type Mailer = (message: MailMessage) => Promise<void>;

/** Explicit SMTP settings take priority. Only Production may use the Resend credential. */
export function smtpOptions(
    mail: Settings["mail"],
    environment: string,
    apiKey: string | undefined,
): string | SMTPTransport.Options {
    if (mail.smtpUrl !== null) return mail.smtpUrl;
    const timeouts = { connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 15000 };
    if (environment.toLowerCase() !== "production") {
        return { ...timeouts, host: "127.0.0.1", port: 1025, secure: false, ignoreTLS: true };
    }
    if (!apiKey?.trim()) throw new Error("Set RESEND_API_KEY for production mail.");
    if (/@localhost>?$/iu.test(mail.from.trim())) {
        throw new Error("Set mail.from to an address on your verified Resend domain.");
    }
    return {
        ...timeouts,
        host: "smtp.resend.com",
        port: 465,
        secure: true,
        auth: { user: "resend", pass: apiKey.trim() },
    };
}

/** Lazily create one transport per site. Never log account tokens or raw SMTP errors. */
export function createMailer(mail: Settings["mail"]): Mailer {
    const environment = process.env["SHOBDAYON_ENV"] ?? "Development";
    const key = process.env["RESEND_API_KEY"];
    const provider =
        mail.smtpUrl !== null
            ? "smtp"
            : environment.toLowerCase() === "production"
              ? "resend"
              : "mailpit";
    try {
        const transport = createTransport(smtpOptions(mail, environment, key));
        return async (message) => {
            const start = performance.now();
            const purpose = message.purpose;
            try {
                await transport.sendMail({
                    from: mail.from,
                    to: { name: "", address: message.to },
                    subject: message.subject,
                    text: message.text,
                    html: message.html,
                });
            } catch (error) {
                logger.write(
                    "error",
                    {
                        event: "mail.failed",
                        provider,
                        purpose,
                        durationMs: Math.round(performance.now() - start),
                    },
                    error,
                );
                throw new Error("Mail delivery failed");
            }
            logger.write("info", {
                event: "mail.accepted",
                provider,
                purpose,
                durationMs: Math.round(performance.now() - start),
            });
        };
    } catch (error) {
        const reason =
            provider !== "resend"
                ? "invalid_transport"
                : !key?.trim()
                  ? "missing_key"
                  : "missing_sender";
        logger.write("error", { event: "mail.configuration", provider, reason }, error);
        return async () => {
            throw new Error("Mail is not configured");
        };
    }
}

/** Render the same editable paragraphs as plain text and HTML. Only our own link becomes a button. */
export function accountEmail(
    purpose: "verify" | "reset",
    t: TextFn,
    user: { username: string; email: string },
    link: string,
): MailMessage {
    const subject = t(`mail.${purpose}.subject`);
    const text = t(`mail.${purpose}.body`, { username: user.username, link });
    const action = Bun.escapeHTML(t(`mail.${purpose}.action`));
    const url = Bun.escapeHTML(link);
    const paragraphs = text
        .trim()
        .split(/\r?\n\s*\n/u)
        .map((part) => {
            if (part.trim() === link && /^https?:\/\//u.test(link)) {
                return `<p style="margin:24px 0"><a href="${url}" style="display:inline-block;background:#b3261e;color:#fff;border-radius:6px;padding:12px 22px;text-decoration:none;font-weight:600">${action}</a></p>
            <p style="font-size:13px;line-height:1.6;overflow-wrap:anywhere;word-break:break-all"><a href="${url}" style="color:#755048">${url}</a></p>`;
            }
            return `<p style="margin:0 0 16px">${Bun.escapeHTML(part).replace(/\r?\n/gu, "<br>")}</p>`;
        })
        .join("");
    const html = `<!doctype html><html><body style="margin:0;background:#f6efe8;padding:24px 12px">
    <div style="max-width:520px;margin:auto;padding:28px;background:#fffdfb;border-top:3px solid #b3261e;color:#2b1f1c;font:16px/1.65 Arial,sans-serif">
    <div style="font:bold 24px/1.5 Georgia,serif;color:#b3261e;margin-bottom:24px">${Bun.escapeHTML(t("site.wordmark"))}</div>
    ${paragraphs}</div></body></html>`;
    return { purpose, to: user.email, subject, text, html };
}
