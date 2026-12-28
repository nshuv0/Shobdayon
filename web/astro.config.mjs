import node from "@astrojs/node";
import { defineConfig, fontProviders } from "astro/config";
import { loadSettings } from "../src/config/settings.ts";

// Server-rendered: every page reads the SQLite database named in the settings files on request.
// Runs under Bun, because the database driver is bun:sqlite.
const domain = loadSettings().site.domain;

export default defineConfig({
    output: "server",
    fonts: [
        {
            provider: fontProviders.fontshare(),
            name: "General Sans",
            cssVariable: "--general-sans",
            weights: [600],
            styles: ["normal"],
            formats: ["woff2"],
            fallbacks: [],
        },
    ],
    adapter: node({ mode: "standalone" }),
    trailingSlash: "always",
    // Pages show live data (queues, restored words), so the router must not fetch them ahead of a click.
    prefetch: false,
    // Behind Caddy the server sees http://web:4321; trusting the forwarded host and protocol for
    // the site's own domain keeps the form origin check, Secure cookies and client IPs right.
    security: {
        allowedDomains: domain === null ? [] : [{ hostname: domain, protocol: "https" }],
    },
    vite: {
        server: { fs: { allow: [".."] } },
        ssr: { external: ["bun:sqlite"] },
    },
});
