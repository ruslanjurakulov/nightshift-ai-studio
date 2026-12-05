import type { SupabaseClient } from "@supabase/supabase-js";
import { parseEmailPrefs, type EmailPrefs } from "@/lib/email-prefs";

export type EmailSettings =
  | { available: false; readFailed?: true }
  | { available: true; prefs: EmailPrefs };

function unavailableEmailSettings(error: { code?: string; message?: string }): EmailSettings {
  const missing = error.code === "PGRST202" || error.code === "42883"
    || /could not find the function/i.test(error.message ?? "");
  return missing ? { available: false } : { available: false, readFailed: true };
}

/**
 * What the Settings page needs to draw the e-mail switches: shown only when the
 * database has migration 0103 AND the e-mail worker is reporting to it. A
 * deployment where nothing sends mail shows no switch (a control for a promise
 * nobody keeps). A failed read prompts a retry without guessing saved values.
 */
export async function readEmailSettings(supabase: SupabaseClient): Promise<EmailSettings> {
  try {
    const online = await supabase.rpc("email_worker_online");
    if (online.error) return unavailableEmailSettings(online.error);
    if (online.data === false) return { available: false };
    if (online.data !== true) return { available: false, readFailed: true };
    const got = await supabase.rpc("email_prefs_get");
    if (got.error) return unavailableEmailSettings(got.error);
    const prefs = parseEmailPrefs(got.data);
    return prefs ? { available: true, prefs } : { available: false, readFailed: true };
  } catch {
    return { available: false, readFailed: true };
  }
}
