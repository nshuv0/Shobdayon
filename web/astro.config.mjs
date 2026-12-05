import node from "@astrojs/node";
import { defineConfig } from "astro/config";

// Server-rendered: every page reads the SQLite database (../data/shobdayon.db or $SHOBDAYON_DB) on
// request. Runs under Bun, because the database driver is bun:sqlite.
export default defineConfig({
    output: "server",
    adapter: node({ mode: "standalone" }),
    trailingSlash: "always",
    // Behind Caddy the server sees http://web:4321; trusting the forwarded host and protocol for
    // the site's own domain keeps the form origin check, Secure cookies and client IPs right.
    security: {
        allowedDomains:
            process.env["SHOBDAYON_DOMAIN"] === undefined
                ? []
                : [{ hostname: process.env["SHOBDAYON_DOMAIN"], protocol: "https" }],
    },
    vite: {
        server: { fs: { allow: [".."] } },
        ssr: { external: ["bun:sqlite"] },
    },
});
