import type { ResearchStarter } from "@/lib/brain/research-starter";

const PREFIX = "nightshift.brain.research-draft.";
const MAX_TEXT = 4_000; // ai_chat_settings.max_input_chars (0199).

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

export function clearResearchDraft(scope: ResearchDraftScope): void {
  try {
    window.sessionStorage.removeItem(key(scope));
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
