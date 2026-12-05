import { createTransport } from "nodemailer";

export type MailMessage = { to: string; subject: string; text: string };
export type Mailer = (message: MailMessage) => Promise<void>;

const DEFAULT_FROM = "Shobdayon <no-reply@localhost>";

/**
 * SMTP when `SMTP_URL` is set (for example `smtps://user:pass@smtp.example.org:465`), otherwise
 * messages are printed to the log, which is how development works.
 */
export function createMailer(env: Record<string, string | undefined> = process.env): Mailer {
    const url = env["SMTP_URL"];
    const from = env["MAIL_FROM"] ?? DEFAULT_FROM;
    if (url === undefined || url === "") {
        return async (m) => {
            console.log(`[mail] to: ${m.to}\n[mail] subject: ${m.subject}\n${m.text}\n[mail] end`);
        };
    }
    const transport = createTransport(url);
    return async (m) => {
        await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text });
    };
}
