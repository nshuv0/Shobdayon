import type { APIRoute } from "astro";
import { EXPORT_ENTRIES } from "../../../../src/store/exports";
import { exportedFile } from "../../lib/download";

export const GET: APIRoute = () =>
    exportedFile(EXPORT_ENTRIES, "application/x-ndjson; charset=utf-8");
