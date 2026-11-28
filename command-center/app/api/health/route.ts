import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/config";

export const dynamic = "force-dynamic";

function configured() {
  if (!SUPABASE_ANON_KEY.trim()) return false;
  try {
    const url = new URL(SUPABASE_URL);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Local readiness for the web container. The response carries no configuration details. */
export function GET() {
  return new Response(null, {
    status: configured() ? 204 : 503,
    headers: { "cache-control": "no-store" },
  });
}
