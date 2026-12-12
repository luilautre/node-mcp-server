import { getProtectedResourceMetadata } from "@/lib/oauth-metadata.js";

export const runtime = "nodejs";
export function GET(request) { return getProtectedResourceMetadata(request); }
