// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorState } from "@/components/ReadError";
import { Panel } from "@/components/ui";
import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

function RecoveryPage({ failed }: { failed: boolean }) {
  return (
    <I18nProvider locale="en">
      <main id="main" tabIndex={-1}>
        <button type="button">Other action</button>
        <Panel title="Recent audit trail" titleFocusId="recovered-section">
          {failed ? <ErrorState retryFocusId="recovered-section" /> : <p>Recovered audit data</p>}
        </Panel>
      </main>
    </I18nProvider>
  );
}

afterEach(() => {
  cleanup();
  refresh.mockReset();
});

describe("server read error recovery focus", () => {
  it("returns focus to the recovered section after removing a focused retry", async () => {
    const { rerender } = render(<RecoveryPage failed />);
    refresh.mockImplementation(() => rerender(<RecoveryPage failed={false} />));

    const retry = screen.getByRole("button", { name: en.common.retry });
    retry.focus();
    fireEvent.click(retry);

    const heading = screen.getByRole("heading", { name: "Recent audit trail" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("preserves focus moved to another action before recovery", async () => {
    const { rerender } = render(<RecoveryPage failed />);
    const other = screen.getByRole("button", { name: "Other action" });
    refresh.mockImplementation(() => {
      other.focus();
      rerender(<RecoveryPage failed={false} />);
    });

    const retry = screen.getByRole("button", { name: en.common.retry });
    retry.focus();
    fireEvent.click(retry);

    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(document.activeElement).toBe(other);
  });
});
