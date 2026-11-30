import { BRAIN_REQUEST_ID } from "@/lib/brain/request-id";
import type { ResearchStarter } from "@/lib/brain/research-starter";

const PREFIX = "nightshift.brain.research-draft.";
const MAX_TEXT = 4_000; // ai_chat_settings.max_input_chars (0199).
const MAX_ATTEMPT = MAX_TEXT * 6 + 128; // Allow JSON-escaped text and the request ID.

export type ResearchDraftScope = {
  userId: string;
  orgId: string;
  channelId: string;
  starter: ResearchStarter;
};

function key(scope: ResearchDraftScope) {
  return PREFIX + "v1." + JSON.stringify([scope.userId, scope.orgId, scope.channelId, scope.starter]);
}

/** An edited empty string is a draft too. Null means the template may be shown. */
export function readResearchDraft(scope: ResearchDraftScope): string | null {
  try {
    const store = window.sessionStorage;
    const id = key(scope);
    const text = store.getItem(id);
    if (text === null || text.length <= MAX_TEXT) return text;
    store.removeItem(id);
  } catch {
    // A blocked session store must never make the composer unavailable.
  }
  return null;
}

export function saveResearchDraft(scope: ResearchDraftScope, text: string): void {
  try {
    if (text.length <= MAX_TEXT) window.sessionStorage.setItem(key(scope), text);
  } catch {
    // The edit remains in the composer if storage is unavailable.
  }
}

export function readResearchSend(scope: ResearchDraftScope): { text: string; requestId: string } | null {
  try {
    const raw = window.sessionStorage.getItem(key(scope) + ".send");
    if (!raw || raw.length > MAX_ATTEMPT) return null;
    const saved = JSON.parse(raw) as { text?: unknown; requestId?: unknown } | null;
    if (typeof saved?.text === "string" && saved.text.length > 0 && saved.text.length <= MAX_TEXT
      && typeof saved.requestId === "string" && BRAIN_REQUEST_ID.test(saved.requestId)) {
      return { text: saved.text, requestId: saved.requestId };
    }
  } catch {
    // A blocked store or malformed entry cannot be recovered.
  }
  return null;
}

/** A refresh can lose the response even when the server accepted the first message. */
export function researchSendId(scope: ResearchDraftScope, text: string, nextId: () => string): string {
  const saved = readResearchSend(scope);
  if (saved?.text === text) return saved.requestId;
  const requestId = nextId();
  try {
    if (text.length <= MAX_TEXT) window.sessionStorage.setItem(key(scope) + ".send", JSON.stringify({ text, requestId }));
  } catch {
    // A send still works when storage is unavailable.
  }
  return requestId;
}

export function clearResearchDraft(scope: ResearchDraftScope): void {
  try {
    const store = window.sessionStorage;
    const id = key(scope);
    store.removeItem(id);
    store.removeItem(id + ".send");
  } catch {
    // Signing out or sending still works when storage is unavailable.
  }
}

export function clearAllResearchDrafts(): void {
  try {
    const store = window.sessionStorage;
    for (let i = store.length - 1; i >= 0; i--) {
      const id = store.key(i);
      if (id?.startsWith(PREFIX)) store.removeItem(id);
    }
  } catch {
    // Signing out still works when storage is unavailable.
  }
}
