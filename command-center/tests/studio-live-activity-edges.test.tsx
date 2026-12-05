// @vitest-environment jsdom
/**
 * Edge cases of a project's Activity log (PR #913, components/studio-live/ActivityPanel.tsx over lib/studio/liveLane.ts logLines).
 * What would break without these: a row with no readable time or a garbled word drawn as a line (or silently lost from the count),
 * one recorded row drawn twice because a later poll repeated its id, a take of a deleted scene named as a scene that is not there,
 * a long run drawing every row it ever read, a day divider that disagrees with the time printed under it, and a take kind this build
 * has no family for being drawn as a guessed step.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { studioLiveEn as c } from "../lib/i18n/studio-live/en";
import { MAX_DRAWN } from "../components/studio-live/ActivityPanel";
import { FILM, S1, filmJson, sceneJson } from "./films-fixtures";

vi.mock("@/lib/i18n/context", async () => {
  const { en } = await import("../lib/i18n/en");
  const { fmt } = await import("../lib/i18n");
  return { useI18n: () => ({ t: en, locale: "en", fmt, setLocale: () => {} }) };
});
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/alpha${p}` }));
vi.mock("next/navigation", () => ({ usePathname: () => "/alpha/studio", useSearchParams: () => new URLSearchParams(window.location.search), useRouter: () => ({ refresh() {} }) }));

const { LiveView } = await import("../components/studio-live/LiveView");

type Answer = { status: number; body: unknown };
let answer: (url: string) => Answer;
const TZ0 = process.env.TZ;

beforeEach(() => {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("max-width"), media: q, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const a = answer(url);
      return new Response(JSON.stringify(a.body), { status: a.status });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (TZ0 === undefined) delete process.env.TZ;
  else process.env.TZ = TZ0;
});

const seg = { id: "seg1", status: "running", assembly_status: "planned", assembly_asset_id: null, confirmed_credits: 40, captured_credits: null,
  assembly_confirmed_credits: 8, assembly_charged_credits: null, created_at: "2026-11-21T00:00:00Z" };
const T1 = "7a000000-0000-4000-8000-0000000000b1";
const filmAt = (events: unknown[], total?: number, scenes = [sceneJson(S1, 0, { current_version: 1, shot_count: 2, takes: [{ id: T1, kind: "keyframe", status: "completed", version: 1, shot_index: 0, attempt: 1 }] })]) => {
  const fj = filmJson({ status: "running" }, scenes) as Record<string, unknown>;
  fj.events = events;
  fj.events_total = total ?? events.length;
  return { film: fj, segments: [seg], takes: [] };
};
const rows = () => screen.getAllByTestId("live-activity-item");
const tagCode = (li: HTMLElement) => within(li).getByTestId("live-activity-tag").querySelector(".lv-tag-code")?.textContent;
const spoken = (li: HTMLElement) => within(li).getByTestId("live-activity-tag").querySelector(".sr-only")?.textContent;
const show = async () => {
  render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
  await screen.findByTestId("live-activity");
};
const nextPoll = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(7000);
  });

describe("Activity log: rows the log cannot read", () => {
  it("a null, missing, numeric or garbled created_at draws no line and no 'Invalid Date', and each such row is counted as not shown", async () => {
    answer = () => ({
      status: 200,
      body: filmAt([
        { id: 1, event: "started", created_at: "2026-11-21T10:00:00Z" },
        { id: 2, event: "saved", created_at: null },
        { id: 3, event: "saved" },
        { id: 4, event: "saved", created_at: 1796378400000 },
        { id: 5, event: "saved", created_at: "yesterday-ish" },
        { id: 6, event: "saved", created_at: "" },
      ]),
    });
    await show();
    expect(rows().map((li) => li.getAttribute("data-word"))).toEqual(["started"]);
    expect(screen.getByTestId("live-activity").textContent).not.toMatch(/Invalid Date|NaN/);
    expect(screen.getByTestId("live-activity-earlier").textContent).toBe("5 events not shown.");
  });

  it("a word that is not a plain event word (Unicode, markup, too long, empty) is never drawn, not even as a code, and is counted", async () => {
    const at = "2026-11-21T10:00:00Z";
    answer = () => ({
      status: 200,
      body: filmAt([
        { id: 1, event: "started", created_at: at },
        { id: 2, event: "тест_событие", created_at: at },
        { id: 3, event: "<img src=x onerror=alert(1)>", created_at: at },
        { id: 4, event: `a${"b".repeat(64)}`, created_at: at },
        { id: 5, event: "", created_at: at },
        { id: 6, event: null, created_at: at },
      ]),
    });
    await show();
    expect(rows()).toHaveLength(1);
    const html = screen.getByTestId("live-activity").innerHTML;
    expect(html).not.toContain("тест");
    expect(html).not.toContain("onerror");
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByTestId("live-activity-earlier").textContent).toBe("5 events not shown.");
  });
});

describe("Activity log: one line per recorded row", () => {
  it("the same id twice in one reading is one line, not two", async () => {
    answer = () => ({
      status: 200,
      body: filmAt([
        { id: 7, event: "started", created_at: "2026-11-21T10:00:00Z" },
        { id: "7", event: "started", created_at: "2026-11-21T10:00:00Z" },
      ], 1),
    });
    await show();
    expect(rows()).toHaveLength(1);
    expect(screen.queryByTestId("live-activity-earlier")).toBeNull();
  });

  it("a row repeated by the next poll stays one line, and only the row that is really new is marked new", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const A = { id: 1, event: "started", created_at: "2026-11-21T10:00:00Z" };
    const B = { id: 2, event: "assembly_started", created_at: "2026-11-21T10:01:00Z" };
    let n = 0;
    answer = () => {
      n += 1;
      return { status: 200, body: filmAt(n === 1 ? [A] : [A, A, B]) };
    };
    await show();
    await nextPoll();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map((li) => li.getAttribute("data-word"))).toEqual(["assembly_started", "started"]);
    expect([...document.querySelectorAll(".is-new")].map((li) => li.getAttribute("data-word"))).toEqual(["assembly_started"]);
    // A third identical reading adds no line and marks no other row.
    await nextPoll();
    expect(rows()).toHaveLength(2);
    expect([...document.querySelectorAll(".is-new")].map((li) => li.getAttribute("data-word"))).not.toContain("started");
  });
});

describe("Activity log: takes the reading cannot place", () => {
  it("a take of a scene that was deleted names no scene: tag `clip` with no number, and the sentence says 'A step', never 'Scene N'", async () => {
    const GONE = "5f000000-0000-4000-8000-0000000000ff";
    const ORPHAN = "7a000000-0000-4000-8000-0000000000c9";
    answer = () => ({
      status: 200,
      body: filmAt([
        { id: 1, event: "take_completed", scene_id: GONE, created_at: "2026-11-21T10:00:00Z", detail: { take_id: ORPHAN, kind: "clip", shot_index: 2 } },
        { id: 2, event: "take_failed", scene_id: GONE, created_at: "2026-11-21T10:01:00Z", detail: { kind: "keyframe" } },
      ]),
    });
    await show();
    const [failed, done] = rows();
    expect(tagCode(done)).toBe("clip");
    expect(tagCode(failed)).toBe("key");
    expect(done.textContent).not.toMatch(/Scene \d/);
    expect(failed.textContent).not.toMatch(/Scene \d/);
    expect(done.textContent).toContain(c.activity.step);
    expect(spoken(done)).toBe("Clip. ");
    expect(failed.getAttribute("data-outcome")).toBe("bad");
  });

  it("a take kind this build has no family for keeps its own word as tag, under the log family, and never a guessed step", async () => {
    answer = () => ({
      status: 200,
      body: filmAt([
        { id: 1, event: "take_completed", scene_id: S1, created_at: "2026-11-21T10:00:00Z", detail: { kind: "lipsync" } },
        // Not a valid kind word: no word of it reaches the page; the tag is the generic `take`.
        { id: 2, event: "take_completed", scene_id: S1, created_at: "2026-11-21T10:01:00Z", detail: { kind: "Lip Sync<b>" } },
        { id: 3, event: "take_completed", scene_id: S1, created_at: "2026-11-21T10:02:00Z" },
      ]),
    });
    await show();
    const [none, bad, lip] = rows();
    expect(lip.getAttribute("data-family")).toBe("log");
    expect(tagCode(lip)).toBe("lipsync");
    expect(lip.textContent).toContain(c.activity.step);
    expect(lip.textContent).not.toContain("Scene 1 · ");
    expect(tagCode(bad)).toBe("take");
    expect(document.body.innerHTML).not.toContain("Lip Sync");
    expect(tagCode(none)).toBe("take");
  });
});

describe("Activity log: the drawing cap", () => {
  it(`draws at most ${MAX_DRAWN} lines, newest first, and counts every row past the cap as not shown`, async () => {
    const base = Date.parse("2026-11-21T10:00:00Z");
    const n = MAX_DRAWN + 37;
    const events = Array.from({ length: n }, (_, i) => ({ id: i + 1, event: "saved", created_at: new Date(base + i * 1000).toISOString() }));
    answer = () => ({ status: 200, body: filmAt(events, n) });
    await show();
    const drawn = rows();
    expect(drawn).toHaveLength(MAX_DRAWN);
    // The newest row is on top and the oldest drawn is the 37th-oldest: the cut falls on the oldest rows, never the newest.
    expect(drawn[0].querySelector("time")?.getAttribute("dateTime")).toBe(events[n - 1].created_at);
    expect(drawn[MAX_DRAWN - 1].querySelector("time")?.getAttribute("dateTime")).toBe(events[37].created_at);
    expect(screen.getByTestId("live-activity-earlier").textContent).toBe("37 events not shown.");
  });
});

describe("Activity log: days are the viewer's days", () => {
  // Tashkent is UTC+5, no DST: the owner's own zone, and a day boundary 5 hours off UTC's.
  it("two rows across the viewer's midnight get two dividers, and each time cell agrees with the divider above it", async () => {
    process.env.TZ = "Asia/Tashkent";
    answer = () => ({
      status: 200,
      body: filmAt([
        { id: 1, event: "started", created_at: "2026-11-20T18:59:59Z" },
        { id: 2, event: "saved", created_at: "2026-11-20T19:00:01Z" },
      ]),
    });
    await show();
    const list = screen.getByTestId("live-activity").querySelector("ol")!;
    const seq = [...list.children].map((el) => (el.getAttribute("data-testid") === "live-activity-day" ? `day:${el.textContent}` : el.querySelector("time")?.textContent));
    expect(seq).toEqual(["day:Nov 21, 2026", "00:00:01", "day:Nov 20, 2026", "23:59:59"]);
  });

  it("two rows across UTC midnight but on the same local day share one divider", async () => {
    process.env.TZ = "Asia/Tashkent";
    answer = () => ({
      status: 200,
      body: filmAt([
        { id: 1, event: "started", created_at: "2026-11-20T23:30:00Z" },
        { id: 2, event: "saved", created_at: "2026-11-21T00:30:00Z" },
      ]),
    });
    await show();
    expect(screen.getAllByTestId("live-activity-day").map((el) => el.textContent)).toEqual(["Nov 21, 2026"]);
    expect(rows().map((li) => li.querySelector("time")?.textContent)).toEqual(["05:30:00", "04:30:00"]);
  });

  it("a naive timestamp (no offset) is read as UTC, not as the viewer's local time", async () => {
    process.env.TZ = "Asia/Tashkent";
    answer = () => ({ status: 200, body: filmAt([{ id: 1, event: "started", created_at: "2026-11-20T21:15:30" }]) });
    await show();
    const [line] = rows();
    expect(line.querySelector("time")?.getAttribute("dateTime")).toBe("2026-11-20T21:15:30.000Z");
    expect(line.querySelector("time")?.textContent).toBe("02:15:30");
    expect(screen.getByTestId("live-activity-day").textContent).toBe("Nov 21, 2026");
  });
});

describe("Activity log: the worker id", () => {
  it("segment_claimed's worker id never renders, whatever field of detail carries it", async () => {
    const HOST = "gpu-node-42.prod.internal";
    answer = () => ({
      status: 200,
      body: filmAt([
        { id: 1, event: "segment_claimed", created_at: "2026-11-21T10:00:00Z", detail: { worker: HOST, worker_id: HOST, host: HOST, kind: HOST, take_id: HOST } },
      ]),
    });
    await show();
    expect(document.body.innerHTML).not.toContain("gpu-node-42");
    const [line] = rows();
    expect(tagCode(line)).toBe("seg");
    expect(line.textContent).toContain(c.activity.words.segment_claimed);
  });
});

