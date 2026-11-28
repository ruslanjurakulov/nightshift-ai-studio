// @vitest-environment jsdom
/**
 * Pixel M4 (0244 review): the Assemble panel's status line is in the page before its first message, so a screen reader announces
 * that message; and after a refused start the key takes focus back from the panel (which held it while the key was disabled), so a
 * keyboard user is not left on a container with nothing to press.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AssemblePanel } from "../components/studio-timeline/AssemblePanel";
import { studioTimelineEn as c } from "../lib/i18n/studio-timeline/en";

vi.mock("@/lib/i18n/context", async () => {
  const { en } = await import("../lib/i18n/en");
  const { fmt } = await import("../lib/i18n");
  return { useI18n: () => ({ t: en, fmt }) };
});
vi.mock("next/link", () => ({ default: () => null }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => p }));
vi.mock("@/lib/credits-live", () => ({ refreshCredits: vi.fn() }));
const quote = { priced: true, total: 16, quote_id: `fq-3-${"b".repeat(32)}`, startable: true, may_start: true, blocked_by: [], refusals: [], assembly_minutes: 8, available: 100, exempt: false };
let release: ((r: Response) => void) | null;
beforeEach(() => {
  release = null;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/films/synthetic/quote") return new Response(JSON.stringify({ quote }));
    if (url === "/api/films/synthetic/start") return new Promise<Response>((r) => { release = r; });
    throw new Error("Unexpected request in local mock");
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const mount = () => {
  render(<AssemblePanel filmId="synthetic" orgId="synthetic-org" version={3} editable status="draft" onStarted={vi.fn()} />);
  return screen.getByTestId("assemble-key") as HTMLButtonElement;
};

it("the status line is in the page, empty, before anything is said", () => {
  mount();
  const note = screen.getByTestId("assemble-note");
  expect(note.getAttribute("role")).toBe("status");
  expect(note.textContent).toBe("");
});

it("after a refused start the key takes focus back from the panel", async () => {
  const key = mount();
  key.focus();
  fireEvent.click(key);
  await waitFor(() => expect(screen.getByTestId("assemble-amount").textContent).toMatch(/^16 cr(?:edits)?$/));
  fireEvent.click(key);
  fireEvent.click(await screen.findByTestId("assemble-confirm-key"));
  // Starting: the key is disabled, so the panel holds focus.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("assemble")));
  release!(new Response(JSON.stringify({ start: { ok: false, reason: "reference_missing" } })));
  await waitFor(() => expect(screen.getByTestId("assemble-note").textContent).toBe(c.startFailed.reference_missing));
  await waitFor(() => expect(document.activeElement).toBe(key));
});
