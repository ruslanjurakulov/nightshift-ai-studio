// @vitest-environment jsdom
/**
 * Probe on PR #1278 (0274): a workflow whose steps hold more than their price needs, at its peak, the earlier steps' prices plus a
 * step's hold available at once (workflow_quote_steps' `needs`); start_workflow_run refuses NS402 below it. WorkflowRunPanel must:
 * block Run now when available < needs even though available >= total, name `needs` (not total) in the refusal, say the peak
 * beside the total, confirm and send the TOTAL as max_credits (what is charged), retry a failed quote, and read a 402 at the
 * start as the refusal it is. The three languages carry the new sentence with both placeholders.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/chronos/workflows/w",
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}` }));

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries, fmt, type Locale } from "@/lib/i18n";
import { formatCredits } from "@/lib/credits";
import { WorkflowRunPanel } from "@/components/workflows/WorkflowRunPanel";
import type { Workflow } from "@/lib/workflows";

const ORG = "11111111-1111-4111-8111-111111111111";
const WF = "22222222-2222-4222-8222-222222222222";
const RUN = "33333333-3333-4333-8333-333333333333";
const WORKFLOW: Workflow = {
  id: WF,
  org_id: ORG,
  name: "Promo",
  inputs: [],
  steps: [
    { capability: "t2i", model: "m", params: { prompt: "a" } },
    { capability: "t2i", model: "m", params: { prompt: "b" } },
  ] as Workflow["steps"],
  version: 3,
  created_at: null,
  updated_at: null,
} as Workflow;
const STEPS = [
  { step_index: 0, capability: "t2i", model: "m", priced: true, credits: 24, hold: 30 },
  { step_index: 1, capability: "t2i", model: "m", priced: true, credits: 24, hold: 30 },
];
const quote = (extra: Record<string, unknown>) => ({ workflow_id: WF, version: 3, steps: STEPS, priced: true, total: 48, unpriced_steps: [], exempt: false, ...extra });

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
let fetchMock: ReturnType<typeof vi.fn>;
let quoteReply: () => Promise<Response>;
let runReply: () => Promise<Response>;
const runs = () => fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/run"));

beforeEach(() => {
  push.mockReset();
  quoteReply = () => json({ quote: quote({ needs: 54, available: 54 }) });
  runReply = () => json({ run: { id: RUN, org_id: ORG, workflow_id: WF, status: "running", steps: [] } }, 201);
  fetchMock = vi.fn((url: string) => {
    if (String(url).endsWith("/quote")) return quoteReply();
    if (String(url).endsWith("/run")) return runReply();
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = (locale: Locale = "en") =>
  render(
    <I18nProvider locale={locale}>
      <WorkflowRunPanel workflow={WORKFLOW} orgId={ORG} canRun toolLabels={{ t2i: "Picture" }} />
    </I18nProvider>,
  );
const runKey = () => screen.getByRole("button", { name: /Run now/ }) as HTMLButtonElement;
const r = dictionaries.en.workflows.run;

describe("WorkflowRunPanel with a peak above the total (0274)", () => {
  it("50 available covers the 48 total but not the 54 peak: Run now is off and the refusal names 54", async () => {
    quoteReply = () => json({ quote: quote({ needs: 54, available: 50 }) });
    mount();
    const alert = await screen.findByText(fmt(r.notEnough, { have: "50", need: "54" }));
    expect(alert.closest("[role=alert]")).toBeTruthy();
    expect(runKey().disabled).toBe(true);
    fireEvent.click(runKey());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(runs()).toHaveLength(0);
  });

  it("54 available (exactly the peak): the peak sentence beside the total, and the confirm sends the total 48, once", async () => {
    mount();
    await waitFor(() => expect(runKey().disabled).toBe(false));
    expect(screen.getByTestId("workflow-needs-note").textContent).toBe(fmt(r.needsNote, { needs: "54", total: "48" }));
    fireEvent.click(runKey());
    const confirm = screen.getByRole("alertdialog");
    expect(confirm.textContent).toContain(fmt(r.confirmBody, { n: "48" }));
    const go = confirm.querySelector("button") as HTMLButtonElement;
    fireEvent.click(go);
    fireEvent.click(go);
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/chronos/workflows/runs/${RUN}`));
    expect(runs()).toHaveLength(1);
    expect(JSON.parse(String((runs()[0][1] as RequestInit).body)).max_credits).toBe(48);
  });

  it("no peak named (every step holds its price): no peak sentence, total compared", async () => {
    quoteReply = () => json({ quote: quote({ available: 48 }) });
    mount();
    await waitFor(() => expect(runKey().disabled).toBe(false));
    expect(screen.queryByTestId("workflow-needs-note")).toBeNull();
  });

  it("a 402 at the start (the balance moved under the peak after the quote) is said, and nothing navigates", async () => {
    runReply = () => json({ error: "insufficient_credits", detail: "available=50 needed=54" }, 402);
    mount();
    await waitFor(() => expect(runKey().disabled).toBe(false));
    fireEvent.click(runKey());
    await act(async () => fireEvent.click(screen.getByRole("alertdialog").querySelector("button") as HTMLButtonElement));
    await waitFor(() => expect(screen.getAllByRole("alert").some((a) => a.textContent === dictionaries.en.creative.errors.insufficient_credits)).toBe(true));
    expect(push).not.toHaveBeenCalled();
  });

  it("a failed quote shows its error and Retry asks again; the retried quote is read", async () => {
    let first = true;
    quoteReply = () => (first ? ((first = false), json({ error: "failed" }, 503)) : json({ quote: quote({ needs: 54, available: 54 }) }));
    mount();
    const retry = await screen.findByRole("button", { name: r.retry });
    expect(runKey().disabled).toBe(true);
    fireEvent.click(retry);
    await screen.findByTestId("workflow-needs-note");
    expect(runKey().disabled).toBe(false);
  });

  it.each(["en", "ru", "uz"] as Locale[])("the peak sentence in %s has both numbers and no raw placeholder", async (locale) => {
    mount(locale);
    const note = await screen.findByTestId("workflow-needs-note");
    expect(note.textContent).toBe(fmt(dictionaries[locale].workflows.run.needsNote, { needs: formatCredits(54, locale), total: formatCredits(48, locale) }));
    expect(note.textContent).not.toMatch(/\{\w+\}/);
  });
});

// The exempt organization is never held (creative_platform_reserve answers exempt and create_creative_job stores no credit_ref),
// so "up to 54 credits are held at once" is a sentence about a hold that does not happen (CLAUDE.md #5). Same for the Studio's
// "Holds 30 while it runs" on a quote that says exempt: true.
describe("the exempt organization (nothing is held for it)", () => {
  it("a workflow quote marked exempt is not blocked, and does not claim a hold", async () => {
    quoteReply = () => json({ quote: quote({ needs: 54, exempt: true, available: null }) });
    mount();
    await waitFor(() => expect(runKey().disabled).toBe(false));
    expect(screen.queryByTestId("workflow-needs-note")).toBeNull();
  });
});

describe("the 0274 words in all three languages", () => {
  const KEYS = [
    ["gen", "holdMore", ["{hold}", "{back}"]],
    ["gen", "needMoreHoldLabel", ["{cost}", "{hold}", "{available}"]],
    ["gen", "needMoreHoldNote", []],
  ] as const;
  it.each(["en", "ru", "uz"] as Locale[])("%s has every key, every placeholder, and Uzbek's ʻ not a typewriter apostrophe", (locale) => {
    const d = dictionaries[locale];
    for (const [ns, key, holes] of KEYS) {
      const s = (d[ns] as unknown as Record<string, string>)[key];
      expect(typeof s, `${locale}.${ns}.${key}`).toBe("string");
      expect(s.length).toBeGreaterThan(10);
      for (const h of holes) expect(s, `${locale}.${ns}.${key} ${h}`).toContain(h);
    }
    const needs = d.workflows.run.needsNote;
    expect(needs).toContain("{needs}");
    expect(needs).toContain("{total}");
    if (locale === "uz") for (const s of [d.gen.holdMore, d.gen.needMoreHoldLabel, d.gen.needMoreHoldNote, needs]) expect(s).not.toMatch(/'/);
    if (locale !== "en") {
      expect(d.gen.holdMore).not.toBe(dictionaries.en.gen.holdMore);
      expect(needs).not.toBe(dictionaries.en.workflows.run.needsNote);
    }
  });
});
