import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Whether the database's own second-factor gate (0107's admin_aal_ok(), applied to the legacy admin writes by 0271) is what
 * refused this session. Row-level security answers a refused write with a bare 42501 or with zero rows, which reads the same
 * as "not an administrator"; the remedy is opposite (type the authenticator code again, not ask someone else), so the route
 * asks the gate itself. Only a clear `false` counts: an error or an older database without the function is not called an
 * MFA refusal, and the caller keeps its plain answer.
 */
export async function databaseMfaRefuses(supabase: SupabaseClient): Promise<boolean> {
  try {
    const { data, error } = await supabase.rpc("admin_aal_ok");
    return !error && data === false;
  } catch {
    return false;
  }
}
