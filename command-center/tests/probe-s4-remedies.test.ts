/**
 * Probe on #1284 (S4 remedies): every settle or pause word, on every film state the live view can show it on, names a remedy
 * that exists (rule 6), an unknown word reads as unknown and never echoes the stored code (rule 5), captions_no_speech is never
 * offered as a paid re-run, and the three dictionaries carry the same, non-empty lane words.
 *
 * What would break without each block:
 *  - the matrix: a paused film told to "start again" (start_film refuses it), a draft pointed at a recovery panel nobody has,
 *    an empty remedy line, or a stored code shown on screen;
 *  - not paused: a running or finished film showing a stale pause_reason as if the run had stopped;
 *  - the recovery quote: a re-run quote whose database answer lost `assembly_retryable` (or sent it as a string) turning
 *    startable, which would let the panel spend on captions_no_speech;
 *  - Details: the assembly step's own details contradicting the lane for captions_no_speech;
 *  - parity: a key present in en and missing (or empty) in ru or uz.
 */
import { describe, expect, it, vi } from "vitest";
import { dictionaries } from "../lib/i18n";
import { assemblyReasonText, stopReasonText, takeFailureText, type AssemblyReasonWords, type RecoveryOffer } from "../lib/studio/liveLaneRows";
import { filmStop, type LiveNode } from "../lib/studio/liveGraph";
import { failureText } from "../components/studio-live/LiveView";

vi.mock("server-only", () => ({}));

const LOCALES = ["en", "ru", "uz"] as const;

// Python's film_assembly.REASONS (film_timeline's included), the orchestrator's and 0171's settle words, and words nobody wrote.
const PY_REASONS = [
  "aspect_mismatch", "assembly_crashed", "assembly_not_enabled", "asset_not_video", "asset_unavailable", "asset_unprobed",
  "caption_outside_narration", "caption_too_long", "captions_failed", "captions_missing", "captions_no_speech", "captions_unavailable",
  "clip_without_sound", "continuity_broken", "continuity_trim", "disk_low", "film_too_long", "film_unavailable", "invalid_captions",
  "invalid_film", "invalid_scene", "invalid_timeline", "lease_lost", "missing_take", "mix_silent", "music_unavailable",
  "narration_loudness", "narration_missing", "narration_outside_take", "narration_segment_missing", "narration_too_long", "no_scenes",
  "not_running", "output_mismatch", "render_degraded", "render_failed", "render_timed_out", "review_copy_missing",
  "review_copy_too_large", "scene_not_shot", "scene_too_short", "sound_mix_failed", "store_failed", "take_failed",
  "take_without_result", "too_many_audio_clips", "too_many_scenes",
];
const SETTLE = ["film_studio_off", "deadline", "takes_failed", "incomplete", "worker_unavailable", "hold_expired", "worker_lost",
  "assembly_failed", "assembly_unavailable"];
const UNKNOWN = ["gpu_on_fire", "__proto__", "constructor", "toString", "сбой_рендера", "x".repeat(5000), ""];
const ALL: (string | null)[] = [...new Set([...PY_REASONS, ...SETTLE, ...UNKNOWN]), null];
const OFFERS: RecoveryOffer[] = ["offered", "admin_only", null];

const remedies = (w: AssemblyReasonWords) => ({
  paused: new Set([w.remedyPaused, w.remedyNewProject, w.remedyOurs, w.remedyPanel, w.remedyAskAdmin]),
  draft: new Set([w.remedyDraft, w.remedyOursDraft, w.remedyDraftUnknown, w.remedyOffDraft]),
});

describe("every stop word × every film state names a remedy that exists", () => {
  for (const loc of LOCALES) {
    const w = dictionaries[loc].studioLive.lane.assembly;
    const R = remedies(w);

    it(`${loc}: paused (owner/admin, other member, page without an offer) never says start again; draft never names the panel`, () => {
      for (const r of ALL) {
        for (const rec of OFFERS) {
          for (const out of [stopReasonText(r, "paused", w, rec), assemblyReasonText(r, w, rec)]) {
            expect(out.remedy.trim().length, `${loc} ${r} ${rec}`).toBeGreaterThan(0);
            expect(R.paused.has(out.remedy), `${loc} ${r} ${rec}: ${out.remedy}`).toBe(true);
            expect(R.draft.has(out.remedy), `${loc} ${r} ${rec} paused told a draft remedy`).toBe(false);
          }
        }
        for (const rec of OFFERS) {
          const out = stopReasonText(r, "draft", w, rec);
          expect(R.draft.has(out.remedy), `${loc} ${r} draft ${rec}: ${out.remedy}`).toBe(true);
          expect([w.remedyPanel, w.remedyAskAdmin]).not.toContain(out.remedy);
        }
      }
    });

    it(`${loc}: an unknown or unrecorded word reads as unknown and the stored code never reaches the screen`, () => {
      for (const r of [...UNKNOWN, null]) {
        expect(stopReasonText(r, "paused", w).text, `${loc} ${r}`).toBe(w.stoppedGeneric);
        expect(stopReasonText(r, "draft", w)).toEqual({ text: w.stoppedGeneric, remedy: w.remedyDraftUnknown });
        expect(assemblyReasonText(r, w).text).toBe(w.generic);
      }
      for (const r of ALL) {
        if (!r) continue;
        for (const out of [stopReasonText(r, "paused", w), stopReasonText(r, "draft", w), assemblyReasonText(r, w)]) {
          expect(out.text.includes(r) && r.length > 2, `${loc} ${r} echoed`).toBe(false);
          expect(out.remedy.includes(r) && r.length > 2).toBe(false);
        }
      }
    });

    it(`${loc}: captions_no_speech never points at the panel or an admin; a transient captions_failed still does`, () => {
      for (const rec of OFFERS) {
        expect(assemblyReasonText("captions_no_speech", w, rec).remedy).toBe(w.remedyNewProject);
        expect(stopReasonText("captions_no_speech", "paused", w, rec).remedy).toBe(w.remedyNewProject);
      }
      expect(assemblyReasonText("captions_failed", w, "offered").remedy).toBe(w.remedyPanel);
      expect(assemblyReasonText("captions_failed", w, "admin_only").remedy).toBe(w.remedyAskAdmin);
      // No offer known: who can continue it, never "contact support" for a re-runnable cause (Pixel on #1284).
      expect(assemblyReasonText("captions_failed", w, null).remedy).toBe(w.remedyPaused);
    });

    it(`${loc}: film_studio_off is support on every state and every offer (a resume is refused while it is off)`, () => {
      for (const rec of OFFERS) {
        expect(stopReasonText("film_studio_off", "paused", w, rec).remedy).toBe(w.remedyOurs);
        expect(assemblyReasonText("film_studio_off", w, rec).remedy).toBe(w.remedyOurs);
        expect(stopReasonText("film_studio_off", "draft", w, rec).remedy).toBe(w.remedyOffDraft);
      }
    });

    it(`${loc}: a failed take on a paused film never carries "Try again"; on a draft it keeps its own remedy`, () => {
      const d = dictionaries[loc].studioLive;
      const words = { ...d, fmt: (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k])), assembly: w };
      for (const code of [...Object.keys(d.errors), "gpu_on_fire", null]) {
        for (const rec of OFFERS) {
          const out = takeFailureText(code, "paused", words, rec);
          expect(out.remedy && R.paused.has(out.remedy), `${loc} ${code} ${rec}`).toBe(true);
          if (code && code in d.errors) expect(out.reason).not.toBe(d.errors[code]);
        }
      }
    });
  }
});

describe("a film that did not stop shows no stop, whatever pause_reason still says", () => {
  it("running, ready, cancelled and queued films carry no stop; paused and a sent-back draft do", () => {
    for (const s of ["running", "ready", "cancelled", "queued", "archived", ""]) {
      for (const r of ["deadline", "captions_no_speech", null]) expect(filmStop(s, r, false), `${s} ${r}`).toBeNull();
    }
    expect(filmStop("paused", undefined, false)).toEqual({ reason: null, on: "paused" });
    expect(filmStop("draft", "", false)).toBeNull();
    expect(filmStop("draft", "worker_unavailable", false)).toEqual({ reason: "worker_unavailable", on: "draft" });
    expect(filmStop("paused", "captions_no_speech", true)).toBeNull();
  });
});

describe("the recovery quote never turns a re-run startable without the database's own 'retryable'", async () => {
  const { quoteForRecovery } = await import("../lib/server/film-recovery");
  const FILM = "5f000000-0000-4000-8000-000000000001";
  const QID = `fq-3-${"c".repeat(32)}`;
  const base = {
    film_id: FILM, version: 3, purpose: "resume", resumed_from: "787e1d2d-2b3f-4891-9a3a-9bf53ea39109", quote_id: QID,
    priced: true, total: 5, rerun: true, startable: true, may_start: true, exempt: false,
    lines: [{ line: "assembly" }], carried: [], blocked_by: [], refusals: [],
  };

  it("missing, null, a string or 1 is not 'true': the quote is refused as assembly_not_retryable", () => {
    for (const v of [undefined, null, "true", 1, false]) {
      const q = quoteForRecovery({ ...base, assembly_retryable: v }, FILM, 3);
      expect(q, String(v)).not.toBeNull();
      expect(q!.startable, String(v)).toBe(false);
      expect(q!.blockedBy).toContain("assembly_not_retryable");
    }
    expect(quoteForRecovery({ ...base, assembly_retryable: true }, FILM, 3)!.startable).toBe(true);
  });
});

describe("the assembly step's details agree with the lane on captions_no_speech (PR #1284's own claim)", () => {
  const node = { id: "assembly", kind: "assembly", status: "failed", error: "captions_no_speech", col: 5, row: 0 } as LiveNode;
  for (const loc of LOCALES) {
    const t = dictionaries[loc];
    const w = t.studioLive.lane.assembly;
    it(`${loc}: a paused film's failed assembly with no speech never points at the panel or an admin, nor shows the code`, () => {
      for (const rec of ["offered", "admin_only"] as const) {
        const out = failureText(t as never, node, false, "paused", rec);
        expect([w.remedyPanel, w.remedyAskAdmin], `${loc} ${rec}: ${out.remedy}`).not.toContain(out.remedy);
        expect(out.reason).not.toContain("captions_no_speech");
      }
    });
  }
});

describe("en, ru and uz carry the same studio-live words, none empty", () => {
  const leaves = (o: unknown, p = ""): Map<string, unknown> => {
    const m = new Map<string, unknown>();
    if (o && typeof o === "object" && !Array.isArray(o)) {
      for (const [k, v] of Object.entries(o)) for (const [kk, vv] of leaves(v, p ? `${p}.${k}` : k)) m.set(kk, vv);
    } else m.set(p, o);
    return m;
  };
  const en = leaves(dictionaries.en.studioLive);

  it("same keys in every language", () => {
    for (const loc of ["ru", "uz"] as const) {
      const other = leaves(dictionaries[loc].studioLive);
      expect([...other.keys()].sort(), loc).toEqual([...en.keys()].sort());
    }
  });

  it("no empty or whitespace-only string, and every placeholder of en is kept", () => {
    for (const loc of LOCALES) {
      for (const [k, v] of leaves(dictionaries[loc].studioLive)) {
        if (typeof v === "string") expect(v.trim().length, `${loc} ${k}`).toBeGreaterThan(0);
        const e = en.get(k);
        if (typeof v === "string" && typeof e === "string") {
          const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
          expect(ph(v), `${loc} ${k}`).toEqual(ph(e));
        }
      }
    }
  });

  it("every lane reason the screen knows has its sentence in all three, and the remedies differ from each other", () => {
    for (const loc of LOCALES) {
      const w = dictionaries[loc].studioLive.lane.assembly;
      expect(Object.keys(w.reasons).sort()).toEqual(Object.keys(dictionaries.en.studioLive.lane.assembly.reasons).sort());
      const all = [w.remedyPaused, w.remedyNewProject, w.remedyDraft, w.remedyOurs, w.remedyOursDraft, w.remedyDraftUnknown,
        w.remedyOffDraft, w.remedyPanel, w.remedyAskAdmin];
      expect(new Set(all).size, loc).toBe(all.length);
    }
  });
});
