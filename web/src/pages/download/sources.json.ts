import type { APIRoute } from "astro";
import { EXPORT_SOURCES } from "../../../../src/store/exports";
import { exportedFile } from "../../lib/download";

export const GET: APIRoute = () => exportedFile(EXPORT_SOURCES, "application/json; charset=utf-8");
