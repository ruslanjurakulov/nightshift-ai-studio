// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildPatch, snapshotOf, useFilmProject } from "../components/films/useFilmProject";
import { coerceFilmView, filmsApi, type FilmVoice } from "../lib/films";
import { FILM, filmJson } from "./films-fixtures";

const savedVoice: FilmVoice = { source: "creative_tts", model: "speech-v1", voice_id: "speaker_b" };
const view = coerceFilmView(filmJson({ keyframe_model: "image-v1", clip_model: "archived-clip", voice: savedVoice }))!;

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe("film model and speaker settings", () => {
  it("round-trips saved choices and writes only an explicitly changed setting", () => {
    const draft = snapshotOf(view);
    expect(draft.settings).toMatchObject({ keyframeModel: "image-v1", clipModel: "archived-clip", voice: savedVoice });
    draft.settings.voice = { voice_id: "speaker_b", model: "speech-v1", source: "creative_tts" };
    expect(buildPatch(draft, view)).toEqual({});
    draft.settings.title = "Retitled";
    expect(buildPatch(draft, view)).toEqual({ title: "Retitled" });
    draft.settings.title = view.film.title;
    draft.settings.keyframeModel = "image-v2";
    draft.settings.clipModel = null;
    draft.settings.voice = { ...savedVoice, voice_id: "speaker_c" };
    expect(buildPatch(draft, view)).toEqual({
      keyframe_model: "image-v2", clip_model: null, voice: { ...savedVoice, voice_id: "speaker_c" },
    });
    draft.settings.voice = null;
    expect(buildPatch(draft, view)).toHaveProperty("voice", null);
  });

  it.each([2, 3])("recovers a version-%s legacy draft without clearing the film's saved models", (version) => {
    const settings = { title: "Offline change", language: "en", targetSeconds: 300, aspect: "16:9" };
    window.localStorage.setItem("ns.films.pending." + FILM, JSON.stringify({
      v: 1, version, at: Date.now(), draft: { settings, scenes: [], refs: [] },
    }));
    const { result } = renderHook(() => useFilmProject(view, true, filmsApi(vi.fn())));
    if (version !== view.film.version) {
      expect(result.current.draft.settings.title).toBe(view.film.title);
      act(() => result.current.applyStale());
    }
    expect(result.current.draft.settings).toMatchObject({
      ...settings, voice: savedVoice, keyframeModel: "image-v1", clipModel: "archived-clip",
    });
    expect(buildPatch(result.current.draft, view)).toEqual({ title: "Offline change" });
  });

  it("can read historical channel voices but rejects a partial speaker selection", () => {
    expect(coerceFilmView(filmJson({ voice: { source: "channel" } }))?.film.voice).toEqual({ source: "channel" });
    expect(coerceFilmView(filmJson({ voice: { source: "creative_tts", model: "speech-v1" } }))).toBeNull();
  });
});
