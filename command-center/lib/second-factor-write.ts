/**
 * Migration 0289: with 0107's second-factor gate on, the database refuses a platform owner/admin's money, price, spend-control
 * and credential writes unless the session typed its authenticator code recently. Client-safe and pure apart from the one
 * read below, so the browser forms and the server routes read the refusal the same way.
 *
 * Two shapes reach the app. A database function raises `mfa_required` with SQLSTATE NS401 (0182's set_internal does the same).
 * A table write refused by a row level security policy says nothing of why: an INSERT is 42501, an UPDATE or DELETE simply
 * touches no row. For those the app asks `admin_aal_ok()` (0107) once, after the refusal, and only a `false` answer is read as
 * the second factor: an error or anything else keeps the write's own refusal, so a guess never turns into "enter your code".
 */

export const SECOND_FACTOR_SQLSTATE = "NS401";

/** A database function's refusal for want of a fresh second factor. */
export function isSecondFactorError(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === SECOND_FACTOR_SQLSTATE;
}

/** The smallest client either side has: only `rpc` is used. */
export type AalRpcClient = {
  rpc: (fn: "admin_aal_ok") => PromiseLike<{ data: unknown; error: unknown }>;
};

/**
 * After a table write was refused (42501) or touched no row: true only when the database says this session fails the gate.
 * Never throws; a failed read is "not known", which keeps the caller's own refusal.
 */
export async function refusedForSecondFactor(client: AalRpcClient): Promise<boolean> {
  try {
    const { data, error } = await client.rpc("admin_aal_ok");
    return !error && data === false;
  } catch {
    return false;
  }
}
