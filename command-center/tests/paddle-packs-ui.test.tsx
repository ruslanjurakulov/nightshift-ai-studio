// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BuyCredits } from "@/components/credits/BuyCredits";
import { dictionaries } from "@/lib/i18n";
import { I18nProvider } from "@/lib/i18n/context";
import { ensurePaddle, type PaddleEventData, type PaddleJs } from "@/lib/paddle-client";
import type { PaddleConfig } from "@/lib/paddle";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (section: string) => `/my-channel${section}` }));
vi.mock("@/lib/paddle-client", () => ({ ensurePaddle: vi.fn(), previewPrices: vi.fn().mockResolvedValue({}) }));

const config: PaddleConfig = {
  environment: "sandbox",
  clientToken: "test_fixturetokenonly",
  packs: [
    { id: "starter", priceId: "pri_localfixturestarter", credits: 1000 },
    { id: "creator", priceId: "pri_localfixturecreator", credits: 5000 },
  ],
};
const t = dictionaries.en;
const open = vi.fn();
let onEvent: ((event: PaddleEventData) => void) | undefined;
const paddle: PaddleJs = {
  Environment: { set: vi.fn() },
  Initialize: vi.fn(),
  Update: ({ eventCallback }) => { onEvent = eventCallback; },
  Checkout: { open },
};

function renderPacks() {
  return render(
    <I18nProvider locale="en">
      <BuyCredits config={config} orgId="org-1" userId={null} email={null} balance={0} />
    </I18nProvider>,
  );
}

describe("Paddle credit pack actions", () => {
  beforeEach(() => {
    document.documentElement.setAttribute("data-theme", "dark");
    onEvent = undefined;
    open.mockReset();
    vi.mocked(ensurePaddle).mockReset().mockResolvedValue(paddle);
  });

  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute("data-theme");
    vi.useRealTimers();
  });

  it("keeps the selected control focused, blocks another open, and links feedback to that pack", async () => {
    renderPacks();
    const [starter, creator] = screen.getAllByRole<HTMLButtonElement>("button", { name: t.creditsPage.buy });
    creator.focus();
    await act(async () => { fireEvent.click(creator); });
    expect(creator.getAttribute("aria-busy")).toBe("true");
    expect(creator.disabled).toBe(false);
    expect(document.activeElement).toBe(creator);
    expect(starter.textContent).toBe(t.creditsPage.buy);
    fireEvent.click(starter);
    expect(open).toHaveBeenCalledTimes(1);

    act(() => onEvent?.({ name: "checkout.loaded" }));
    expect(creator.getAttribute("aria-busy")).toBeNull();
    expect(creator.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(creator);
    expect(open).toHaveBeenCalledTimes(1);

    act(() => onEvent?.({ name: "checkout.error" }));
    act(() => onEvent?.({ name: "checkout.closed" }));
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(t.addCredits.checkoutIssue);
    expect(alert.closest("li")).toBe(creator.closest("li"));
    expect(creator.getAttribute("aria-describedby")).toBe(alert.id);
    expect(starter.getAttribute("aria-describedby")).toBeNull();
    expect(document.activeElement).toBe(creator);
    await act(async () => { fireEvent.click(starter); });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it("allows a retry when the SDK times out and discards the late SDK result", async () => {
    vi.useFakeTimers();
    renderPacks();
    const [starter] = screen.getAllByRole("button", { name: t.creditsPage.buy });
    let resolveSdk!: (value: PaddleJs) => void;
    vi.mocked(ensurePaddle).mockReturnValueOnce(new Promise((resolve) => { resolveSdk = resolve; }));
    starter.focus();
    await act(async () => { fireEvent.click(starter); });
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(t.addCredits.checkoutFailed);
    expect(starter.getAttribute("aria-describedby")).toBe(alert.id);
    expect(starter.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(starter);
    await act(async () => { fireEvent.click(starter); });
    expect(open).toHaveBeenCalledTimes(1);
    await act(async () => { resolveSdk(paddle); });
    expect(open).toHaveBeenCalledTimes(1);
    act(() => onEvent?.({ name: "checkout.completed" }));
    act(() => onEvent?.({ name: "checkout.closed" }));
    expect(screen.getByRole("status").textContent).toBe(t.creditsPage.packPaid);
  });
});
