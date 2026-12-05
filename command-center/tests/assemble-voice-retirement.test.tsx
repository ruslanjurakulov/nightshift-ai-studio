// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { AssemblePanel } from "../components/studio-timeline/AssemblePanel";
import { studioTimelineEn as c } from "../lib/i18n/studio-timeline/en";
import { filmStudioEn as fs } from "../lib/i18n/film-studio/en";
import { fmt } from "../lib/i18n";
import type { FilmVoice } from "../lib/films";

vi.mock("@/lib/i18n/context", async () => {
  const { en } = await import("../lib/i18n/en");
  const { fmt } = await import("../lib/i18n");
  return { useI18n: () => ({ t: en, fmt, locale: "en" }) };
});
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/night-owl${p}` }));
vi.mock("@/lib/credits-live", () => ({ refreshCredits: vi.fn() }));

const ROGER: FilmVoice = { source: "creative_tts", model: "eleven_v3", voice_id: "CwhRBWXzGAHq8TQ4Fs17" };
const OWN: FilmVoice = { source: "creative_tts", model: "eleven_v3", voice_id: "pNInz6obpgDQGcFmaJgB" };
const quote = { priced: true, total: 16, quote_id: `fq-3-${"b".repeat(32)}`, startable: true, may_start: true, blocked_by: [], refusals: [], assembly_minutes: 8, available: 100, exempt: false };
const SETTINGS = "/night-owl/create/projects/film-1?panel=models";
let quoteAnswer: () => Response;
let startAnswer: () => Response;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  quoteAnswer = () => new Response(JSON.stringify({ quote }));
  startAnswer = () => new Response(JSON.stringify({ start: { ok: true, replayed: false } }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/films/film-1/quote") return quoteAnswer();
    if (url === "/api/films/film-1/start") return startAnswer();
    throw new Error("Unexpected request in local mock");
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const mount = (voice: FilmVoice | null) => {
  render(<AssemblePanel filmId="film-1" orgId="org" version={3} editable status="draft" voice={voice} onStarted={() => {}} />);
  return screen.getByTestId("assemble-key") as HTMLButtonElement;
};

it("names a leaving speaker before any press, with the way to the project's speaker, and still prices", async () => {
  vi.setSystemTime(new Date("2026-12-31T23:59:59Z"));
  const key = mount(ROGER);
  expect(screen.getByTestId("assemble-note").textContent).toContain(fmt(fs.models.speakerLeaving, { name: "Roger" }));
  expect(screen.getByTestId("assemble-speaker-fix").getAttribute("href")).toBe(SETTINGS);
  expect(key.disabled).toBe(false);
  fireEvent.click(key);
  await waitFor(() => expect(screen.getByTestId("assemble-amount").textContent).toMatch(/16/));
});

it("after the cut-off a retired speaker turns the key off and says why before any request", () => {
  vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
  const key = mount(ROGER);
  expect(key.disabled).toBe(true);
  expect(screen.getByTestId("assemble-note").textContent).toContain(fmt(fs.models.speakerRetired, { name: "Roger" }));
  expect(screen.getByTestId("assemble-speaker-fix").getAttribute("href")).toBe(SETTINGS);
  fireEvent.click(key);
  expect(fetch).not.toHaveBeenCalled();
});

it("a speaker with no retirement says nothing about it", () => {
  vi.setSystemTime(new Date("2027-01-02T09:00:00Z"));
  mount(OWN);
  expect(screen.queryByTestId("assemble-note")).toBeNull();
  expect(screen.queryByTestId("assemble-speaker-fix")).toBeNull();
});

it("a quote refused with voice_retired says the speaker's own words and links to the fix, not 'price could not be read'", async () => {
  // The server's clock is the judge: the browser still thinks it is 31 Dec, the route already refuses.
  vi.setSystemTime(new Date("2026-12-31T23:59:59Z"));
  quoteAnswer = () => new Response(JSON.stringify({ error: "voice_retired" }), { status: 400 });
  fireEvent.click(mount(OWN));
  await waitFor(() => expect(screen.getByTestId("assemble-note").textContent).toContain(c.create.errors.voice_retired));
  expect(screen.getByTestId("assemble-note").textContent).not.toContain(c.quoteFailed);
  expect(screen.getByTestId("assemble-speaker-fix").getAttribute("href")).toBe(SETTINGS);
});

it("a start refused with voice_retired says the speaker's own words, not the generic 'did not start'", async () => {
  vi.setSystemTime(new Date("2026-12-31T23:59:59Z"));
  startAnswer = () => new Response(JSON.stringify({ start: { ok: false, reason: "voice_retired" } }));
  const key = mount(OWN);
  fireEvent.click(key);
  await waitFor(() => expect(screen.getByTestId("assemble-amount").textContent).toMatch(/16/));
  fireEvent.click(key);
  fireEvent.click(await screen.findByTestId("assemble-confirm-key"));
  await waitFor(() => expect(screen.getByTestId("assemble-note").textContent).toContain(c.create.errors.voice_retired));
  expect(screen.getByTestId("assemble-note").textContent).not.toContain(c.startFailed.other);
  expect(screen.getByTestId("assemble-speaker-fix").getAttribute("href")).toBe(SETTINGS);
});

it("on a phone the speaker's note is a row of the bar (inline), not the floating card over the lanes, and its link is a tap target", () => {
  vi.setSystemTime(new Date("2027-01-02T00:00:00Z"));
  render(<AssemblePanel filmId="film-1" orgId="org" version={3} editable status="draft" compact voice={ROGER} onStarted={() => {}} />);
  expect(screen.getByTestId("assemble").className).toContain("has-inline-note");
  expect(screen.getByTestId("assemble-note").className).toContain("is-inline");
  expect(screen.getByTestId("assemble-speaker-fix").className).toContain("tap-link");
});

it("other notes on a phone keep the floating card", async () => {
  vi.setSystemTime(new Date("2027-01-02T00:00:00Z"));
  quoteAnswer = () => new Response(JSON.stringify({ error: "failed" }), { status: 502 });
  render(<AssemblePanel filmId="film-1" orgId="org" version={3} editable status="draft" compact voice={OWN} onStarted={() => {}} />);
  fireEvent.click(screen.getByTestId("assemble-key"));
  await waitFor(() => expect(screen.getByTestId("assemble-note").textContent).toBe(c.quoteFailed));
  expect(screen.getByTestId("assemble").className).not.toContain("has-inline-note");
});
