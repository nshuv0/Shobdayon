import node from "@astrojs/node";
import { defineConfig } from "astro/config";
import { loadSettings } from "../src/config/settings.ts";
import { MAX_REQUEST_BYTES } from "../src/limits/request-limits.ts";

// Server-rendered: every page reads the SQLite database named in the settings files on request.
// Runs under Bun, because the database driver is bun:sqlite.
const domain = loadSettings().site.domain;

export default defineConfig({
    output: "server",
    // The middleware refuses a request that says it is too big; this stops one that doesn't say.
    adapter: node({ mode: "standalone", bodySizeLimit: MAX_REQUEST_BYTES }),
    trailingSlash: "always",
    // Pages show live data (queues, restored words), so the router must not fetch them ahead of a click.
    prefetch: false,
    // Behind the reverse proxy the server sees plain http; trusting the forwarded host and protocol for
    // the site's own domain keeps the form origin check, Secure cookies and client IPs right.
    security: {
        allowedDomains: domain === null ? [] : [{ hostname: domain, protocol: "https" }],
    },
    vite: {
        server: { fs: { allow: [".."] } },
        // Small scripts would otherwise be written into the page, where the content security policy
        // (src/lib/security.ts) blocks them. Other files keep Vite's default.
        build: { assetsInlineLimit: (file) => (file.endsWith(".js") ? false : undefined) },
        ssr: { external: ["bun:sqlite"] },
    },
});
