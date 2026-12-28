import type { APIRoute } from "astro";
import { db } from "../../lib/db";
import { searchResponse } from "../../lib/search";

/** Opt into grouped results with v=2. Database errors propagate as HTTP failures. */
export const GET: APIRoute = ({ url }) => Response.json(searchResponse(db(), url.searchParams));
