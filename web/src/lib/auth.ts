import type { AstroGlobal } from "astro";
import { can, type Permission } from "../../../src/auth/permissions";
import { SESSION_DAYS } from "../../../src/auth/sessions";
import type { User } from "../../../src/auth/users";
import { settings } from "../../../src/config/settings";
import { RateLimiter } from "../../../src/limits/rate-limit";
import { createMailer, type Mailer } from "../../../src/mail/mail";

export const SESSION_COOKIE = "sid";

/** Shared by sign-in and password-reset requests: 10 attempts per 15 minutes per key. */
export const limiter = new RateLimiter(10, 15 * 60_000);
/** Registration: 10 accounts per hour per IP. */
export const registerLimiter = new RateLimiter(10, 60 * 60_000);

let mailer: Mailer | undefined;

export function getMailer(): Mailer {
    mailer ??= createMailer(settings().mail);
    return mailer;
}

/** Puts the session token in an HttpOnly cookie (Secure over HTTPS). */
export function setSessionCookie(astro: AstroGlobal, token: string): void {
    astro.cookies.set(SESSION_COOKIE, token, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: astro.url.protocol === "https:",
        maxAge: SESSION_DAYS * 86_400,
    });
}

export function clearSessionCookie(astro: AstroGlobal): void {
    astro.cookies.delete(SESSION_COOKIE, { path: "/" });
}

/** The site's own origin, for links in emails. */
export function baseUrl(astro: AstroGlobal): string {
    const domain = settings().site.domain;
    return domain ? `https://${domain}` : astro.url.origin;
}

/** The visitor's IP (Astro uses X-Forwarded-For only for an allowed domain, i.e. behind the proxy). */
export function clientIp(astro: Pick<AstroGlobal, "clientAddress">): string | null {
    try {
        return astro.clientAddress;
    } catch {
        return null;
    }
}

/** A same-site path to return to after signing in; anything else becomes "/". */
export function safeNext(value: string | null | undefined): string {
    return value?.startsWith("/") === true && !value.startsWith("//") ? value : "/";
}

/**
 * The signed-in user, or a response: a redirect to sign in when signed out, 403 when the role
 * lacks the permission. Pages return the response as is.
 */
export function requireUser(
    astro: Pick<AstroGlobal, "locals" | "url" | "redirect">,
    permission?: Permission,
): User | Response {
    const user = astro.locals.user;
    if (user === null) {
        const next = encodeURIComponent(astro.url.pathname + astro.url.search);
        return astro.redirect(`/login/?next=${next}`);
    }
    if (permission !== undefined && !can(user.role, permission)) {
        return new Response("Forbidden", { status: 403 });
    }
    return user;
}

/** A form field as a string ("" when missing or a file). */
export function field(form: FormData, name: string): string {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
}
