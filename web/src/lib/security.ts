/**
 * The layout's inline scripts, kept here because the content security policy allows them by hash.
 * This one runs before first paint, and again on every page change (the router swaps the <html>
 * attributes): "js" for the loading styles, "ready" once a page is in place, and the saved theme;
 * light until someone picks dark.
 */
export const ROOT_SCRIPT = `function setUpRoot() {
    const root = document.documentElement;
    root.classList.add("js");
    try {
        root.dataset.theme = localStorage.getItem("theme") === "dark" ? "dark" : "light";
    } catch {}
}
setUpRoot();
document.addEventListener("astro:after-swap", () => {
    setUpRoot();
    document.documentElement.classList.add("ready");
});`;

/** The whole page has arrived: show it (see "Loading" in base.css). */
export const READY_SCRIPT = `document.documentElement.classList.add("ready");`;

// Styles may be inline: Astro, the page router and the rich text editor all write some.
const POLICY = [
    "default-src 'self'",
    `script-src 'self' ${hash(ROOT_SCRIPT)} ${hash(READY_SCRIPT)}`,
    "style-src 'self' 'unsafe-inline'",
    // The build writes small images and fonts into the CSS.
    "img-src 'self' data:",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
].join("; ");

/**
 * Adds the security headers to a response: only this site's scripts run, no other site can frame
 * the page, and other sites learn only the domain a link came from. Files under `/media/` bring a
 * stricter policy, which stays.
 */
export function secure(response: Response): Response {
    const { headers } = response;
    headers.set("x-content-type-options", "nosniff");
    headers.set("referrer-policy", "strict-origin-when-cross-origin");
    if (!headers.has("content-security-policy")) headers.set("content-security-policy", POLICY);
    return response;
}

/** A same-site path to return to after signing in; anything else becomes "/". */
export function safeNext(value: string | null | undefined): string {
    if (value?.startsWith("/") !== true) return "/";
    // Browsers read "/\\" as "//" and drop tabs, so ask the parser where the path leads.
    const here = "http://here.invalid";
    return URL.parse(value, here)?.origin === here ? value : "/";
}

function hash(script: string): string {
    return `'sha256-${new Bun.CryptoHasher("sha256").update(script).digest("base64")}'`;
}
