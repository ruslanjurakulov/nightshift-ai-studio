// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@/lib/i18n/context";
import { FilmClipSound } from "@/components/editor/FilmClipSound";
import { toDoc, toModel, type TimelineDoc } from "@/lib/editor";
import { type FilmMix } from "@/lib/editorFilmMix";
import cut from "./fixtures/film-editor-cut.json";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

function Panel() {
  const [model, apply] = useState(() => toModel({
    ...structuredClone(cut.doc) as TimelineDoc,
    film_mix: { format: 2, caption_mode: "both", dialogue: [], sound: structuredClone(cut.sound) as FilmMix["sound"] },
  }));
  const clip = model.clips[2];
  return <><FilmClipSound model={model} clip={clip} apply={apply} /><output>{JSON.stringify(toDoc(model))}</output></>;
}

describe("Film shot sound inspector", () => {
  it.each([["en", "Shot sound in the film mix"], ["ru", "Звук кадра в миксе фильма"], ["uz", "Film miksidagi kadr ovozi"]] as const)
    ("makes the role and independent level keyboard-accessible in %s", (locale, name) => {
      render(<I18nProvider locale={locale}><Panel /></I18nProvider>);
      const field = screen.getByRole("combobox", { name }) as HTMLSelectElement;
      expect(field.value).toBe("ambience");
      fireEvent.change(field, { target: { value: "dialogue" } });
      fireEvent.change(screen.getByRole("slider"), { target: { value: "50" } });
      const saved = (): TimelineDoc => JSON.parse(screen.getByRole("status").textContent!);
      expect(saved().film_mix!.sound!.stem[0]).toEqual({ clip: "v02_1", role: "dialogue" });
      expect(saved().tracks[0].clips[2]).toMatchObject({ audio: false, gain_db: -6.021 });
      fireEvent.change(field, { target: { value: "" } });
      expect(saved().film_mix!.sound!.stem).toEqual([{ clip: "v02_2", role: "ambience" }]);
      expect(screen.queryByRole("slider")).toBeNull();
      fireEvent.change(field, { target: { value: "raw" } });
      expect(saved().tracks[0].clips[2].audio).toBe(true);
      expect(saved().film_mix!.sound!.stem).toEqual([{ clip: "v02_2", role: "ambience" }]);
      fireEvent.change(field, { target: { value: "" } });
      expect(saved().tracks[0].clips[2].audio).toBe(false);
    });
});
