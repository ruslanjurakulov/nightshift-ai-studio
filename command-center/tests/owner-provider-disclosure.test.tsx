// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { OwnerProviderDisclosure } from "@/components/owner-console/OwnerProviderDisclosure";

afterEach(cleanup);

function openProviderList() {
  render(<>
    <OwnerProviderDisclosure label="Choose a provider">
      <li><a href="?provider=minimax#provider-monitor">MiniMax</a></li>
    </OwnerProviderDisclosure>
    <button type="button">Next provider</button>
  </>);
  const summary = screen.getByText("Choose a provider");
  const details = summary.closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  return { summary, details, link: screen.getByRole("link", { name: "MiniMax" }) };
}

describe("provider disclosure dismissal", () => {
  it("returns focus from a provider to the summary on Escape", () => {
    const { summary, details, link } = openProviderList();
    link.focus();
    fireEvent.keyDown(link, { key: "Escape" });
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  it("closes on an outside pointer down without taking the new focus", () => {
    const { details } = openProviderList();
    const next = screen.getByRole("button", { name: "Next provider" });
    fireEvent.pointerDown(next);
    next.focus();
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(next);
  });
});
