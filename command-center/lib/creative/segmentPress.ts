import { newIdempotencyKey } from "@/lib/creative/studio";

export function segmentPressInput(org: string, model: string, params: Record<string, unknown>, credits: number) {
  return JSON.stringify([org, model, params, credits]);
}

/** Look up the outstanding press without creating one just because a quote is visible. */
export async function readSegmentPress(input: string, pending: Map<string, string>) {
  let storageKey: string | null = null;
  try {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
    storageKey = "nightshift:pending-video-edit:" + Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
    return { storageKey, key: pending.get(input) ?? sessionStorage.getItem(storageKey) };
  } catch {
    return { storageKey, key: pending.get(input) };
  }
}

/** A lost create response may already have placed a hold. Replay its key, including after a tab reload. */
export async function pendingSegmentPress(input: string, pending: Map<string, string>) {
  const saved = await readSegmentPress(input, pending);
  const key = saved.key ?? newIdempotencyKey();
  const { storageKey } = saved;
  pending.set(input, key);
  try { if (storageKey) sessionStorage.setItem(storageKey, key); } catch { /* The in-memory key is available. */ }
  return { key, clear() {
    if (pending.get(input) === key) pending.delete(input);
    try {
      if (storageKey && sessionStorage.getItem(storageKey) === key) sessionStorage.removeItem(storageKey);
    } catch { /* Storage may be disabled. */ }
  } };
}
