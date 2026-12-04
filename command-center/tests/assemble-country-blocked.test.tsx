// @vitest-environment jsdom
/**
 * Probe, 0266 (FAILS at 570b8ee2c, a finding, not a regression of an earlier fix): after start_film answers country_blocked, the
 * Timeline's Assemble panel forgets the quote and its key reads "Get the price", so a press asks for a new price, the confirmation
 * opens, and the start is refused country_blocked again: a loop with no way forward, that spends a quote and a start from the
 * person's hourly rate each time. The project's models were chosen when the film was planned, so a new price never helps
 * (START_REMEDIES.country_blocked is "none", and FilmCreateButton offers only the support link, Pixel H1). Expected: the panel's
 * key does not re-quote after country_blocked (disabled, or the support link as the way forward), as FilmCreateButton does.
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

const quote = { priced: true, total: 16, quote_id: `fq-3-${"b".repeat(32)}`, startable: true, may_start: true, blocked_by: [], refusals: [],
  assembly_minutes: 8, available: 100, exempt: false };
let quotes = 0;
let starts = 0;
beforeEach(() => {
  quotes = 0;
  starts = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/films/synthetic/quote") {
      quotes += 1;
      return new Response(JSON.stringify({ quote }));
    }
    if (url === "/api/films/synthetic/start") {
      starts += 1;
      return new Response(JSON.stringify({ start: { ok: false, reason: "country_blocked" } }));
    }
    throw new Error("Unexpected request in local mock");
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("after country_blocked the Assemble key asks for no new price", async () => {
  render(<AssemblePanel filmId="synthetic" orgId="synthetic-org" version={3} editable status="draft" onStarted={vi.fn()} />);
  const key = screen.getByTestId("assemble-key") as HTMLButtonElement;
  fireEvent.click(key);
  await waitFor(() => expect(screen.getByTestId("assemble-amount").textContent).toMatch(/16/));
  fireEvent.click(key);
  fireEvent.click(await screen.findByTestId("assemble-confirm-key"));
  // The note's sentence, without the support and Nightshift AI links that now follow it.
  await waitFor(() => expect(screen.getByTestId("assemble-note-text").textContent).toBe(c.startFailed.country_blocked));
  const before = quotes;
  fireEvent.click(key);
  await new Promise((r) => setTimeout(r, 20));
  expect(quotes).toBe(before);
  expect(starts).toBe(1);
});
