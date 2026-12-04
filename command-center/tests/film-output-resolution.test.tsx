// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectPanel } from "../components/films/ProjectPanel";
import { snapshotOf, useFilmProject } from "../components/films/useFilmProject";
import { FILM_MAX_RENDER_SECONDS, TARGET_SECONDS, coerceFilmView, draftWarnings, type FilmView } from "../lib/films";
import { filmStudioStrings, type FilmStudioDictionary } from "../lib/i18n/film-studio";
import { FILM, filmJson } from "./films-fixtures";

const view = (resolution: string | null) => coerceFilmView(filmJson({ resolution }))!;
const en = filmStudioStrings("en");

function Project({ initial, t = en, canEdit = true }: {
  initial: FilmView;
  t?: FilmStudioDictionary;
  canEdit?: boolean;
}) {
  const project = useFilmProject(initial, canEdit);
  return (
    <>
      <ProjectPanel
        t={t}
        film={project.view.film}
        settings={project.draft.settings}
        refs={project.draft.refs}
        limits={project.limits}
        problems={project.problems}
        readOnly={project.readOnly}
        resolutionEditable={project.resolutionEditable}
        pictures={[]}
        characters={[]}
        onSettings={project.changeSettings}
        onRefs={project.setRefs}
      />
      <button onClick={() => void project.save()} disabled={!project.dirty}>Save</button>
    </>
  );
}

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ["en", "Output resolution", "4k (unsupported)"],
  ["ru", "Разрешение фильма", "4k (не поддерживается)"],
  ["uz", "Film chiqish aniqligi", "4k (qoʻllab-quvvatlanmaydi)"],
])("names the control and visibly preserves the unsupported saved value in %s", (locale, label, legacyLabel) => {
  render(<Project initial={view("4k")} t={filmStudioStrings(locale)} />);
  const picker = screen.getByRole<HTMLSelectElement>("combobox", { name: label });
  expect(picker.value).toBe("4k");
  expect(picker.getAttribute("aria-invalid")).toBe("true");
  expect(within(picker).getByRole<HTMLOptionElement>("option", { name: legacyLabel, selected: true }).disabled).toBe(true);
  // One entry per size: 1080p is the default's own entry, never a blank "default" beside a second "1080p" (Pixel L1).
  expect([...picker.options].filter((option) => !option.disabled).map((option) => option.value)).toEqual(["720p", "768p", "1080p"]);
  // The field says what is wrong and what to do, the way the title field does (Pixel M1).
  const t = filmStudioStrings(locale);
  const said = document.getElementById(picker.getAttribute("aria-describedby") ?? "");
  expect(said?.textContent).toBe(t.canvas.resolutionNotOffered.replace("{resolution}", "4k"));
  expect(picker.closest(".fs-field")?.getAttribute("data-bad")).toBe("true");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
});

it("choosing 1080p on a project that never chose a size changes nothing to save", () => {
  render(<Project initial={view(null)} />);
  const picker = screen.getByRole<HTMLSelectElement>("combobox", { name: en.canvas.outputResolution });
  expect(picker.value).toBe("1080p");
  expect(picker.hasAttribute("aria-describedby")).toBe(false);
  fireEvent.change(picker, { target: { value: "720p" } });
  fireEvent.change(picker, { target: { value: "1080p" } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled).toBe(true);
});

it("a paused 2k project can change its output resolution, and only that, so it can be resumed (0269)", async () => {
  const initial = coerceFilmView(filmJson({ resolution: "2k", status: "paused" }))!;
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
    Response.json({ film: filmJson({ resolution: "1080p", status: "paused", version: initial.film.version + 1 }) }));
  vi.stubGlobal("fetch", fetch);
  render(<Project initial={initial} />);
  const picker = screen.getByRole<HTMLSelectElement>("combobox", { name: en.canvas.outputResolution });
  expect(picker.disabled).toBe(false);
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: en.create.titleLabel }).disabled).toBe(true);
  fireEvent.change(picker, { target: { value: "1080p" } });
  await act(async () => { fireEvent.click(screen.getByRole<HTMLButtonElement>("button", { name: "Save" })); });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ version: initial.film.version, patch: { resolution: "1080p" } });
});

it("a viewer of a paused project cannot change its resolution", () => {
  render(<Project initial={coerceFilmView(filmJson({ resolution: "2k", status: "paused" }))!} canEdit={false} />);
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: en.canvas.outputResolution }).disabled).toBe(true);
});

it("warns, without blocking a save, about a length or a size the assembly cannot make", () => {
  const scenes = Array.from({ length: 21 }, () => ({ plannedSeconds: 30 }));
  expect(draftWarnings(null, scenes)).toEqual([{ code: "over_render_limit", n: 630, max: FILM_MAX_RENDER_SECONDS }]);
  expect(draftWarnings("4k", scenes.slice(0, 20))).toEqual([{ code: "resolution_not_offered", resolution: "4k" }]);
  expect(draftWarnings("768p", scenes.slice(0, 20))).toEqual([]);
  expect(FILM_MAX_RENDER_SECONDS).toBe(600);
  expect(TARGET_SECONDS.every((s) => s <= FILM_MAX_RENDER_SECONDS)).toBe(true);
});

it("shows the default on an existing project and prevents a viewer from editing it", () => {
  render(<Project initial={view(null)} canEdit={false} />);
  const picker = screen.getByRole<HTMLSelectElement>("combobox", { name: en.canvas.outputResolution });
  expect(picker.disabled).toBe(true);
  expect(within(picker).getByRole("option", { name: en.canvas.defaultResolution, selected: true })).toBeTruthy();
});

it("retains an old local draft, updates only the explicitly edited setting, and reads the saved value", async () => {
  const initial = view("2k");
  const legacy = snapshotOf(initial);
  delete legacy.settings.resolution;
  legacy.settings.title = "Restored title";
  window.localStorage.setItem(`ns.films.pending.${FILM}`, JSON.stringify({
    v: 1, version: initial.film.version, at: Date.now(), draft: legacy,
  }));

  const replies = [
    filmJson({ resolution: "2k", title: legacy.settings.title, version: initial.film.version + 1 }),
    filmJson({ resolution: "768p", title: legacy.settings.title, version: initial.film.version + 2 }),
  ];
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => Response.json({ film: replies.shift() }));
  vi.stubGlobal("fetch", fetch);
  render(<Project initial={initial} />);
  const picker = screen.getByRole<HTMLSelectElement>("combobox", { name: en.canvas.outputResolution });
  expect(picker.value).toBe("2k");
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });

  await act(async () => { fireEvent.click(save); });
  expect(fetch.mock.calls[0][0]).toBe(`/api/films/${FILM}`);
  expect(fetch.mock.calls[0][1].method).toBe("PATCH");
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({
    version: initial.film.version, patch: { title: legacy.settings.title },
  });
  expect(picker.value).toBe("2k");

  fireEvent.change(picker, { target: { value: "768p" } });
  await act(async () => { fireEvent.click(save); });
  expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toEqual({
    version: initial.film.version + 1, patch: { resolution: "768p" },
  });
  expect(picker.value).toBe("768p");
  expect(picker.hasAttribute("aria-invalid")).toBe(false);
  expect(save.disabled).toBe(true);
});
