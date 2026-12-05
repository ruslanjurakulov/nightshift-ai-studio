// @vitest-environment jsdom
/**
 * The Studio's live view on screen (components/studio-live). What would break without these: a step shown done before its row says
 * so, a failure without its reason, an upload called private without the uploader saying so, a view that writes anything (it only
 * reads), polling that goes on after every step has finished, and a refusal (gone, signed out) drawn as an empty plan.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { studioLiveEn as c } from "../lib/i18n/studio-live/en";
import { coerceBrief } from "../lib/studio/liveGraph";
import { en } from "../lib/i18n/en";
import { FILM, S1, S2, filmJson, sceneJson } from "./films-fixtures";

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

const MP4 = "f1000000-0000-4000-8000-0000000000f1";
type Answer = { status: number; body: unknown };
let calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
let answer: (url: string) => Answer;

beforeEach(() => {
  calls = [];
  window.sessionStorage.clear();
  // Phone width: the same steps as a list (the board is React Flow's, measured by a browser).
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("max-width"), media: q, addEventListener() {}, removeEventListener() {} }));
  // The board's first render comes before the width is read; jsdom has no ResizeObserver for React Flow to measure with.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url, ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}) });
      const a = answer(url);
      return new Response(JSON.stringify(a.body), { status: a.status });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const seg = (over: Record<string, unknown> = {}) => ({
  id: "seg1", status: "running", assembly_status: "planned", assembly_asset_id: null, confirmed_credits: 40, captured_credits: null,
  assembly_confirmed_credits: 8, assembly_charged_credits: null, created_at: "2026-11-21T00:00:00Z", ...over,
});
const film = (status: string, sceneOver: Record<string, unknown> = {}) => filmJson({ status }, [sceneJson(S1, 0, sceneOver)]);
const live = (body: Record<string, unknown>) => () => ({ status: 200, body });
const node = (id: string) => screen.getByTestId(`live-node-${id}`);

describe("states", () => {
  it("loading, then the steps of a running project with their real statuses", async () => {
    answer = live({
      film: film("running", { current_version: 1, takes: [{ id: "k1", kind: "keyframe", status: "running", version: 1, shot_index: 0, attempt: 1 }] }),
      segments: [seg()],
      takes: [],
    });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    expect(screen.getByTestId("live-loading").textContent).toBe(c.loading);
    await screen.findByTestId("live-list");
    expect(node(`scene#1:keyframe`).getAttribute("data-status")).toBe("working");
    expect(node(`scene#1:clip`).getAttribute("data-status")).toBe("waiting");
    expect(node("final").getAttribute("data-status")).toBe("waiting");
    expect(calls[0].url).toBe(`/api/films/${FILM}/live`);
  });

  it("a failed read says so with a retry, never an empty plan; the retry only reads", async () => {
    answer = () => ({ status: 502, body: { error: "failed" } });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    const err = await screen.findByTestId("live-error");
    expect(err.textContent).toContain(c.readFailed);
    answer = live({ film: film("draft"), segments: [], takes: [] });
    fireEvent.click(within(err).getByRole("button", { name: c.retry }));
    await screen.findByTestId("live-list");
    expect(calls.every((x) => x.method === "GET")).toBe(true);
  });

  it("gone, signed out and not installed are each said, and reading stops", async () => {
    for (const [status, testid] of [[404, "live-notfound"], [401, "live-expired"], [503, "live-unavailable"]] as const) {
      answer = () => ({ status, body: { error: "x" } });
      const view = render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
      await screen.findByTestId(testid);
      view.unmount();
    }
  });

  it.each(["removed", "closed"])("drops the prior Film board and title when the live target is %s", async (next) => {
    const project = { kind: "film" as const, id: FILM };
    answer = live({ film: filmJson({ status: "running", title: "Previous project" }, [sceneJson(S1, 0)]), segments: [], takes: [] });
    const page = render(<LiveView filmStudio target={project} />);
    await screen.findByTestId("live-list");
    const count = calls.length;
    page.rerender(<LiveView filmStudio={next !== "closed"} target={next === "removed" ? null : project} />);
    expect(screen.getByTestId(next === "removed" ? "live-notfound" : "live-closed")).toBeTruthy();
    expect(screen.queryByTestId("live-list")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Previous project" })).toBeNull();
    expect(screen.getByTestId("live-back")).toBeTruthy();
    expect(calls.length).toBe(count);
  });

  it("projects switched off: nothing is read", () => {
    answer = live({});
    render(<LiveView filmStudio={false} target={{ kind: "film", id: FILM }} />);
    expect(screen.getByTestId("live-closed").textContent).toBe(c.closed);
    expect(calls).toEqual([]);
  });
});

describe("details", () => {
  it("compares a completed scene's saved picture and clip, keeping the selected player mounted", async () => {
    const pic = "a1000000-0000-4000-8000-0000000000a1";
    answer = url => {
      if (url === `/api/media/${pic}`) return { status: 200, body: { asset: { kind: "image" }, urls: { thumb: "/picture.webp" } } };
      if (url === `/api/media/${MP4}`) return { status: 200, body: { asset: { kind: "video" }, urls: { proxy: "/clip.mp4" } } };
      return { status: 200, body: {
        film: film("running", { shot_count: 1, current_version: 1, takes: [
          { id: "k1", kind: "keyframe", status: "completed", version: 1, shot_index: 0, attempt: 1, result_asset_id: pic },
          { id: "c1", kind: "clip", status: "completed", version: 1, shot_index: 1, attempt: 1, result_asset_id: MP4 },
        ] }), segments: [seg()], takes: [],
      } };
    };
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-list");
    fireEvent.click(node("scene#1:clip"));
    const details = screen.getByTestId("live-details");
    const compare = within(details).getByRole("button", { name: c.compareScene });
    await waitFor(() => expect(details.querySelector("video")?.getAttribute("src")).toBe("/clip.mp4"));
    const player = details.querySelector("video");
    expect(details.querySelector("img")).toBeNull();
    fireEvent.click(compare);
    await waitFor(() => expect(details.querySelector("img")?.getAttribute("src")).toBe("/picture.webp"));
    expect(details.querySelector("video")).toBe(player);
    fireEvent.click(compare);
    expect(details.querySelector("img")).toBeNull();
    expect(details.querySelector("video")).toBe(player);
    expect(calls.every(call => call.method === "GET")).toBe(true);
  });

  it("an assembly not reached because the run stopped says why and what works (Probe, S4), with no key", async () => {
    answer = live({
      film: filmJson({ status: "paused", pause_reason: "film_studio_off" }, [sceneJson(S1, 0, { current_version: 1, takes: [{ id: "c1", kind: "clip", status: "skipped", version: 1, shot_index: 1, attempt: 1 }] })]),
      segments: [seg({ status: "settled", assembly_status: "skipped" })],
      takes: [],
    });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-list");
    fireEvent.click(node("assembly"));
    const stop = within(screen.getByTestId("live-details")).getByTestId("live-stop");
    expect(stop.textContent).toContain(c.lane.assembly.reasons.film_studio_off);
    expect(stop.textContent).toContain(c.lane.assembly.remedyOurs);
    expect(stop.textContent).not.toContain("film_studio_off");
    expect(stop.querySelector("button, a")).toBeNull();
  });

  it("a failed take on a paused project never says 'Try again': its cause, then what works on a paused project", async () => {
    answer = live({
      film: filmJson({ status: "paused", pause_reason: "takes_failed" }, [sceneJson(S1, 0, { current_version: 1, takes: [{ id: "c1", kind: "clip", status: "failed", version: 1, shot_index: 1, attempt: 1 }] })]),
      segments: [seg({ status: "settled", assembly_status: "skipped" })],
      takes: [{ id: "c1", error_code: "timeout", confirmed_credits: 12, charged_credits: 0 }],
    });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-list");
    fireEvent.click(node("scene#1:clip"));
    const f = within(screen.getByTestId("live-details")).getByTestId("live-failure");
    expect(f.textContent).toContain(c.errorCauses.timeout);
    expect(f.textContent).toContain(c.lane.assembly.remedyPaused);
    expect(f.textContent).not.toContain(c.errors.timeout);
  });

  it("a failed step shows its reason and remedy, and its credits as stored", async () => {
    answer = live({
      film: film("running", { current_version: 1, takes: [{ id: "c1", kind: "clip", status: "failed", version: 1, shot_index: 1, attempt: 1 }] }),
      segments: [seg()],
      takes: [{ id: "c1", error_code: "provider_timeout", confirmed_credits: 12, charged_credits: 0 }],
    });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-list");
    fireEvent.click(node(`scene#1:clip`));
    const d = screen.getByTestId("live-details");
    expect(within(d).getByTestId("live-failure").textContent).toContain("provider_timeout");
    expect(within(d).getByTestId("live-failure").textContent).toContain(c.remedyGeneric);
    expect(within(d).getByTestId("live-credits").textContent).toBe("Held 12 credits · charged 0");
    // Read-only: the failed step offers no retry key.
    expect(within(d).queryByRole("button", { name: /retry|try again/i })).toBeNull();
  });

  it("the final video offers Download and Open in Timeline only once the segment recorded the file", async () => {
    answer = live({ film: film("ready"), segments: [seg({ status: "settled", assembly_status: "completed", assembly_asset_id: MP4 })], takes: [] });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-list");
    fireEvent.click(node("final"));
    const fin = screen.getByTestId("live-final");
    expect(within(fin).getByTestId("live-open-timeline").getAttribute("href")).toBe(`/alpha/studio?view=timeline&film=${FILM}`);
  });

  it("the final card offers the film's subtitles (S4 G3) only for a master that names its own captions file", async () => {
    const done = [seg({ status: "settled", assembly_status: "completed", assembly_asset_id: MP4 })];
    const open = async (master: unknown) => {
      cleanup();
      answer = live({ film: film("ready"), segments: done, takes: [], master });
      render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
      await screen.findByTestId("live-list");
      fireEvent.click(node("final"));
      return screen.getByTestId("live-final").querySelector<HTMLButtonElement>("[data-download=captions]");
    };
    const key = await open({ asset_id: MP4, mix_format: 2, sound: null, has_captions: true });
    expect(key?.textContent).toContain("Subtitles (SRT)");
    expect(await open({ asset_id: MP4, mix_format: 2, sound: null })).toBeNull();
    expect(await open({ asset_id: "a0000000-0000-4000-8000-000000000000", has_captions: true })).toBeNull();
    // The master's record could not be read: whether it has subtitles is unknown, so none are claimed.
    expect(await open(null)).toBeNull();
    // Only the literal flag counts.
    expect(await open({ asset_id: MP4, has_captions: "yes" })).toBeNull();
  });

  it("the final card's subtitles: a check, then the SRT; a damaged file and a film without one are sentences with no retry", async () => {
    const done = [seg({ status: "settled", assembly_status: "completed", assembly_asset_id: MP4 })];
    const dl = `/api/library/${MP4}/download?variant=captions`;
    let captions: () => Promise<Response> = async () => new Response("1", { status: 206 });
    let release: () => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ method: init?.method ?? "GET", url });
        if (url === dl) return captions();
        return new Response(JSON.stringify({ film: film("ready"), segments: done, takes: [], master: { asset_id: MP4, has_captions: true } }), { status: 200 });
      }),
    );
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.getAttribute("href") ?? "");
    });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-list");
    fireEvent.click(node("final"));
    const fin = screen.getByTestId("live-final");
    const key = fin.querySelector<HTMLButtonElement>("[data-download=captions]")!;

    // Loading: while the one-byte check runs the keys say so and a second press starts nothing.
    captions = () => new Promise<Response>((r) => (release = () => r(new Response("1", { status: 206 }))));
    fireEvent.click(key);
    await waitFor(() => expect(key.getAttribute("aria-busy")).toBe("true"));
    expect(fin.querySelector("[data-download=original]")!.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(key);
    release();
    await waitFor(() => expect(saved).toEqual([dl]));
    expect(calls.filter((x) => x.url === dl)).toHaveLength(1);
    // The unpinned address: a film master has no export to pin to.
    expect(calls.find((x) => x.url === dl)!.method).toBe("GET");

    const refuse = async (status: number, error: string) => {
      captions = async () => new Response(JSON.stringify({ error }), { status });
      fireEvent.click(key);
      const word = error === "read_failed" ? "server" : error;
      return waitFor(() => {
        const el = fin.querySelector<HTMLElement>(`[data-download-error=${word}]`);
        if (!el) throw new Error(`no ${word} yet`);
        return el;
      });
    };
    // A damaged file stays damaged: its own sentence, and no "Try again".
    let box = await refuse(502, "captions_unreadable");
    expect(box.textContent).toContain(en.assetDownload.errors.captions_unreadable);
    expect(within(fin).queryByRole("button", { name: en.assetDownload.retry })).toBeNull();
    // A film without a captions file of its own: the film's sentence, not the export's, and no retry.
    box = await refuse(404, "no_captions");
    await waitFor(() => expect(box.textContent).toContain(en.assetDownload.noFilmCaptions));
    expect(box.textContent).not.toContain(en.assetDownload.errors.no_captions);
    expect(within(fin).queryByRole("button", { name: en.assetDownload.retry })).toBeNull();
    // A read that failed may work again: the error offers "Try again".
    box = await refuse(502, "read_failed");
    await waitFor(() => expect(box.textContent).toContain(en.assetDownload.errors.server));
    expect(within(fin).getByRole("button", { name: en.assetDownload.retry })).toBeTruthy();
    expect(saved).toEqual([dl]);
    expect(calls.every((x) => x.method === "GET")).toBe(true);
  });

  it("the final video says what its file recorded about its sound, and why it is unknown when it is (rule 5)", async () => {
    const done = [seg({ status: "settled", assembly_status: "completed", assembly_asset_id: MP4 })];
    const sound = {
      mix_format: 2, status: "mastered", clip_stem_shots: 1,
      master_loudness: { mode: "dynamic", status: "dynamic (linear not possible)", measured: { I: -18.2, TP: null, LRA: 14, thresh: -29 } },
      scenes: [{ scene: 1, role: "muted", source: "chosen", clip_sound: ["muted"], sound_paid: [true], file_sound: [true] }],
    };
    const open = async (master: unknown) => {
      cleanup();
      answer = live({ film: film("ready"), segments: done, takes: [], master });
      render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
      await screen.findByTestId("live-list");
      fireEvent.click(node("final"));
      return screen.getByTestId("live-final-sound");
    };
    const box = await open({ asset_id: MP4, mix_format: 2, sound });
    expect(box.getAttribute("data-state")).toBe("ready");
    expect(within(box).getByTestId("live-final-loudness").textContent).toBe(c.sound.dynamic);
    const measured = within(box).getByTestId("live-final-measured");
    // Each number keeps its unit (a no-break space, an abbreviation with its title); a missing one is the phrase alone.
    expect(measured.textContent).toBe("Measured before levelling: -18.2\u00a0LUFS, true peak not recorded, range 14\u00a0LU.");
    expect(measured.textContent).not.toContain("not recorded dBTP");
    expect(measured.querySelector("abbr")?.getAttribute("title")).toBe(c.sound.unitTitles.lufs);
    expect(within(box).getByTestId("live-final-paid").textContent).toBe(c.sound.paidUnused.replace("{n}", "1"));
    for (const [master, cause, text] of [
      [null, "read_failed", c.sound.unknownReadFailed],
      [{ asset_id: MP4, mix_format: null, sound: null }, "made_before", c.sound.unknownMadeBefore],
      [{ asset_id: MP4, mix_format: 2, sound: null }, "no_record", c.sound.unknownNoRecord],
    ] as const) {
      const b = await open(master);
      expect([b.getAttribute("data-state"), b.getAttribute("data-cause")]).toEqual(["unknown", cause]);
      expect(b.textContent).toContain(text);
      expect(b.textContent).not.toContain(c.sound.linear);
    }
  });

  it("the sound copy never says publish, and calls clips clips (Pixel M2, M3)", () => {
    const all = JSON.stringify(c.sound).toLowerCase();
    expect(all).not.toContain("publish");
    expect(all).not.toContain("shot");
  });

  it("a done picture shows in the details (an image has a thumbnail and no play link); Escape closes and focus returns to the step", async () => {
    const PIC = "a1000000-0000-4000-8000-0000000000a1";
    answer = (url) =>
      url.startsWith("/api/media/")
        ? { status: 200, body: { asset: { kind: "image" }, urls: { thumb: "https://cdn.test/pic.webp" }, served: true } }
        : {
            status: 200,
            body: {
              film: film("running", { takes: [{ id: "k1", kind: "keyframe", status: "completed", version: 1, shot_index: 0, attempt: 1, result_asset_id: PIC }] }),
              segments: [seg()],
              takes: [],
            },
          };
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-list");
    const card = node(`scene#1:keyframe`);
    fireEvent.click(card);
    const d = screen.getByTestId("live-details");
    await waitFor(() => expect(d.querySelector("img")?.getAttribute("src")).toBe("https://cdn.test/pic.webp"));
    fireEvent.keyDown(within(d).getByRole("button", { name: c.close }), { key: "Escape" });
    expect(screen.queryByTestId("live-details")).toBeNull();
    expect(document.activeElement).toBe(node(`scene#1:keyframe`));
    // Opened again and then another card clicked: focus is on that card, outside the panel, and Escape still closes it.
    fireEvent.click(node(`scene#1:keyframe`));
    fireEvent.click(node(`scene#1:clip`));
    node(`scene#1:clip`).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByTestId("live-details")).toBeNull();
  });

  it("a scene reads as its picture then its clip in the phone list", async () => {
    answer = live({ film: filmJson({ status: "running" }, [sceneJson(S1, 0), sceneJson(S2, 1)]), segments: [seg()], takes: [] });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    const list = await screen.findByTestId("live-list");
    const ids = [...list.querySelectorAll("[data-testid^='live-node-']")].map((e) => e.getAttribute("data-testid")!.slice("live-node-".length));
    const at = (id: string) => ids.indexOf(id);
    expect(at(`scene#1:keyframe`)).toBeLessThan(at(`scene#1:clip`));
    expect(at(`scene#1:clip`)).toBeLessThan(at(`scene#2:keyframe`));
  });

  it("an expired session's sign-in returns to this plan; a plan not found leaves a way back to the Studio", async () => {
    answer = () => ({ status: 401, body: {} });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    const ex = await screen.findByTestId("live-expired");
    expect(within(ex).getByRole("link").getAttribute("href")).toMatch(/^\/login\?next=/);
    cleanup();
    answer = () => ({ status: 404, body: {} });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-notfound");
    expect(screen.getByTestId("live-back").getAttribute("href")).toBe("/alpha/studio");
  });

  it("an unreadable assembly reads not known, and its credits not recorded", async () => {
    answer = live({ film: film("assembling"), segments: null, takes: null });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-list");
    expect(node("assembly").getAttribute("data-status")).toBe("unknown");
    fireEvent.click(node("assembly"));
    expect(screen.getByTestId("live-credits").textContent).toBe(c.creditsNone);
  });
});

describe("a channel run", () => {
  it("says where its stages come from, and the upload is private only because the uploader said so", async () => {
    answer = live({
      job: { id: 7, status: "succeeded", startedAt: "2026-11-21T00:00:00Z", finishedAt: "2026-11-21T00:30:00Z", error: null },
      events: [
        { ts: "2026-11-21T00:28:00Z", event: "upload.completed", status: "completed", agent: "youtube_uploader" },
        { ts: "2026-11-21T00:29:00Z", event: "video.published", status: "completed", agent: "youtube_uploader", privacy: "private" },
      ],
    });
    render(<LiveView filmStudio={false} target={{ kind: "run", id: "7" }} />);
    await screen.findByTestId("live-list");
    expect(screen.getByTestId("live-run-window").textContent).toBe(`${c.runWindow} ${c.stagesLag}`);
    expect(calls[0].url).toBe("/api/agent/runs/7");
    fireEvent.click(node("upload"));
    expect(screen.getByTestId("live-privacy").textContent).toBe(c.privacyPrivate);
  });

  it("a failed run names the job's reason in the customer's sentence", async () => {
    const { en } = await import("../lib/i18n/en");
    answer = live({
      job: { id: 8, status: "failed", startedAt: "t0", finishedAt: "t9", error: "voice" },
      events: [{ ts: "2026-11-21T00:01:00Z", event: "agent.failed", status: "failed", agent: "voice_gate" }],
    });
    render(<LiveView filmStudio={false} target={{ kind: "run", id: "8" }} />);
    await screen.findByTestId("live-list");
    fireEvent.click(node("voice"));
    expect(screen.getByTestId("live-failure").textContent).toBe(en.create.jobError.voice);
  });
});

describe("the end step's video page (Publish to platforms lives there)", () => {
  const W = { job: null, window: { since: "2026-11-21T10:00:00Z", now: "2026-11-21T10:01:00Z" }, events: [], workflow: null, hold: null };
  const T = { kind: "window" as const, channel: "ch-alpha", since: "2026-11-21T10:00:00Z" };
  it("with the run's video row: a link to its page, and nothing here sends", async () => {
    answer = live({ ...W, video: { id: "yt12345678a", state: "uploaded" } });
    render(<LiveView filmStudio target={T} />);
    fireEvent.click(await screen.findByTestId("live-node-upload"));
    const a = screen.getByTestId("live-open-video");
    expect(a.getAttribute("href")).toBe("/alpha/videos/yt12345678a");
    expect(a.textContent).toBe(c.openVideo);
    expect(calls.every((x) => x.method === "GET")).toBe(true);
  });

  it("with no row readable yet: says the page appears after sync, and links nowhere", async () => {
    answer = live({ ...W, video: null });
    render(<LiveView filmStudio target={T} />);
    fireEvent.click(await screen.findByTestId("live-node-upload"));
    expect(screen.getByTestId("live-video-after-sync").textContent).toBe(c.videoAfterSync);
    expect(screen.queryByTestId("live-open-video")).toBeNull();
  });

  it("only the end step offers it, and a film never does", async () => {
    answer = live({ ...W, video: { id: "yt12345678a", state: "uploaded" } });
    render(<LiveView filmStudio target={T} />);
    fireEvent.click(await screen.findByTestId("live-node-render"));
    expect(screen.queryByTestId("live-open-video")).toBeNull();
  });
});

describe("Activity", () => {
  const filmWith = (events: unknown[], total?: number) => {
    const fj = film("running") as Record<string, unknown>;
    fj.events = events;
    if (total !== undefined) fj.events_total = total;
    return { film: fj, segments: [seg()], takes: [] };
  };
  it("lists the film's log newest first in plain sentences, says what is not reported, and how many earlier lines are not shown", async () => {
    answer = live(
      filmWith(
        [
          { id: 1, event: "started", created_at: "2026-11-21T10:00:00Z" },
          { id: 2, event: "take_completed", scene_id: S1, created_at: "2026-11-21T10:02:00Z", detail: { kind: "keyframe", charged: 9871 } },
          { id: 3, event: "new_word_x", created_at: "2026-11-21T10:03:00Z" },
        ],
        60,
      ),
    );
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    const panel = await screen.findByTestId("live-activity");
    expect(within(panel).getByRole("heading").textContent).toBe(c.activity.title);
    const lines = within(panel).getAllByTestId("live-activity-item").map((li) => li.textContent);
    expect(lines[0]).toContain("new_word_x");
    expect(lines[1]).toContain("Scene 1 · picture: done");
    expect(lines[2]).toContain(c.activity.words.started);
    expect(panel.textContent).not.toContain("9871");
    expect(within(panel).getByTestId("live-activity-earlier").textContent).toBe("57 events not shown.");
    expect(within(panel).getByTestId("live-activity-unreported").textContent).toBe(c.activity.notReportedFilm);
  });

  it("an empty log says nothing is recorded yet; a run says which steps arrive after sync", async () => {
    answer = live({ job: null, window: { since: "2026-11-21T10:00:00Z", now: "2026-11-21T10:01:00Z" }, events: [], workflow: null, hold: null });
    render(<LiveView filmStudio target={{ kind: "window", channel: "ch-alpha", since: "2026-11-21T10:00:00Z" }} />);
    const panel = await screen.findByTestId("live-activity");
    expect(within(panel).getByTestId("live-activity-empty").textContent).toBe(c.activity.empty);
    expect(within(panel).getByTestId("live-activity-unreported").textContent).toBe(c.activity.notReportedRun);
  });

  it("lines read earlier stay when the next reading's newest 50 no longer include them", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    answer = () => {
      n += 1;
      const ev = n === 1 ? [{ id: 1, event: "started", created_at: "2026-11-21T10:00:00Z" }] : [{ id: 2, event: "assembly_completed", created_at: "2026-11-21T10:09:00Z" }];
      return { status: 200, body: filmWith(ev) };
    };
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    await waitFor(() => expect(screen.getAllByTestId("live-activity-item").map((li) => li.getAttribute("data-word"))).toEqual(["assembly_completed", "started"]));
  });
});

describe("Activity, a project's log in the reference style", () => {
  const T1 = "7a000000-0000-4000-8000-0000000000a1";
  const T2 = "7a000000-0000-4000-8000-0000000000a2";
  const T3 = "7a000000-0000-4000-8000-0000000000a3";
  const WORKER = "film-worker-host-7.internal";
  const takes = [
    { id: T1, kind: "keyframe", status: "completed", version: 1, shot_index: 0, attempt: 1 },
    { id: T2, kind: "extend", status: "superseded", version: 1, shot_index: 2, attempt: 1 },
    { id: T3, kind: "extend", status: "running", version: 1, shot_index: 2, attempt: 2 },
  ];
  const filmAt = (events: unknown[], total?: number) => {
    const fj = filmJson({ status: "running" }, [sceneJson(S1, 0, { current_version: 1, shot_count: 2, takes })]) as Record<string, unknown>;
    fj.events = events;
    if (total !== undefined) fj.events_total = total;
    return { film: fj, segments: [seg()], takes: [] };
  };
  // 0198's shapes: take_completed {take_id, kind, shot_index, attempt}; a retryable failure writes only take_retried.
  const EVENTS = [
    { id: 1, event: "segment_claimed", created_at: "2026-11-21T10:00:00Z", detail: { segment_id: "seg1", worker: WORKER, attempt: 1 } },
    { id: 2, event: "take_completed", scene_id: S1, created_at: "2026-11-21T10:01:00Z", detail: { take_id: T1, kind: "keyframe", shot_index: 0, attempt: 1, charged: 9871 } },
    { id: 3, event: "take_retried", scene_id: S1, created_at: "2026-11-21T10:02:00Z", detail: { take_id: T2, retry_take_id: T3, kind: "extend", failure: "vendor said: secret", charged: 0 } },
    { id: 4, event: "brand_new_word", created_at: "2026-11-21T10:03:00Z" },
  ];
  const FAILED = { id: 5, event: "take_failed", scene_id: S1, created_at: "2026-11-21T10:04:00Z", detail: { take_id: T3, kind: "extend", failure: "provider_error", charged: 0 } };
  const rows = () => screen.getAllByTestId("live-activity-item");
  const tagOf = (li: HTMLElement) => within(li).getByTestId("live-activity-tag");
  const reduce = (on: boolean) =>
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("max-width") || (on && q.includes("reduce")), media: q, addEventListener() {}, removeEventListener() {} }));
  const twoReadings = (first: unknown[], second: unknown[]) => {
    let n = 0;
    answer = () => {
      n += 1;
      return { status: 200, body: filmAt(n === 1 ? first : second) };
    };
  };
  const nextPoll = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });

  it("each line carries the tag made from its row, its code hidden from a screen reader, next to a mono time and its sentence", async () => {
    answer = live(filmAt(EVENTS));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    const lines = rows();
    expect(lines.map((li) => tagOf(li).querySelector(".lv-tag-code")?.textContent)).toEqual(["log", "clip-01.2", "key-01", "seg"]);
    expect(lines.map((li) => tagOf(li).querySelector(".lv-tag-code")?.getAttribute("aria-hidden"))).toEqual(["true", "true", "true", "true"]);
    expect(lines.map((li) => li.getAttribute("data-family"))).toEqual(["log", "clip", "key", "seg"]);
    expect(lines[1].textContent).toContain("Scene 1 · clip: waiting to retry");
    expect(lines[2].textContent).toContain("Scene 1 · picture: done");
    expect(lines[3].textContent).toContain(c.activity.words.segment_claimed);
    expect(lines[0].querySelector("time")?.className).toContain("lv-log-time");
  });

  it("the spoken tag ends in a stop, says the shot only when the tag shows it, and not the scene the sentence already says", async () => {
    answer = live(
      filmAt([
        ...EVENTS,
        // No take row and no shot: the tag is clip-01 with no `.n`, so no shot is said.
        { id: 6, event: "take_completed", scene_id: S1, created_at: "2026-11-21T10:05:00Z", detail: { kind: "clip" } },
        // A word with no sentence: the scene is said in the tag, since nothing else says it.
        { id: 7, event: "take_started_x", scene_id: S1, created_at: "2026-11-21T10:06:00Z", detail: { take_id: T1, kind: "keyframe" } },
      ]),
    );
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    const spoken = (li: HTMLElement) => tagOf(li).querySelector(".sr-only")?.textContent;
    const byWord = (w: string) => rows().filter((li) => li.getAttribute("data-word") === w);
    expect(spoken(byWord("take_retried")[0])).toBe("Clip, shot 2. ");
    // Newest first: id 6 (the clip) above id 2 (the picture).
    expect(spoken(byWord("take_completed")[0])).toBe("Clip. ");
    expect(spoken(byWord("take_completed")[1])).toBe("Picture. ");
    expect(spoken(byWord("take_started_x")[0])).toBe("Picture, scene 1. ");
  });

  it("a failure stands out as bad and a retry as warn; other lines carry no outcome", async () => {
    answer = live(filmAt([...EVENTS, FAILED]));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    expect(rows().map((li) => [li.getAttribute("data-word"), li.getAttribute("data-outcome")])).toEqual([
      ["take_failed", "bad"],
      ["brand_new_word", null],
      ["take_retried", "warn"],
      ["take_completed", null],
      ["segment_claimed", null],
    ]);
  });

  it("a long kind word is cut in the tag, and the whole word stays on it as a title", async () => {
    const long = "a_kind_word_of_thirty_one_chars";
    expect(long).toHaveLength(31);
    answer = live(filmAt([{ id: 9, event: "take_completed", created_at: "2026-11-21T10:05:00Z", detail: { kind: long } }]));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    const tag = tagOf(rows()[0]);
    expect(tag.getAttribute("title")).toBe(long);
    expect(tag.querySelector(".lv-tag-code")?.textContent).toBe(long);
  });

  it("the worker's host name, credits and free text in detail never reach the page", async () => {
    answer = live(filmAt(EVENTS));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    const html = document.body.innerHTML;
    expect(html).not.toContain(WORKER);
    expect(html).not.toContain("9871");
    expect(html).not.toContain("secret");
  });

  it("an event word with no sentence is shown as its own code, under the log tag", async () => {
    answer = live(filmAt(EVENTS));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    const unknown = rows()[0];
    expect(unknown.getAttribute("data-word")).toBe("brand_new_word");
    expect(unknown.querySelector("code")?.textContent).toBe("brand_new_word");
    expect(tagOf(unknown).textContent).toContain(c.activity.tags.log);
  });

  it("every time is HH:MM:SS, and a divider names the day above lines of another day and where the day changes", async () => {
    answer = live(filmAt(EVENTS.slice(0, 2).map((e, i) => ({ ...e, created_at: i === 0 ? "2026-11-19T22:00:00Z" : "2026-11-21T10:01:00Z" }))));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    expect(rows().map((li) => li.querySelector("time")?.textContent)).toEqual(rows().map((li) => expect.stringMatching(/^\d{2}:\d{2}:\d{2}$/)));
    const list = screen.getByTestId("live-activity").querySelector("ol")!;
    const order = [...list.children].map((el) => el.getAttribute("data-testid"));
    // Newest first, both lines older than today: a divider over each day.
    expect(order).toEqual(["live-activity-day", "live-activity-item", "live-activity-day", "live-activity-item"]);
  });

  it("lines of today carry no divider", async () => {
    const now = Date.now();
    answer = live(filmAt(EVENTS.slice(0, 2).map((e, i) => ({ ...e, created_at: new Date(now - (2 - i) * 1000).toISOString() }))));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    expect(screen.queryByTestId("live-activity-day")).toBeNull();
  });

  it("a row the log could not read is counted as not shown, in the reader's plural", async () => {
    // Two rows recorded; one has no readable time and is not drawn.
    answer = live(filmAt([EVENTS[0], { ...EVENTS[1], created_at: "not a time" }], 2));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    expect(rows()).toHaveLength(1);
    expect(screen.getByTestId("live-activity-earlier").textContent).toBe("1 event not shown.");
  });

  it("never says nothing is recorded beside a count of events not shown", async () => {
    answer = live(filmAt([], 7));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    expect(screen.queryByTestId("live-activity-empty")).toBeNull();
    expect(screen.getByTestId("live-activity-earlier").textContent).toBe("7 events not shown.");
  });

  it("nothing is marked new on the first reading (a refresh replays no log); a line from a later poll is", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    twoReadings(EVENTS.slice(0, 2), EVENTS.slice(0, 3));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(document.querySelectorAll(".is-new")).toHaveLength(0);
    await nextPoll();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect([...document.querySelectorAll(".is-new.is-arriving")].map((li) => li.getAttribute("data-word"))).toEqual(["take_retried"]);
  });

  it("under reduced motion a new line keeps a still marker and gets no animation", async () => {
    reduce(true);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    twoReadings(EVENTS.slice(0, 2), EVENTS.slice(0, 3));
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    await nextPoll();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(document.querySelectorAll(".is-arriving")).toHaveLength(0);
    expect([...document.querySelectorAll(".is-new.is-still")].map((li) => li.getAttribute("data-word"))).toEqual(["take_retried"]);
  });

  it("another plan's first reading marks nothing new, in its very first paint", async () => {
    const F2 = "0f000000-0000-4000-8000-0000000000f2";
    answer = (url) => ({ status: 200, body: filmAt(url.includes(F2) ? [{ ...EVENTS[0], id: 90 }, { ...EVENTS[1], id: 91 }] : EVENTS.slice(0, 2)) });
    const { rerender } = render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await waitFor(() => expect(rows()).toHaveLength(2));
    rerender(<LiveView filmStudio target={{ kind: "film", id: F2 }} />);
    await waitFor(() => expect(rows().map((li) => li.querySelector("time")?.getAttribute("dateTime"))).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId("live-activity").querySelectorAll("li[data-word]")).toHaveLength(2));
    expect(document.querySelectorAll(".is-new")).toHaveLength(0);
  });

  it("a failed read keeps the lines, dims them, and says it once (LiveView's line, not a second one in the panel)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    answer = () => {
      n += 1;
      return n === 1 ? { status: 200, body: filmAt(EVENTS) } : { status: 502, body: { error: "failed" } };
    };
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-activity");
    expect(screen.getByTestId("live-activity").hasAttribute("data-stale")).toBe(false);
    await nextPoll();
    expect((await screen.findByTestId("live-stale")).textContent).toBe(c.stale);
    expect(screen.getByTestId("live-activity").hasAttribute("data-stale")).toBe(true);
    expect(screen.getAllByText(c.stale).filter((el) => !el.classList.contains("sr-only"))).toHaveLength(1);
    expect(rows()).toHaveLength(4);
  });

  it("a run's log keeps its plain lines: no tags, no log style", async () => {
    const W = { window: { since: "2026-11-21T10:00:00Z", now: "2026-11-21T10:05:00Z" }, workflow: null, hold: null };
    answer = live({ job: null, ...W, events: [{ ts: "2026-11-21T10:01:00Z", event: "topic.selected", status: "ok", agent: "host-x" }] });
    render(<LiveView filmStudio target={{ kind: "window", channel: "ch-alpha", since: "2026-11-21T10:00:00Z" }} />);
    const panel = await screen.findByTestId("live-activity");
    expect(panel.className).not.toContain("is-log");
    expect(within(panel).queryByTestId("live-activity-tag")).toBeNull();
    const [line] = within(panel).getAllByTestId("live-activity-item");
    expect(line.children).toHaveLength(2);
    expect(line.textContent).toContain(c.activity.words["topic.selected"]);
  });
});

describe("Activity, across readings and plans (Lens)", () => {
  const W = { window: { since: "2026-11-21T10:00:00Z", now: "2026-11-21T10:05:00Z" }, workflow: null, hold: null };
  const ev = (event: string, ts: string) => ({ ts, event, status: "ok", agent: null });

  it("a different film starts with its own activity and a closed inspector, even with identical scene positions", async () => {
    const F2 = "0f000000-0000-4000-8000-0000000000f2";
    answer = (url) => {
      const fj = film("running") as Record<string, unknown>;
      fj.events = url.includes(F2) ? [{ id: 9, event: "assembly_completed", created_at: "2026-11-21T11:00:00Z" }] : [{ id: 1, event: "started", created_at: "2026-11-21T10:00:00Z" }];
      return { status: 200, body: { film: fj, segments: [seg()], takes: [] } };
    };
    const { rerender } = render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await waitFor(() => expect(screen.getAllByTestId("live-activity-item").map((li) => li.getAttribute("data-word"))).toEqual(["started"]));
    fireEvent.click(node("scene#1:clip"));
    expect(screen.getByTestId("live-details")).toBeTruthy();
    rerender(<LiveView filmStudio target={{ kind: "film", id: F2 }} />);
    await waitFor(() => expect(screen.getAllByTestId("live-activity-item").map((li) => li.getAttribute("data-word"))).toEqual(["assembly_completed"]));
    expect(screen.queryByTestId("live-details")).toBeNull();
    expect(node("scene#1:clip").getAttribute("aria-pressed")).toBe("false");
  });

  it("a run's event that syncs late with an earlier time takes its place, and no line shows twice", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    answer = () => {
      n += 1;
      const events = n === 1 ? [ev("topic.selected", "2026-11-21T10:01:00Z"), ev("script.started", "2026-11-21T10:03:00Z")] : [ev("topic.selected", "2026-11-21T10:01:00Z"), ev("research.completed", "2026-11-21T10:02:00Z"), ev("script.started", "2026-11-21T10:03:00Z")];
      return { status: 200, body: { job: null, ...W, events } };
    };
    render(<LiveView filmStudio target={{ kind: "window", channel: "ch-alpha", since: "2026-11-21T10:00:00Z" }} />);
    await screen.findByTestId("live-activity");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(7000);
    });
    await waitFor(() =>
      expect(screen.getAllByTestId("live-activity-item").map((li) => li.getAttribute("data-word"))).toEqual(["script.started", "research.completed", "topic.selected"]),
    );
  });

  it("a run log cut at the route's limit says its newest events may be missing", async () => {
    answer = live({ job: null, ...W, events: [ev("topic.selected", "2026-11-21T10:01:00Z")], events_cut: true });
    render(<LiveView filmStudio target={{ kind: "window", channel: "ch-alpha", since: "2026-11-21T10:00:00Z" }} />);
    expect((await screen.findByTestId("live-activity-cut")).textContent).toBe(c.activity.cut);
  });

  it("sits below the board, not beside it, and its list is named and focusable", async () => {
    answer = live({ job: null, ...W, events: [ev("topic.selected", "2026-11-21T10:01:00Z")] });
    render(<LiveView filmStudio target={{ kind: "window", channel: "ch-alpha", since: "2026-11-21T10:00:00Z" }} />);
    const panel = await screen.findByTestId("live-activity");
    expect(panel.closest(".lv-main")).toBeNull();
    const list = panel.querySelector("ol")!;
    expect(list.getAttribute("tabindex")).toBe("0");
    expect(list.getAttribute("aria-labelledby")).toBe("lv-activity-title");
  });
});

describe("a channel run's live facts", () => {
  it("says GitHub's status and the hold as read, next to an honest line that stages lag", async () => {
    answer = live({ job: null, window: { since: "2026-11-21T10:00:00Z", now: "2026-11-21T10:01:00Z" }, events: [], workflow: { state: "queued" }, hold: { state: "open", amount: 40, captured: null } });
    render(<LiveView filmStudio target={{ kind: "window", channel: "ch-alpha", since: "2026-11-21T10:00:00Z", hold: "gh-abc" }} />);
    expect((await screen.findByTestId("live-workflow")).textContent).toBe(c.workflow.queued);
    expect(screen.getByTestId("live-hold").textContent).toBe("40 credits are held for this run.");
    expect(screen.getByTestId("live-run-window").textContent).toContain(c.stagesLag);
    expect(calls[0].url).toContain("&hold=gh-abc");
  });

  it("an unreadable GitHub status says so; no hold read says nothing about credits", async () => {
    answer = live({ job: null, window: { since: "2026-11-21T10:00:00Z", now: "2026-11-21T10:01:00Z" }, events: [], workflow: null, hold: null });
    render(<LiveView filmStudio target={{ kind: "window", channel: "ch-alpha", since: "2026-11-21T10:00:00Z" }} />);
    expect((await screen.findByTestId("live-workflow")).textContent).toBe(c.workflow.unknown);
    expect(screen.queryByTestId("live-hold")).toBeNull();
  });
});

describe("polling", () => {
  it("reads again while steps are working, and stops once every step has finished", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    answer = () => {
      n += 1;
      return n === 1
        ? { status: 200, body: { film: film("running"), segments: [seg()], takes: [] } }
        : { status: 200, body: { film: film("ready"), segments: [seg({ status: "settled", assembly_status: "completed", assembly_asset_id: MP4 })], takes: [] } };
    };
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-list");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6500);
    });
    await waitFor(() => expect(screen.getByTestId("live-settled").textContent).toBe(c.settled));
    const reads = calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000);
    });
    expect(calls.length).toBe(reads);
    expect(calls.every((x) => x.method === "GET")).toBe(true);
  });
});

describe("the board", () => {
  it("browses from a picture to the next scene's clip when that scene continues from the previous picture", async () => {
    answer = live({
      film: filmJson({ status: "running" }, [sceneJson(S2, 1, { first_frame: "previous" }), sceneJson(S1, 0)]),
      segments: [seg()], takes: [],
    });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    await screen.findByTestId("live-list");
    const opener = node("scene#1:keyframe");
    fireEvent.click(opener);
    const inspector = within(screen.getByTestId("live-details"));
    const timelineLink = () => inspector.getByRole("link", { name: c.openSceneTimeline }).getAttribute("href");
    expect(timelineLink()).toBe(`/alpha/studio?view=timeline&film=${FILM}&scene=${S1}`);
    fireEvent.click(inspector.getByRole("button", { name: c.sceneNav.next }));
    expect(timelineLink()).toBe(`/alpha/studio?view=timeline&film=${FILM}&scene=${S2}`);
    expect(inspector.getByRole("heading").textContent).toBe("Scene 2 · clip");
    fireEvent.click(inspector.getByRole("button", { name: c.close }));
    expect(document.activeElement).toBe(opener);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("at desktop width the same steps are a read-only board: no step can be dragged or wired", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    answer = live({ film: film("running"), segments: [seg()], takes: [] });
    render(<LiveView filmStudio target={{ kind: "film", id: FILM }} />);
    const board = await screen.findByTestId("live-board");
    await waitFor(() => expect(within(board).getByTestId("live-node-final")).toBeTruthy());
    expect(board.querySelectorAll(".react-flow__node.draggable")).toHaveLength(0);
    expect(board.querySelectorAll(".react-flow__handle.connectable")).toHaveLength(0);
    fireEvent.click(within(board).getByTestId("live-node-assembly"));
    expect(screen.getByTestId("live-details")).toBeTruthy();
  });
});

describe("before Create", () => {
  it("the brief is drawn as planned steps, nothing is read, and the note says nothing runs yet", () => {
    answer = live({});
    render(<LiveView filmStudio target={null} brief={coerceBrief({ idea: "x", scenes: [{ id: S1, n: 1, visual_prompt: "A dune" }], price: { state: "priced", nodes: { [S1]: 12 } } })} />);
    expect(screen.getByTestId("live-draft-note").textContent).toBe(c.draftNote);
    expect(node(`scene#1:clip`).getAttribute("data-status")).toBe("draft");
    expect(node(`scene#1:clip`).textContent).toContain("12 credits");
    expect(calls).toEqual([]);
  });
});

describe("a Nightshift AI conversation (?brain=)", () => {
  const SESSION = "b0000000-0000-4000-8000-0000000000b0";
  const brainBrief = (over: Record<string, unknown> = {}) => ({
    status: "drafting", kind: "short", title: "Desert sword", idea: "x", scenes: [{ id: S1, n: 1, visual_prompt: "A dune" }], ...over,
  });

  it("reads the conversation's brief with GET only, and reads again when the panel says this conversation changed", async () => {
    let brief = brainBrief();
    answer = (url) => (url.includes("/api/brain/session/") ? { status: 200, body: { brief, card: null, updated_at: "2026-11-21T00:00:00Z" } } : { status: 404, body: {} });
    render(<LiveView filmStudio target={null} brain={SESSION} />);
    await waitFor(() => expect(node(`scene#1:clip`).getAttribute("data-status")).toBe("draft"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Desert sword");
    brief = brainBrief({ voice: { mode: "off" } });
    act(() => {
      window.dispatchEvent(new CustomEvent("nightshift:brain-brief", { detail: { session_id: "another-conversation" } }));
    });
    expect(calls.length).toBe(1);
    act(() => {
      window.dispatchEvent(new CustomEvent("nightshift:brain-brief", { detail: { session_id: SESSION } }));
    });
    await waitFor(() => expect(node("voice").getAttribute("data-status")).toBe("none"));
    expect(calls.every((x) => x.method === "GET" && x.url === `/api/brain/session/${SESSION}`)).toBe(true);
  });

  it("after Create the view follows the same conversation's handoff with its inspected scene still open", async () => {
    let brief = brainBrief();
    answer = (url) =>
      url.includes("/api/brain/session/")
        ? { status: 200, body: { brief } }
        : { status: 200, body: { film: film("running"), segments: [seg()], takes: [] } };
    render(<LiveView filmStudio target={null} brain={SESSION} />);
    fireEvent.click(await screen.findByTestId("live-node-scene#1:clip"));
    brief = brainBrief({ status: "created", handoff: { kind: "film", film_id: FILM } });
    act(() => { window.dispatchEvent(new CustomEvent("nightshift:brain-brief", { detail: { session_id: SESSION } })); });
    await waitFor(() => expect(calls.some((x) => x.url === `/api/films/${FILM}/live`)).toBe(true));
    await waitFor(() => expect(node(`scene#1:clip`).getAttribute("data-status")).not.toBe("draft"));
    expect(within(screen.getByTestId("live-details")).getByRole("heading").textContent).toBe("Scene 1 · clip");
    expect(calls.every((x) => x.method === "GET")).toBe(true);
  });

  it("a conversation that is not this person's, or a server with no Brain, says so; a failed read offers Try again", async () => {
    answer = () => ({ status: 404, body: {} });
    render(<LiveView filmStudio target={null} brain={SESSION} />);
    expect((await screen.findByTestId("live-notfound")).textContent).toBe(c.briefNotFound);
    cleanup();
    answer = () => ({ status: 503, body: {} });
    render(<LiveView filmStudio target={null} brain={SESSION} />);
    expect((await screen.findByTestId("live-unavailable")).textContent).toBe(c.briefUnavailable);
    cleanup();
    answer = () => ({ status: 500, body: {} });
    render(<LiveView filmStudio target={null} brain={SESSION} />);
    const alert = await screen.findByTestId("live-error");
    expect(alert.textContent).toContain(c.briefReadFailed);
    answer = () => ({ status: 200, body: { brief: brainBrief() } });
    fireEvent.click(within(alert).getByRole("button", { name: c.retry }));
    await waitFor(() => expect(node(`scene#1:clip`).getAttribute("data-status")).toBe("draft"));
  });
});


describe("paid film recovery", () => {
  const viewer = "00b8c819-6efb-4642-8c4d-a0c8513bb8ba";
  const stopped = "787e1d2d-2b3f-4891-9a3a-9bf53ea39109";
  const next = "0fa59335-77a9-44a3-949d-211dbe15d423";
  const quoteId = `fq-3-${"b".repeat(32)}`;
  const liveAnswer = (status = "paused", viewerId = viewer) => ({
    status: 200,
    body: {
      film: film(status), viewer_id: viewerId, takes: [],
      segments: status === "paused" ? [seg({ id: stopped, status: "settled", assembly_status: "failed" })]
        : [seg({ id: next, status: "running" })],
    },
  });
  const recoveryQuote = (mode = "assembly", startable = true, blocks: string[] = [], from = stopped) => ({
    status: 200, body: { quote: { mode, from, total: 22.5, quoteId, carried: 2, startable, exempt: false, blockedBy: blocks } },
  });
  const liveView = () => <LiveView filmStudio target={{ kind: "film", id: FILM }} />;

  it("uses an explicit quote then confirms only assembly and refreshes the board", async () => {
    let running = false;
    answer = (url) => {
      if (url.endsWith("/resume/quote")) return recoveryQuote();
      if (url.endsWith("/resume/start")) {
        running = true;
        return { status: 200, body: { start: { ok: true, id: next, replayed: false } } };
      }
      return liveAnswer(running ? "running" : "paused");
    };
    render(liveView());
    const quoteButton = await screen.findByRole("button", { name: c.recovery.getQuote });
    expect(calls.every((x) => x.method === "GET")).toBe(true);
    fireEvent.click(quoteButton);
    const confirm = await screen.findByRole("button", { name: c.recovery.confirmAssembly });
    expect(screen.getByText(c.recovery.total.replace("{n}", "22.5"))).toBeTruthy();
    expect(screen.getByText(c.recovery.carried.replace("{n}", "2"))).toBeTruthy();
    expect(calls.filter((x) => x.method === "POST").map((x) => x.body)).toEqual([{ version: 3 }]);
    fireEvent.click(confirm);
    const start = calls.find((x) => x.url.endsWith("/resume/start"));
    expect(start?.body).toEqual({ quote_id: quoteId, mode: "assembly", idem: expect.any(String) });
    await waitFor(() => expect(screen.queryByTestId("live-film-recovery")).toBeNull());
    expect(calls.at(-1)?.url).toBe(`/api/films/${FILM}/live`);
  });

  it("reuses the confirmed version and key after a lost answer and a reload", async () => {
    let attempt = 0;
    answer = (url) => {
      if (url.endsWith("/resume/quote")) return recoveryQuote("resume");
      if (url.endsWith("/resume/start")) {
        attempt += 1;
        if (attempt === 1) throw new Error("connection lost");
        if (attempt === 2) return { status: 401, body: {} };
        return { status: 200, body: { start: { ok: true, id: next, replayed: true } } };
      }
      return liveAnswer(attempt === 3 ? "running" : "paused");
    };
    const view = render(liveView());
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.getQuote }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.confirmResume }));
    await screen.findByText(c.recovery.unknown);
    view.unmount();
    render(liveView());
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.retryConfirmation }));
    await screen.findByRole("link", { name: c.signIn });
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.retryConfirmation }));
    await waitFor(() => expect(screen.queryByTestId("live-film-recovery")).toBeNull());
    const bodies = calls.filter((x) => x.url.endsWith("/resume/start")).map((x) => x.body);
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toEqual(bodies[1]);
    expect(bodies[0]).toEqual(bodies[2]);
    expect(calls.filter((x) => x.url.endsWith("/resume/quote"))).toHaveLength(1);
  });

  it("does not offer confirmation for a blocked quote or a quote from a newer segment", async () => {
    let newSegment = false;
    answer = (url) => url.endsWith("/resume/quote")
      ? newSegment ? recoveryQuote("assembly", true, [], next) : recoveryQuote("assembly", false, ["assembly_not_retryable"])
      : liveAnswer();
    render(liveView());
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.getQuote }));
    await screen.findByText(c.recovery.reasons.assembly_not_retryable);
    expect(screen.queryByRole("button", { name: c.recovery.confirmAssembly })).toBeNull();
    newSegment = true;
    fireEvent.click(screen.getByRole("button", { name: c.recovery.checkAgain }));
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: c.recovery.confirmAssembly })).toBeNull();
    expect(calls.some((x) => x.url.endsWith("/resume/start"))).toBe(false);
  });

  it("a double press of Confirm sends one start, with one key", async () => {
    const gate: { release?: () => void } = {};
    answer = (url) => {
      if (url.endsWith("/resume/quote")) return recoveryQuote("resume");
      return liveAnswer();
    };
    const fetchMock = globalThis.fetch as unknown as Mock<(url: string, init?: RequestInit) => Promise<Response>>;
    const plain = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/resume/start")) {
        calls.push({ method: "POST", url, body: JSON.parse(String(init?.body)) });
        await new Promise<void>((r) => { gate.release = r; });
        return new Response(JSON.stringify({ start: { ok: true, id: next, replayed: false } }), { status: 200 });
      }
      return plain(url, init);
    });
    render(liveView());
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.getQuote }));
    const confirm = await screen.findByRole("button", { name: c.recovery.confirmResume });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByText(c.recovery.starting);
    expect(calls.filter((x) => x.url.endsWith("/resume/start"))).toHaveLength(1);
    await act(async () => gate.release?.());
  });

  it("insufficient credits: a blocked quote names it with a link to add credits, and offers no confirmation", async () => {
    answer = (url) => (url.endsWith("/resume/quote") ? recoveryQuote("resume", false, ["insufficient_credits"]) : liveAnswer());
    render(liveView());
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.getQuote }));
    const link = await screen.findByRole("link", { name: c.recovery.credits });
    expect(link.getAttribute("href")).toBe("/alpha/billing");
    expect(screen.queryByRole("button", { name: c.recovery.confirmResume })).toBeNull();
  });

  it("insufficient credits at start (counted refusal) drops the stored confirmation and says so", async () => {
    answer = (url) => {
      if (url.endsWith("/resume/quote")) return recoveryQuote("resume");
      if (url.endsWith("/resume/start")) return { status: 200, body: { start: { ok: false, reason: "insufficient_credits" } } };
      return liveAnswer();
    };
    render(liveView());
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.getQuote }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.confirmResume }));
    await screen.findByRole("link", { name: c.recovery.credits });
    expect(Object.keys(window.sessionStorage).filter((k) => k.startsWith("nightshift:film-recovery:"))).toHaveLength(0);
  });

  it("an unavailable model is named (no other model swapped in) and nothing can be confirmed", async () => {
    const { studioTimelineEn } = await import("../lib/i18n/studio-timeline/en");
    answer = (url) => (url.endsWith("/resume/quote")
      ? { status: 200, body: { quote: { mode: "resume", from: stopped, total: null, quoteId: null, carried: 0, startable: false, exempt: false, blockedBy: ["model_not_available"] } } }
      : liveAnswer());
    render(liveView());
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.getQuote }));
    await screen.findByText(studioTimelineEn.create.providerDown);
    expect(screen.queryByRole("button", { name: c.recovery.confirmResume })).toBeNull();
    expect(screen.queryByText(/Credits to hold/)).toBeNull();
  });

  it("an expired session while quoting offers sign-in, and the quote can be asked again", async () => {
    answer = (url) => (url.endsWith("/resume/quote") ? { status: 401, body: { error: "session_expired" } } : liveAnswer());
    render(liveView());
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.getQuote }));
    await screen.findByRole("link", { name: c.signIn });
    expect(screen.getByRole("button", { name: c.recovery.checkAgain })).toBeTruthy();
  });

  it("a retry after a lost answer that the database settles (film changed) leaves the retry state instead of looping on it", async () => {
    let attempt = 0;
    answer = (url) => {
      if (url.endsWith("/resume/quote")) return recoveryQuote("resume");
      if (url.endsWith("/resume/start")) {
        attempt += 1;
        if (attempt === 1) throw new Error("connection lost");
        return { status: 409, body: { error: "film_changed" } };
      }
      return liveAnswer();
    };
    render(liveView());
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.getQuote }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.confirmResume }));
    fireEvent.click(await screen.findByRole("button", { name: c.recovery.retryConfirmation }));
    await screen.findByRole("button", { name: c.recovery.checkAgain });
    expect(screen.queryByRole("button", { name: c.recovery.retryConfirmation })).toBeNull();
    expect(Object.keys(window.sessionStorage).filter((k) => k.startsWith("nightshift:film-recovery:"))).toHaveLength(0);
  });

  it("a blocked quote that no retry can cure links to this storyboard and to a new project, never to a support page", async () => {
    for (const word of ["assembly_not_retryable", "regional_recovery_unavailable"]) {
      cleanup();
      window.sessionStorage.clear();
      answer = (url) => (url.endsWith("/resume/quote") ? recoveryQuote(word === "assembly_not_retryable" ? "assembly" : "resume", false, [word]) : liveAnswer());
      render(liveView());
      fireEvent.click(await screen.findByRole("button", { name: c.recovery.getQuote }));
      await screen.findByText(c.recovery.reasons[word]);
      expect(c.recovery.reasons[word]).not.toMatch(/support/i);
      expect(screen.getByTestId("recovery-open-storyboard").getAttribute("href")).toBe(`/alpha/create/projects/${FILM}`);
      expect(screen.getByTestId("recovery-new-project").getAttribute("href")).toBe("/alpha/studio?shelf=projects");
    }
  });

  it("the lane's failed-assembly remedy names the panel for an admin and an owner or admin for anyone else", async () => {
    answer = () => liveAnswer();
    const v = render(liveView());
    expect((await screen.findByTestId("live-lane-remedy")).textContent).toBe(c.lane.assembly.remedyPanel);
    v.unmount();
    answer = () => liveAnswer("paused", null as unknown as string);
    render(liveView());
    expect((await screen.findByTestId("live-lane-remedy")).textContent).toBe(c.lane.assembly.remedyAskAdmin);
  });

  it("no panel for a reader the route did not name (not an owner or admin), and none while the film runs", async () => {
    answer = () => liveAnswer("paused", null as unknown as string);
    const v = render(liveView());
    await screen.findByTestId("live-lane");
    expect(screen.queryByTestId("live-film-recovery")).toBeNull();
    v.unmount();
    answer = () => liveAnswer("running");
    render(liveView());
    await screen.findByTestId("live-lane");
    expect(screen.queryByTestId("live-film-recovery")).toBeNull();
  });
});
