import node from "@astrojs/node";
import { defineConfig } from "astro/config";

// Server-rendered: every page reads the SQLite database (../data/shobdayon.db or $SHOBDAYON_DB) on
// request. Runs under Bun, because the database driver is bun:sqlite.
export default defineConfig({
    output: "server",
    adapter: node({ mode: "standalone" }),
    trailingSlash: "always",
    vite: {
        server: { fs: { allow: [".."] } },
        ssr: { external: ["bun:sqlite"] },
    },
});
