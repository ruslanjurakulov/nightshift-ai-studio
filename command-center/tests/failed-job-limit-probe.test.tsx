// @vitest-environment jsdom
/**
 * Probe, PR #786 round 2 (migration 0280, the failed-job cap): the 429 as a person sees it, and the minute it names.
 *
 * What would break, and which test says so:
 * - the Studio's refusal shows "your plan's runs are busy", a plan dialog or a Buy-credits link (the wrong remedy: neither
 *   unlocks a paused organization), or names a number it could not read, in en / ru / uz at 360px    "the Studio's 429"
 * - the minute shown is one late when retry_at is exactly on the minute, or one early for any other second   "the minute shown"
 * - Retry-After sends a client back before retry_at, or a whole second late, for a retry_at on the minute    "Retry-After"
 * - a waiting workflow step reads as the run limit or credits, or keeps reading as waiting once it started    "the waiting step"
 *
 * jsdom lays nothing out: "at 360px" here is the viewport the components are given (innerWidth and a matching media query),
 * so what is pinned is that the state renders, whole, at that width; overflow is Pixel's, in a real browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({
  usePathname: () => "/chronos/create",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}`, useChannelSlug: () => "chronos" }));

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries, fmt, type Locale } from "@/lib/i18n";
import { GeneratePanel } from "@/components/studio/GeneratePanel";
import { RunView } from "@/components/workflows/RunView";
import { coerceRun, ADVANCE_EVERY_MS } from "@/lib/workflows";
import { failedJobLimitText, parseFailedJobLimit } from "@/lib/creative/failed-job-limit";
import { fromRpcResult, toWire } from "@/lib/api/http";
import { coercePlanCatalog, type PlanEnv } from "@/lib/plans";
import { upsellCatalog, type UpsellCatalog } from "@/lib/upsell";
import type { StudioModel } from "@/lib/creative/studio";

const LOCALES: Locale[] = ["en", "ru", "uz"];
const ORG = "11111111-1111-4111-8111-111111111111";
const DETAIL = "failed=6 limit=5 retry_at=2026-11-15T18:42:00Z"; // exactly on the minute
const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

function at360() {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 360 });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 740 });
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => {
      const max = /max-width:\s*(\d+)px/.exec(q);
      const min = /min-width:\s*(\d+)px/.exec(q);
      const matches = (max ? 360 <= Number(max[1]) : true) && (min ? 360 >= Number(min[1]) : true);
      return { matches, media: q, onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(),
        removeEventListener: vi.fn(), dispatchEvent: vi.fn() };
    }),
  );
  window.dispatchEvent(new Event("resize"));
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.style.overflow = "";
});

// ── the Studio's 429 ────────────────────────────────────────────────────────

const MODELS: StudioModel[] = [{ id: "img", displayName: "Image", capabilities: ["t2i"], beta: false, entitlement: null }];
const ENV: PlanEnv = { NEXT_PUBLIC_PADDLE_PLAN_CREATOR: "pri_01plancreator000000000000" };
// A catalog that sells plans, so a wrongly opened plan dialog WOULD show.
const PLANS = upsellCatalog(
  coercePlanCatalog(
    [
      { id: "free", name: "Free", sort_order: 0, monthly_credits: 0, is_default: true, is_public: true },
      { id: "creator", name: "Creator", sort_order: 1, monthly_credits: 1000, is_default: false, is_public: true },
    ],
    [{ key: "concurrency", value_type: "int", default_value: 1, exempt_value: 1000, status: "enforced", sort_order: 10 }],
    [{ plan_id: "free", key: "concurrency", value: 1 }, { plan_id: "creator", key: "concurrency", value: 2 }],
  ),
  "ok",
  null,
  ENV,
  { environment: "sandbox", clientToken: "test_token_public" },
  false,
) as UpsellCatalog;

let refusal: { status: number; body: Record<string, unknown> };
let posts: number;
beforeEach(() => {
  posts = 0;
  refusal = { status: 429, body: { error: "failed_job_limit", failed_jobs: 6, limit: 5, retry_at: "2026-11-15T18:42:00Z", detail: DETAIL } };
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      if (url === "/api/creative/quote") return json({ quote: { credits: 6 } });
      if (url === "/api/creative/jobs") {
        posts += 1;
        return json(refusal.body, refusal.status);
      }
      return json({}, 404);
    }),
  );
});

async function refusedPress(locale: Locale) {
  at360();
  render(
    <I18nProvider locale={locale}>
      <GeneratePanel orgId={ORG} models={MODELS} plans={PLANS} initial={{ capability: "t2i", model: "", prompt: "a lighthouse", aspect: "16:9", duration: 5 }} />
    </I18nProvider>,
  );
  const t = dictionaries[locale];
  const button = await screen.findByRole("button", { name: new RegExp(t.gen.generatePriced.replace("{n}", "6").replace(/[·]/g, ".")) }, { timeout: 3000 });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  return { t, button: button as HTMLButtonElement };
}

describe("the Studio's 429 failed_job_limit, at 360px", () => {
  for (const locale of LOCALES) {
    it(`${locale}: names the count, the limit and the exact minute, and offers no plan or credits as the remedy`, async () => {
      const { t } = await refusedPress(locale);
      const want = failedJobLimitText(t, DETAIL);
      await screen.findByText(want, { exact: false });
      const body = document.body.textContent ?? "";
      // retry_at on the minute is that minute, not the next one.
      expect(body).toContain("2026-11-15 18:42 UTC");
      expect(body).not.toContain("18:43");
      expect(body).toContain("6");
      // Not the run limit's words, and nothing that cannot unlock a paused organization.
      expect(body).not.toContain(t.creative.errors.run_limit_reached);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("link", { name: t.gen.addCredits })).toBeNull();
      expect(posts).toBe(1);
    });

    it(`${locale}: without a readable detail it says no number at all`, async () => {
      refusal = { status: 429, body: { error: "failed_job_limit", failed_jobs: null, limit: null, retry_at: null } };
      const { t } = await refusedPress(locale);
      await screen.findByText(t.creative.failedJobLimit.unknown, { exact: false });
      expect(document.body.textContent).not.toContain("UTC");
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  }
});

// ── the minute shown ────────────────────────────────────────────────────────

describe("the minute shown", () => {
  it("is the minute itself at :00, and the next minute for every other second", () => {
    for (let s = 0; s < 60; s++) {
      const p = parseFailedJobLimit(`failed=5 limit=5 retry_at=2026-11-15T18:42:${String(s).padStart(2, "0")}Z`);
      expect(p?.time, `second ${s}`).toBe(s === 0 ? "18:42" : "18:43");
      // Never a minute before retry_at, never a whole minute after it.
      const shown = Date.parse(`${p?.date}T${p?.time}:00Z`);
      const at = Date.parse(p!.retryAt);
      expect(shown).toBeGreaterThanOrEqual(at);
      expect(shown - at).toBeLessThan(60_000);
    }
  });

  it("on the minute at midnight of a new year stays on that day", () => {
    const p = parseFailedJobLimit("failed=5 limit=5 retry_at=2027-01-01T00:00:00Z");
    expect([p?.date, p?.time]).toEqual(["2027-01-01", "00:00"]);
  });
});

// ── Retry-After ──────────────────────────────────────────────────────────────

describe("Retry-After for a retry_at on the minute", () => {
  const refusalAt = (retryAt: string) =>
    fromRpcResult({ ok: false, status: 429, error: { code: "failed_job_limit", message: "paused", failed_jobs: 5, limit: 5, retry_at: retryAt } });

  it("brings an obedient client back at retry_at or within the second after, never before", () => {
    const retryAt = "2026-11-15T18:42:00Z";
    const at = Date.parse(retryAt);
    for (const before of [3_600_000, 60_000, 1_001, 1_000, 999, 500, 1]) {
      const now = at - before;
      const ra = Number(toWire(refusalAt(retryAt), "req_x", now).headers["retry-after"]);
      expect(Number.isInteger(ra), String(before)).toBe(true);
      expect(now + ra * 1000, `now = retry_at - ${before} ms`).toBeGreaterThanOrEqual(at);
      expect(now + ra * 1000 - at, `now = retry_at - ${before} ms`).toBeLessThan(1000);
    }
  });

  it("is 1 at retry_at itself", () => {
    const at = Date.parse("2026-11-15T18:42:00Z");
    expect(toWire(refusalAt("2026-11-15T18:42:00Z"), "req_x", at).headers["retry-after"]).toBe("1");
  });
});

// ── the waiting step ────────────────────────────────────────────────────────

const RUN = "11111111-1111-4111-8111-111111111111";
const WF = "22222222-2222-4222-8222-222222222222";
const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const runJson = (step1: Record<string, unknown>) => ({
  run: { id: RUN, org_id: ORG_A, workflow_id: WF, workflow_name: "Promo", status: "running", created_at: "2026-10-02T08:00:00.000Z",
    max_credits: 15.9, charged_credits: 4 },
  steps: [
    { step_index: 0, status: "completed", quoted_credits: 4, charged_credits: 4, job_id: "j0" },
    { step_index: 1, quoted_credits: 10, ...step1 },
    { step_index: 2, status: "pending", quoted_credits: 1.9 },
  ],
});
const WAITING = runJson({ status: "pending", error_code: "failed_job_limit", error: DETAIL });
const STARTED = runJson({ status: "running", job_id: "j1", job_status: "queued" });

describe("the waiting step, at 360px", () => {
  for (const locale of LOCALES) {
    it(`${locale}: waits under the cap's own words, then reads as started once the window frees`, async () => {
      at360();
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const p = dictionaries[locale].workflows.runPage;
      const why = dictionaries[locale].workflows.waitReasons;
      let freed = false;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ run: coerceRun(freed ? STARTED : WAITING) }), { status: 200 })),
      );
      render(
        <I18nProvider locale={locale}>
          <RunView initial={coerceRun(WAITING)!} canAct toolLabels={{}} />
        </I18nProvider>,
      );
      const waitingLine = fmt(p.waitingFailedJobs, { n: 2 });
      let text = document.body.textContent ?? "";
      expect(text).toContain(waitingLine);
      expect(text).toContain(fmt(p.stepWaiting, { why: why.failed_job_limit }));
      expect(text).not.toContain(fmt(p.waitingSlot, { n: 2 }));
      expect(text).not.toContain(fmt(p.waitingCredits, { n: 2 }));
      // The step's raw detail (the database's count and time) is not dumped on the page as a failure.
      expect(text).not.toContain("failed=6");
      expect(screen.queryByRole("alert")).toBeNull();

      // The first advance (on opening) has answered: the window is still full.
      await waitFor(() => expect(document.body.textContent).not.toContain(p.refreshing));
      expect(document.body.textContent).toContain(waitingLine);
      // The window frees: the next advance starts the step, and the page stops calling it waiting.
      freed = true;
      await act(async () => {
        vi.advanceTimersByTime(ADVANCE_EVERY_MS + 50);
      });
      await waitFor(() => expect(document.body.textContent).not.toContain(waitingLine));
      text = document.body.textContent ?? "";
      expect(text).not.toContain(fmt(p.stepWaiting, { why: why.failed_job_limit }));
      expect(screen.queryByRole("alert")).toBeNull();
    });
  }
});
