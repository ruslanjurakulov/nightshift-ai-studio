export const REOPEN_STUDIO_AI = "ns-studio-ai-reopen";
export const STUDIO_SPLIT = "studio-split";

/** Return to a hidden conversation in this Studio. Elsewhere the link keeps its ordinary destination. */
export function revealHiddenStudioAi(event: { preventDefault: () => void }) {
  const reopen = document.getElementById(REOPEN_STUDIO_AI);
  if (reopen instanceof HTMLButtonElement) {
    event.preventDefault();
    reopen.click();
    return;
  }
  const chat = document.getElementById(`${STUDIO_SPLIT}-tab-chat`);
  if (chat instanceof HTMLButtonElement && chat.getAttribute("aria-selected") === "false") {
    event.preventDefault();
    chat.focus();
    chat.click();
  }
}
