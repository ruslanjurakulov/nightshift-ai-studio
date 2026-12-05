/**
 * A live film's lane as strip rows (lib/studio/liveLaneRows.ts). What would break without these: a length nobody knows drawn as a
 * number, or a planned share drawn as measured; a piece nobody can read shown done; a failure without its reason; a refresh or a
 * film switch replaying every landing; the master shown ready (with a download) before any file exists.
 */
import { describe, expect, it } from "vitest";
import { coerceTimelineFilm } from "../lib/studio/timeline";
import type { FilmReading, LiveSegment } from "../lib/studio/liveGraph";
import { liveLane, type LanePiece } from "../lib/studio/liveLane";
import { assemblyReasonText, filmLength, flightIds, landedSeconds, laneRows, masterCell, masterRow, pieceLength, recoveryOfferFor, stopReasonText, takeFailureText, type LaneRowWords, type MasterWords } from "../lib/studio/liveLaneRows";
import { filmGraph } from "../lib/studio/liveGraph";
import { fmt } from "../lib/i18n";
import { studioLiveEn, studioLiveEn as c } from "../lib/i18n/studio-live/en";
import { studioLiveRu } from "../lib/i18n/studio-live/ru";
import { studioLiveUz } from "../lib/i18n/studio-live/uz";
import { S1, S2, filmJson, sceneJson } from "./films-fixtures";

const C1 = "c1000000-0000-4000-8000-0000000000c1";
const C2 = "c2000000-0000-4000-8000-0000000000c2";
const MP4 = "f1000000-0000-4000-8000-0000000000f1";
const OTHER_FILM = "0f000000-0000-4000-8000-0000000000ff";

const take = (id: string, kind: string, status: string, over: Record<string, unknown> = {}) => ({
  id, kind, status, version: 1, shot_index: kind === "keyframe" || kind === "narration" ? 0 : 1, attempt: 1, duration_s: null, result_asset_id: null, ...over,
});
const seg = (over: Partial<LiveSegment> = {}): LiveSegment => ({
  id: "s", status: "running", assemblyStatus: "planned", assemblyAssetId: null, confirmedCredits: 40, chargedCredits: null,
  assemblyConfirmedCredits: 8, assemblyChargedCredits: null, createdAt: "2026-11-21T00:00:00Z", ...over,
});
function reading(filmOver: Record<string, unknown>, scenes: Record<string, unknown>[], extra: { takes?: unknown[]; segments?: LiveSegment[] | null; errors?: [string, string][]; pauseReason?: string } = {}): FilmReading {
  const film = coerceTimelineFilm({ ...filmJson(filmOver, scenes), takes: extra.takes ?? [] });
  if (!film) throw new Error("fixture did not coerce");
  return { film, segments: extra.segments === undefined ? [seg()] : extra.segments, money: new Map(), errors: new Map(extra.errors ?? []), pauseReason: extra.pauseReason ?? null };
}
const none = new Map<string, number>();
const failure = (code: string | null) => (code && c.errors[code] ? c.errors[code] : code ? fmt(c.failedGeneric, { code }) : c.failedNoCode);
const W: LaneRowWords = { clip: c.kinds.clip, shot: c.lane.shot, voice: c.kinds.voice, master: c.lane.master.name, state: c.lane.state, failedWith: c.lane.failedWith, failure, fmt };
const MW: MasterWords = { ...c.lane.master, failed: c.lane.state.failed, failedWith: c.lane.failedWith, fmt, assembly: c.lane.assembly };
const failedAs = (reason: string) => fmt(c.lane.failedWith, { state: c.lane.state.failed, reason });

const twoScenes = (s1: unknown[], s2: unknown[] = [], film: Record<string, unknown> = { status: "running" }, extra = {}) =>
  reading(film, [sceneJson(S1, 0, { current_version: 1, planned_seconds: 8, takes: s1 }), sceneJson(S2, 1, { current_version: 1, planned_seconds: 6, takes: s2 })], extra);

describe("lengths keep their basis all the way to the strip", () => {
  it("an unknown length is never drawn as a number: no basis is null (hatched '?'), not 0", () => {
    // A scene with no planned seconds and a take that asked for none: nobody knows its length.
    const lane = liveLane(reading({ status: "running" }, [sceneJson(S1, 0, { current_version: 1, planned_seconds: 0, takes: [take("c1", "clip", "running")] })]), none);
    expect(lane.video[0].lengthBasis).toBeNull();
    expect(laneRows(lane, W)[0].length).toBeNull();
    expect(pieceLength({ length: Number.NaN, lengthBasis: "measured" })).toBeNull();
  });

  it("the plan's share is 'planned', never 'measured'; a measured file is measured; a request stays 'requested'", () => {
    const planned = laneRows(liveLane(twoScenes([take("c1", "clip", "completed", { result_asset_id: C1 })]), none), W);
    expect(planned[0].length).toEqual({ seconds: 8, basis: "planned" });
    const measured = laneRows(liveLane(twoScenes([take("c1", "clip", "completed", { result_asset_id: C1 })]), new Map([[C1, 8]])), W);
    expect(measured[0].length).toEqual({ seconds: 8, basis: "measured" });
    const voice = laneRows(liveLane(twoScenes([], [], { status: "running" }, { takes: [take("n1", "narration", "running", { duration_s: 12 })] }), none), W).find((r) => r.track === "audio")!;
    expect(voice.length).toEqual({ seconds: 12, basis: "requested" });
  });

  it("the clock leans on no unknown: one landed piece without a length makes the made-so-far unknown, and planned is not measured", () => {
    const lane = liveLane(twoScenes([take("c1", "clip", "completed", { result_asset_id: C1 })]), none);
    expect(landedSeconds(lane)).toEqual({ seconds: 8, basis: "planned" });
    const unknown = liveLane(reading({ status: "running" }, [sceneJson(S1, 0, { current_version: 1, planned_seconds: 0, takes: [take("c1", "clip", "completed", { result_asset_id: C1 })] })]), none);
    expect(landedSeconds(unknown)).toBeNull();
  });

  it("the clock carries its weakest basis: measured only when every landed piece was measured, '~' (requested) below that", () => {
    const measured = liveLane(twoScenes([take("c1", "clip", "completed", { result_asset_id: C1 })]), new Map([[C1, 8]]));
    expect(landedSeconds(measured)).toEqual({ seconds: 8, basis: "measured" });
    // A scene with no planned seconds whose take asked for 5: its landed length is only the request.
    const requested = liveLane(reading({ status: "running" }, [sceneJson(S1, 0, { current_version: 1, planned_seconds: 0, takes: [take("c1", "clip", "completed", { result_asset_id: C1, duration_s: 5 })] })]), none);
    expect(landedSeconds(requested)).toEqual({ seconds: 5, basis: "requested" });
  });

  it("the video's length is the master's measured file once it is ready, otherwise the plan, said to be the plan", () => {
    expect(filmLength(liveLane(twoScenes([]), none))).toEqual({ seconds: 14, basis: "planned" });
    const ready = liveLane(twoScenes([], [], { status: "ready" }, { segments: [seg({ assemblyStatus: "completed", assemblyAssetId: MP4 })] }), new Map([[MP4, 13.4]]));
    expect(filmLength(ready)).toEqual({ seconds: 13.4, basis: "measured" });
    // Ready but its file not measured: still the plan, never a guess called measured.
    const unmeasured = liveLane(twoScenes([], [], { status: "ready" }, { segments: [seg({ assemblyStatus: "completed", assemblyAssetId: MP4 })] }), none);
    expect(filmLength(unmeasured)).toEqual({ seconds: 14, basis: "planned" });
  });
});

describe("states in words", () => {
  it("unknown is never 'done': a completed take with no file is not made and says unknown", () => {
    const rows = laneRows(liveLane(twoScenes([take("c1", "clip", "completed")]), none), W);
    expect(rows[0]).toMatchObject({ made: false, status: "warn", statusWords: c.lane.state.unknown });
    expect(rows[0].statusWords).not.toBe(c.lane.state.landed);
    // A finished film whose slot has no row at all: unknown too, never made.
    const ended = laneRows(liveLane(twoScenes([], [], { status: "ready" }), none), W);
    expect(ended[0]).toMatchObject({ made: false, statusWords: c.lane.state.unknown });
  });

  it("made only for a landed piece, with its own thumbnail and no one else's", () => {
    const rows = laneRows(liveLane(twoScenes([take("c1", "clip", "completed", { result_asset_id: C1 })], [take("c2", "clip", "running")]), none), W, new Map([[C1, "/thumb/c1"], [C2, "/thumb/c2"]]));
    expect(rows[0]).toMatchObject({ made: true, status: "ok", thumb: "/thumb/c1", tag: "clip-01", name: fmt(c.kinds.clip, { n: 1 }) });
    expect(rows[1]).toMatchObject({ made: false, status: "run", thumb: null, statusWords: c.lane.state.working });
  });

  it("a failed piece carries its words: the stored error's sentence, or its code when the build has none", () => {
    const known = laneRows(liveLane(twoScenes([take("c1", "clip", "failed")], [], { status: "running" }, { errors: [["c1", "timeout"]] }), none), W);
    expect(known[0].status).toBe("fail");
    expect(known[0].statusWords).toBe(fmt(c.lane.failedWith, { state: c.lane.state.failed, reason: c.errors.timeout }));
    const other = laneRows(liveLane(twoScenes([take("c1", "clip", "failed")], [], { status: "running" }, { errors: [["c1", "vendor_said_no"]] }), none), W);
    expect(other[0].statusWords).toContain("vendor_said_no");
  });

  it("a scene of two shots names each shot, in play order, with the lane's tags", () => {
    const r = reading({ status: "running" }, [sceneJson(S1, 0, { current_version: 1, planned_seconds: 8, shot_count: 2 })]);
    const rows = laneRows(liveLane(r, none), W);
    expect(rows.filter((x) => x.track === "video").map((x) => [x.tag, x.name])).toEqual([
      ["clip-01.1", fmt(c.lane.shot, { n: 1, k: 1 })],
      ["clip-01.2", fmt(c.lane.shot, { n: 1, k: 2 })],
    ]);
  });
});

describe("flights", () => {
  const before = () => liveLane(twoScenes([take("c1", "clip", "running")], [take("c2", "clip", "running")]), none);
  const after = () => liveLane(twoScenes([take("c1", "clip", "completed", { result_asset_id: C1 })], [take("c2", "clip", "running")]), none);

  it("landedIds is empty on the first reading (a load or a refresh replays nothing) and holds only the new piece on the next", () => {
    expect(flightIds(null, after())).toEqual([]);
    expect(flightIds(before(), after())).toEqual([`v:${S1}:1`]);
    // The same reading again (a poll with no change): nothing new flies.
    expect(flightIds(after(), after())).toEqual([]);
  });

  it("a film switch flies nothing, even when the new film's pieces are landed", () => {
    const other = liveLane(reading({ id: OTHER_FILM, status: "running" }, [sceneJson(S1, 0, { current_version: 1, planned_seconds: 8, takes: [take("c1", "clip", "completed", { result_asset_id: C1 })] })]), none);
    expect(flightIds(before(), other)).toEqual([]);
  });
});

describe("the master", () => {
  it("shows 'not assembled yet' for pending, and no file to download without an asset", () => {
    const lane = liveLane(twoScenes([]), none);
    expect(masterCell(lane.master)).toEqual({ state: "pending" });
    const row = masterRow(lane.master, MW)!;
    expect(row).toMatchObject({ statusWords: c.lane.master.pending, made: false, length: null, thumb: null });
  });

  it("ready only with a recorded file; a completed assembly without one is unknown, never done", () => {
    const ready = liveLane(twoScenes([], [], { status: "ready" }, { segments: [seg({ assemblyStatus: "completed", assemblyAssetId: MP4 })] }), new Map([[MP4, 14]]));
    expect(masterCell(ready.master)).toEqual({ state: "ready", assetId: MP4 });
    expect(masterRow(ready.master, MW)).toMatchObject({ made: true, statusWords: c.lane.master.ready, length: { seconds: 14, basis: "measured" } });
    const noFile = liveLane(twoScenes([], [], { status: "ready" }, { segments: [seg({ assemblyStatus: "completed" })] }), none);
    expect(masterCell(noFile.master)).toEqual({ state: "unknown" });
    expect(masterRow(noFile.master, MW)).toMatchObject({ made: false, statusWords: c.lane.master.unknown });
  });

  it("a master whose length is only the plan's shows no length: the plan is not the film's", () => {
    const lane = liveLane(twoScenes([], [], { status: "ready" }, { segments: [seg({ assemblyStatus: "completed", assemblyAssetId: MP4 })] }), none);
    expect(masterRow(lane.master, MW)!.length).toBeNull();
  });

  it.each([
    ["running", { assemblyStatus: "running" }, c.lane.master.assembling],
    ["skipped", { assemblyStatus: "skipped" }, c.lane.master.skipped],
  ] as const)("%s reads its own words", (_n, over, words) => {
    expect(masterRow(liveLane(twoScenes([], [], { status: "running" }, { segments: [seg(over)] }), none).master, MW)!.statusWords).toBe(words);
  });

  it("failed gives the reason in words, never the stored word; an unreadable assembly is unknown", () => {
    const failed = liveLane(twoScenes([], [], { status: "failed" }, { segments: [seg({ assemblyStatus: "failed" })], pauseReason: "assembly_unavailable" }), none);
    expect(masterRow(failed.master, MW)).toMatchObject({ status: "fail", statusWords: failedAs(c.lane.assembly.reasons.assembly_unavailable), made: false });
    const odd = liveLane(twoScenes([], [], { status: "failed" }, { segments: [seg({ assemblyStatus: "failed" })], pauseReason: "gpu_on_fire" }), none);
    expect(masterRow(odd.master, MW)!.statusWords).toBe(failedAs(c.lane.assembly.generic));
    expect(masterRow(odd.master, MW)!.statusWords).not.toContain("gpu_on_fire");
    const unread = liveLane(twoScenes([], [], { status: "running" }, { segments: null }), none);
    expect(masterRow(unread.master, MW)!.statusWords).toBe(c.lane.master.unknown);
  });

  it("never in the rows: the master is the strip's slot, not a track", () => {
    const lane = liveLane(twoScenes([]), none);
    expect(laneRows(lane, W).some((r: { id: string }) => r.id === (lane.master as LanePiece).id)).toBe(false);
  });
});

describe("assemblyReasonText", () => {
  const CONTRACT = [
    "assembly_failed", "assembly_unavailable", "render_failed", "render_timed_out", "render_degraded", "output_mismatch", "store_failed",
    "narration_missing", "captions_failed", "disk_low", "review_copy_missing", "review_copy_too_large", "scene_not_shot", "assembly_not_enabled",
    "film_studio_off",
  ];

  it("a known reason maps to its own sentence, in every language, never the word itself", async () => {
    const { dictionaries } = await import("../lib/i18n");
    for (const loc of ["en", "ru", "uz"] as const) {
      const w = dictionaries[loc].studioLive.lane.assembly;
      for (const r of CONTRACT) {
        const out = assemblyReasonText(r, w);
        expect(out.text, `${loc} ${r}`).toBe(w.reasons[r]);
        expect(out.text).not.toContain(r);
        expect(out.text).not.toBe(w.generic);
      }
    }
  });

  it("an unknown reason never echoes its word: the generic line instead", () => {
    for (const r of ["gpu_on_fire", "constructor", "__proto__", "toString", null]) {
      const out = assemblyReasonText(r, c.lane.assembly);
      expect(out.text).toBe(c.lane.assembly.generic);
      if (r) expect(out.text).not.toContain(r);
    }
  });

  it("the remedy is always there, for a known reason, an unknown one and none", async () => {
    const { dictionaries } = await import("../lib/i18n");
    for (const loc of ["en", "ru", "uz"] as const) {
      const w = dictionaries[loc].studioLive.lane.assembly;
      for (const r of [...CONTRACT, "gpu_on_fire", null]) expect(assemblyReasonText(r, w).remedy.length, `${loc} ${r}`).toBeGreaterThan(0);
    }
  });

  it("support only where no re-run can help; a re-runnable cause with no known offer names who can continue it, never support", () => {
    const w = c.lane.assembly;
    for (const r of ["assembly_unavailable", "assembly_not_enabled", "film_studio_off"]) {
      expect(assemblyReasonText(r, w), r).toEqual({ text: w.reasons[r], remedy: w.remedyOurs });
    }
    // Pixel on #1284: these said "contact support" while the failed clip beside them said an owner or admin can continue.
    for (const r of ["assembly_failed", "disk_low", "store_failed", "render_degraded", "output_mismatch", "render_failed", "render_timed_out", "captions_failed"]) {
      expect(assemblyReasonText(r, w), r).toEqual({ text: w.reasons[r], remedy: w.remedyPaused });
    }
    // captions_no_speech: the same narration repeats it, so only a new project (a new narration) changes it.
    expect(assemblyReasonText("captions_no_speech", w)).toEqual({ text: w.reasons.captions_no_speech, remedy: w.remedyNewProject });
    // A cause no re-run can change (lib/studio/filmReasons.ts): a new project, whatever the recovery offer.
    for (const r of ["narration_missing", "scene_not_shot"]) {
      for (const rec of ["offered", "admin_only", null] as const) {
        expect(assemblyReasonText(r, w, rec), `${r} ${rec}`).toEqual({ text: w.reasons[r], remedy: w.remedyNewProject });
      }
    }
    // Not retryable and not the person's: support, never the panel whose quote would refuse it.
    for (const r of ["review_copy_too_large", "review_copy_missing", "assembly_not_enabled", "assembly_unavailable"]) {
      for (const rec of ["offered", "admin_only", null] as const) expect(assemblyReasonText(r, w, rec).remedy, `${r} ${rec}`).toBe(w.remedyOurs);
    }
    // A film_timeline refusal with no sentence of its own reads the family's sentence, never the generic line or its code.
    for (const r of ["continuity_broken", "film_too_long", "clip_without_sound"]) {
      expect(assemblyReasonText(r, w, "offered"), r).toEqual({ text: w.timelineRefusal, remedy: w.remedyNewProject });
    }
    expect(assemblyReasonText("asset_unprobed", w, "offered")).toEqual({ text: w.timelineRefusal, remedy: w.remedyPanel });
    expect(assemblyReasonText("gpu_on_fire", w)).toEqual({ text: w.generic, remedy: w.remedyPaused });
  });

  it("never tells a paused project to 'start again': start_film refuses a paused film and no resume route exists yet", async () => {
    const { dictionaries } = await import("../lib/i18n");
    for (const loc of ["en", "ru", "uz"] as const) {
      const w = dictionaries[loc].studioLive.lane.assembly;
      for (const r of [...CONTRACT, "takes_failed", "deadline", "gpu_on_fire", null]) {
        const remedy = assemblyReasonText(r, w).remedy;
        expect([w.remedyOurs, w.remedyPaused, w.remedyNewProject], `${loc} ${r}`).toContain(remedy);
        expect(remedy).not.toBe(w.remedyDraft);
        expect(remedy).not.toBe(w.remedyOursDraft);
      }
    }
  });
});

describe("a paused run that is still settling, and a page without the panel (Pixel on #1284)", () => {
  const w = c.lane.assembly;
  const T = { ...c, fmt, assembly: w };

  it("the offer: settling until the newest segment settles; offered here or elsewhere for an owner or admin; else ask one", () => {
    expect(recoveryOfferFor("paused", { status: "running" }, "me", true)).toBe("settling");
    expect(recoveryOfferFor("paused", { status: "draining" }, null, false)).toBe("settling");
    expect(recoveryOfferFor("paused", { status: "settled" }, "me", true)).toBe("offered");
    expect(recoveryOfferFor("paused", { status: "released" }, "me", false)).toBe("offered_elsewhere");
    expect(recoveryOfferFor("paused", { status: "settled" }, null, true)).toBe("admin_only");
    expect(recoveryOfferFor("running", { status: "running" }, "me", true)).toBeNull();
    expect(recoveryOfferFor("paused", null, "me", true)).toBeNull();
  });

  it("while settling, the lane, the stop and the failed take all say the same thing: settling, then an owner or admin", () => {
    for (const r of ["deadline", "render_failed", "disk_low", "worker_lost", "takes_failed"]) {
      expect(stopReasonText(r, "paused", w, "settling").remedy, r).toBe(w.remedySettling);
      expect(assemblyReasonText(r, w, "settling").remedy, r).toBe(w.remedySettling);
    }
    expect(takeFailureText("timeout", "paused", T, "settling").remedy).toBe(w.remedySettling);
    // Never support, never the panel, for a run that will be recoverable once it settles.
    expect(w.remedySettling).not.toBe(w.remedyOurs);
    // What no re-run cures still says so while settling.
    expect(assemblyReasonText("captions_no_speech", w, "settling").remedy).toBe(w.remedyNewProject);
    expect(assemblyReasonText("review_copy_too_large", w, "settling").remedy).toBe(w.remedyOurs);
  });

  it("an owner or admin on a page without the panel is pointed at the project's Live view, in every language", async () => {
    const { dictionaries } = await import("../lib/i18n");
    for (const loc of ["en", "ru", "uz"] as const) {
      const a = dictionaries[loc].studioLive.lane.assembly;
      expect(stopReasonText("takes_failed", "paused", a, "offered_elsewhere").remedy, loc).toBe(a.remedyLiveView);
      expect(new Set([a.remedyLiveView, a.remedySettling, a.remedyPanel, a.remedyAskAdmin, a.remedyPaused, a.remedyOurs]).size, loc).toBe(6);
    }
  });
});

describe("a failed take's words depend on whether the project can still be started (Lens on #1284)", () => {
  const T = { ...c, fmt, assembly: c.lane.assembly };
  const CODES = Object.keys(c.errors);

  it("every take error has a cause-only sentence in every language", async () => {
    const { dictionaries } = await import("../lib/i18n");
    for (const loc of ["en", "ru", "uz"] as const) {
      const d = dictionaries[loc].studioLive;
      expect(Object.keys(d.errorCauses).sort(), loc).toEqual(CODES.sort());
      for (const k of CODES) expect(d.errorCauses[k].length, `${loc} ${k}`).toBeGreaterThan(0);
    }
  });

  it("on a paused project: the cause alone, never 'Try again' or 'start again', and the remedy that works today", async () => {
    const { dictionaries } = await import("../lib/i18n");
    for (const loc of ["en", "ru", "uz"] as const) {
      const d = dictionaries[loc].studioLive;
      const words = { ...d, fmt, assembly: d.lane.assembly };
      for (const code of CODES) {
        const out = takeFailureText(code, "paused", words);
        expect(out.reason, `${loc} ${code}`).toBe(d.errorCauses[code]);
        expect(out.reason).not.toBe(d.errors[code]);
        expect([d.lane.assembly.remedyPaused, d.lane.assembly.remedyOurs]).toContain(out.remedy);
      }
      expect(takeFailureText("gpu_on_fire", "paused", words).remedy).toBe(d.lane.assembly.remedyPaused);
      expect(takeFailureText(null, "paused", words)).toEqual({ reason: d.failedNoCode, remedy: d.lane.assembly.remedyPaused });
    }
    expect(takeFailureText("timeout", "paused", T).reason).not.toMatch(/try again/i);
    expect(takeFailureText("auth", "paused", T).remedy).toBe(c.lane.assembly.remedyPaused);
    expect(takeFailureText("bad_request", "paused", T).remedy).toBe(c.lane.assembly.remedyPaused);
  });

  it("on a paused project with the recovery panel: the panel or an admin, as the assembly's remedy (resume makes the failed take again)", () => {
    expect(takeFailureText("timeout", "paused", T, "offered")).toEqual({ reason: c.errorCauses.timeout, remedy: c.lane.assembly.remedyPanel });
    expect(takeFailureText("bad_request", "paused", T, "admin_only").remedy).toBe(c.lane.assembly.remedyAskAdmin);
    expect(takeFailureText("film_studio_off", "paused", T, "offered").remedy).toBe(c.lane.assembly.remedyOurs);
    expect(takeFailureText("timeout", "draft", T, "offered")).toEqual({ reason: c.errors.timeout, remedy: null });
  });

  it("on a draft or a running project: the sentence with its own remedy, as before", () => {
    for (const status of ["draft", "running", null]) {
      expect(takeFailureText("timeout", status, T)).toEqual({ reason: c.errors.timeout, remedy: null });
      expect(takeFailureText("gpu_on_fire", status, T)).toEqual({ reason: fmt(c.failedGeneric, { code: "gpu_on_fire" }), remedy: c.remedyGeneric });
    }
  });
});

describe("a run that stopped before its assembly (Probe, S4: only 'Not reached' steps, no reason)", () => {
  const STOPS = ["film_studio_off", "deadline", "takes_failed", "worker_lost", "hold_expired", "worker_unavailable", "incomplete", "captions_no_speech"];

  it("every stop word has its own sentence in every language, never the word itself", async () => {
    const { dictionaries } = await import("../lib/i18n");
    for (const loc of ["en", "ru", "uz"] as const) {
      const w = dictionaries[loc].studioLive.lane.assembly;
      for (const r of STOPS) {
        for (const on of ["paused", "draft"] as const) {
          const out = stopReasonText(r, on, w);
          expect(out.text, `${loc} ${r}`).toBe(w.reasons[r]);
          expect(out.text).not.toContain(r);
          expect(out.remedy.length, `${loc} ${r} ${on}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("film_studio_off is only a platform owner's or admin's to switch back (0198): contact support, paused or draft", () => {
    const w = c.lane.assembly;
    expect(stopReasonText("film_studio_off", "paused", w).remedy).toBe(w.remedyOurs);
    // On a draft nothing was made, so it never says "what was made stays in your library".
    expect(stopReasonText("film_studio_off", "draft", w).remedy).toBe(w.remedyOffDraft);
    expect(w.remedyOffDraft).not.toBe(w.remedyOurs);
  });

  it("a draft whose reason is unknown or unrecorded is never told to 'change what is named above': nothing is named", async () => {
    const { dictionaries } = await import("../lib/i18n");
    for (const loc of ["en", "ru", "uz"] as const) {
      const w = dictionaries[loc].studioLive.lane.assembly;
      for (const r of ["gpu_on_fire", null]) {
        expect(stopReasonText(r, "draft", w), `${loc} ${r}`).toEqual({ text: w.stoppedGeneric, remedy: w.remedyDraftUnknown });
      }
      expect(stopReasonText("takes_failed", "draft", w).remedy).toBe(w.remedyDraft);
    }
  });

  it("a paused film is never told to start again; a draft (nothing charged) is", () => {
    const w = c.lane.assembly;
    expect(stopReasonText("takes_failed", "paused", w)).toEqual({ text: w.reasons.takes_failed, remedy: w.remedyPaused });
    expect(stopReasonText("takes_failed", "draft", w)).toEqual({ text: w.reasons.takes_failed, remedy: w.remedyDraft });
    expect(stopReasonText("deadline", "paused", w).remedy).toBe(w.remedyPaused);
    expect(stopReasonText("deadline", "draft", w).remedy).toBe(w.remedyOursDraft);
    expect(stopReasonText("worker_unavailable", "draft", w).remedy).toBe(w.remedyOursDraft);
  });

  it("an unknown or unrecorded reason reads as such, never a guessed cause, and never echoes the word", () => {
    const w = c.lane.assembly;
    for (const r of ["gpu_on_fire", "__proto__", null]) {
      const out = stopReasonText(r, "paused", w);
      expect(out).toEqual({ text: w.stoppedGeneric, remedy: w.remedyPaused });
      if (r) expect(out.text).not.toContain(r);
    }
  });

  it("the lane carries the stop of a film paused before its assembly, with the stored reason", () => {
    const over = { segments: [seg({ status: "settled", assemblyStatus: "skipped" })] };
    for (const reason of ["film_studio_off", "deadline", "takes_failed"]) {
      const lane = liveLane(twoScenes([take("c1", "clip", "failed")], [], { status: "paused" }, { ...over, pauseReason: reason }), none);
      expect(lane.stop, reason).toEqual({ reason, on: "paused" });
      expect(lane.master?.state).toBe("skipped");
    }
    // Paused with no reason recorded: the stop is still shown, as "not recorded".
    expect(liveLane(twoScenes([], [], { status: "paused" }, over), none).stop).toEqual({ reason: null, on: "paused" });
  });

  it("a draft a run went back to carries its reason; a fresh draft, a running film and a failed assembly do not", () => {
    const released = { segments: [seg({ status: "released", assemblyStatus: "skipped" })] };
    expect(liveLane(twoScenes([], [], { status: "draft" }, { ...released, pauseReason: "worker_unavailable" }), none).stop).toEqual({ reason: "worker_unavailable", on: "draft" });
    expect(liveLane(twoScenes([], [], { status: "draft" }, { segments: [] }), none).stop).toBeNull();
    expect(liveLane(twoScenes([], [], { status: "running" }, { pauseReason: "deadline" }), none).stop).toBeNull();
    const failed = liveLane(twoScenes([], [], { status: "paused" }, { segments: [seg({ status: "settled", assemblyStatus: "failed" })], pauseReason: "render_failed" }), none);
    expect(failed.stop).toBeNull();
    expect(failed.master?.error).toBe("render_failed");
  });

  it("the board's assembly step carries the same stop, so its details can say why it was not reached", () => {
    const r = twoScenes([take("c1", "clip", "failed")], [], { status: "paused" }, { segments: [seg({ status: "settled", assemblyStatus: "skipped" })], pauseReason: "film_studio_off" });
    const node = filmGraph(r).nodes.find((n) => n.id === "assembly")!;
    expect(node.status).not.toBe("failed");
    expect(node.error).toBe("film_studio_off");
    expect(node.stoppedOn).toBe("paused");
    const running = filmGraph(twoScenes([], [], { status: "running" })).nodes.find((n) => n.id === "assembly")!;
    expect(running.stoppedOn).toBeUndefined();
    expect(running.error).toBeNull();
  });
  it("points at the recovery panel only for a reader it is mounted for, and at an owner or admin for anyone else (rule 6)", () => {
    for (const d of [studioLiveEn, studioLiveRu, studioLiveUz]) {
      const w = d.lane.assembly;
      for (const r of ["disk_low", "render_failed", "gpu_on_fire", null]) {
        expect(assemblyReasonText(r, w, "offered").remedy).toBe(w.remedyPanel);
        expect(assemblyReasonText(r, w, "admin_only").remedy).toBe(w.remedyAskAdmin);
      }
      // A film with no recovery on this page never hears about "this page's" panel, and is never told to start again.
      expect(assemblyReasonText("gpu_on_fire", w, null).remedy).toBe(w.remedyPaused);
      expect(assemblyReasonText("disk_low", w, null).remedy).toBe(w.remedyPaused);
      expect(new Set([w.remedyPaused, w.remedyOurs, w.remedyPanel, w.remedyAskAdmin, w.remedyNewProject]).size).toBe(5);
      // A stop before the assembly points the same way (Lens on #1284).
      expect(stopReasonText("takes_failed", "paused", w, "offered").remedy).toBe(w.remedyPanel);
      expect(stopReasonText("deadline", "paused", w, "admin_only").remedy).toBe(w.remedyAskAdmin);
      // Support only: a resume is refused while Film Studio is off.
      expect(stopReasonText("film_studio_off", "paused", w, "offered").remedy).toBe(w.remedyOurs);
      // A word no re-run can cure never points at the panel, whose quote would refuse it (assembly_not_retryable).
      for (const rec of ["offered", "admin_only", null] as const) {
        expect(assemblyReasonText("captions_no_speech", w, rec).remedy).toBe(w.remedyNewProject);
      }
      // A draft starts again with Start, whatever the offer.
      expect(stopReasonText("takes_failed", "draft", w, "offered").remedy).toBe(w.remedyDraft);
    }
  });
});
