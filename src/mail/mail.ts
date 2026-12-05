import { createTransport } from "nodemailer";
import type { Settings } from "../config/settings";

export type MailMessage = { to: string; subject: string; text: string };
export type Mailer = (message: MailMessage) => Promise<void>;

/**
 * SMTP when `mail.smtpUrl` is set (for example `smtps://user:pass@smtp.example.org:465`),
 * otherwise messages are printed to the log, which is how development works.
 */
export function createMailer(mail: Settings["mail"]): Mailer {
    const url = mail.smtpUrl;
    const from = mail.from;
    if (url === null) {
        return async (m) => {
            console.log(`[mail] to: ${m.to}\n[mail] subject: ${m.subject}\n${m.text}\n[mail] end`);
        };
    }
    const transport = createTransport(url);
    return async (m) => {
        await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text });
    };
}
