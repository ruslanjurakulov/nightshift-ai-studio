import { newIdempotencyKey } from "@/lib/creative/studio";

/** A lost create response may already have placed a hold. Replay its key, including after a tab reload. */
export async function pendingSegmentPress(input: string, pending: Map<string, string>) {
  let storageKey: string | null = null;
  let key = pending.get(input);
  try {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
    storageKey = "nightshift:pending-video-edit:" + Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
    key ??= sessionStorage.getItem(storageKey) ?? undefined;
  } catch { /* In restricted storage the mounted editor still remembers the press. */ }
  key ??= newIdempotencyKey();
  pending.set(input, key);
  try { if (storageKey) sessionStorage.setItem(storageKey, key); } catch { /* The in-memory key is available. */ }
  return { key, clear() {
    pending.delete(input);
    try { if (storageKey) sessionStorage.removeItem(storageKey); } catch { /* Storage may be disabled. */ }
  } };
}
