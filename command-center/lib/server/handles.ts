import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { HandleRead } from "@/lib/handles";

/** Read the current account's username. A failed read leaves its existence unknown. */
export async function readOwnHandle(): Promise<HandleRead> {
  try {
    const supabase = await createClient();
    if (!supabase) return { state: "unavailable" };
    const { data, error } = await supabase.from("user_handles").select("handle, created_at, changed_at").maybeSingle();
    if (error) {
      const missing = error.code === "42P01" || error.code === "PGRST205" || /could not find the table|does not exist/i.test(error.message ?? "");
      return { state: missing ? "unavailable" : "failed" };
    }
    if (data === null) return { state: "ready", row: null };
    if (typeof data?.handle !== "string" || typeof data.created_at !== "string" || typeof data.changed_at !== "string") {
      return { state: "failed" };
    }
    return { state: "ready", row: { handle: data.handle, created_at: data.created_at, changed_at: data.changed_at } };
  } catch {
    return { state: "failed" };
  }
}
