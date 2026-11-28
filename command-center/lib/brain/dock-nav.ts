export const REOPEN_STUDIO_AI = "ns-studio-ai-reopen";

/** Only a collapsed dock renders this control. A normal navigation still opens Studio from any other page. */
export function reopenCollapsedStudioAi(event: { preventDefault: () => void }) {
  const reopen = document.getElementById(REOPEN_STUDIO_AI);
  if (reopen instanceof HTMLButtonElement) {
    event.preventDefault();
    reopen.click();
  }
}
