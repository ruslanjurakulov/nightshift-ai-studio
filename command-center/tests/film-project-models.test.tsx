// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { FilmModelSettings } from "@/components/films/FilmModelSettings";
import { filmStudioEn as t } from "@/lib/i18n/film-studio/en";
import { fmt } from "@/lib/i18n";
import { en } from "@/lib/i18n/en";
import { VOICES } from "@/lib/voices";
import { coerceModels, withTiers } from "@/lib/creative/studio";
import { filmModelChoices } from "@/lib/films-models";
import type { SettingsDraft } from "@/lib/films";

vi.mock("@/lib/i18n/context", () => ({ useI18n: () => ({ t: en, fmt, locale: "en" }) }));
const row = (id: string, cap: string, languages?: string[]) => ({
  id, display_name: id + " model", provider: "elevenlabs", availability: "ga", verified_at: "2026-01-01",
  capabilities: [cap], spec: { languages },
});
const rows = [
  row("image", "t2i"), row("edit-only", "edit"), row("motion", "i2v"), row("seedance-pro", "i2v"),
  row("speech", "tts", ["en", "uz"]), row("another", "tts", ["ru"]), { ...row("unrelated", "tts", ["uz"]), provider: "other" },
];
const models = filmModelChoices(withTiers(coerceModels(rows), rows));
const settings: SettingsDraft = { title: "Test", language: "uz", aspect: "16:9", targetSeconds: 30 };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("project production models", () => {
  it("only offers models for the project's actual jobs and commits voice and model together", () => {
    const onSettings = vi.fn();
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetch);
    render(<FilmModelSettings t={t} models={models} settings={settings} readOnly={false} onSettings={onSettings} />);
    const image = screen.getByLabelText(t.models.keyframe);
    const clip = screen.getByLabelText(t.models.clip);
    const speech = screen.getByLabelText(t.models.voiceModel);
    expect(within(image).getAllByRole("option").map((e) => e.textContent)).toEqual([t.models.unset, "image model"]);
    expect(within(clip).getAllByRole("option").map((e) => e.textContent)).toEqual([t.models.unset, "motion model"]);
    expect(within(speech).getAllByRole("option").map((e) => e.textContent)).toEqual([t.models.unset, "speech model"]);
    fireEvent.change(clip, { target: { value: "motion" } });
    expect(onSettings).toHaveBeenCalledWith({ clipModel: "motion" }, "clipModel");
    expect(fetch).not.toHaveBeenCalled();
    onSettings.mockClear();
    fireEvent.change(speech, { target: { value: "speech" } });
    expect(onSettings).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]).toContain("/api/creative/voices");
    fireEvent.change(screen.getByRole("combobox", { name: t.models.speaker }), { target: { value: VOICES[0].id } });
    expect(onSettings).toHaveBeenCalledExactlyOnceWith({ voice: { source: "creative_tts", model: "speech", voice_id: VOICES[0].id } }, "voice");
  });

  it("distinguishes a failed read from an empty catalogue and preserves a saved choice", () => {
    const onSettings = vi.fn();
    const props = { t, settings: { ...settings, keyframeModel: "retired", voice: { source: "channel" } as const }, readOnly: false, onSettings };
    const view = render(<FilmModelSettings {...props} models={null} />);
    const image = screen.getByLabelText(t.models.keyframe) as HTMLSelectElement;
    expect(image.disabled).toBe(true);
    expect(image.selectedOptions[0].textContent).toBe(`retired · ${t.models.savedChoice}`);
    expect(screen.queryByText(t.models.noClip)).toBeNull();
    expect(screen.getByText(t.models.loadFailed)).toBeTruthy();
    view.rerender(<FilmModelSettings {...props} models={[]} />);
    expect(image.selectedOptions[0].textContent).toBe(`retired · ${t.models.unavailable}`);
    expect(screen.getByText(t.models.noClip)).toBeTruthy();
    expect(screen.getByText(t.models.channelHint)).toBeTruthy();
    expect(onSettings).not.toHaveBeenCalled();
    fireEvent.change(image, { target: { value: "" } });
    expect(onSettings).toHaveBeenCalledExactlyOnceWith({ keyframeModel: null }, "keyframeModel");
  });

  it("tags a leaving Default voice in December, and from 1 Jan 2027 names a saved retired speaker and no longer offers it", () => {
    const GEORGE = "JBFqnCBsd6RMkjVDRZzb"; // an ElevenLabs Default voice (lib/voiceRetirement)
    const onSettings = vi.fn();
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const saved = { ...settings, voice: { source: "creative_tts", model: "speech", voice_id: GEORGE } as const };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-31T23:59:59Z"));
    const view = render(<FilmModelSettings t={t} models={models} settings={saved} readOnly={false} onSettings={onSettings} />);
    expect(screen.getByText(fmt(t.models.speakerLeaving, { name: "George" }))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t.models.changeSpeaker }));
    const leaving = within(screen.getByRole("combobox", { name: t.models.speaker })).getAllByRole("option").map((e) => e.textContent);
    expect(leaving).toContain(`George · ${t.models.speakerLeavingTag}`);
    view.unmount();

    vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
    render(<FilmModelSettings t={t} models={models} settings={saved} readOnly={false} onSettings={onSettings} />);
    expect(screen.getByRole("alert").textContent).toBe(fmt(t.models.speakerRetired, { name: "George" }));
    fireEvent.click(screen.getByRole("button", { name: t.models.changeSpeaker }));
    const speaker = screen.getByRole("combobox", { name: t.models.speaker }) as HTMLSelectElement;
    expect(within(speaker).getAllByRole("option").map((e) => e.textContent).some((x) => x?.startsWith("George"))).toBe(false);
    // Nothing is chosen in its place: the select reads "Choose a speaker" and nothing was saved.
    expect(speaker.value).toBe("");
    expect(onSettings).not.toHaveBeenCalled();
  });

  it("keeps editor actions closed for a viewer or a locked model", () => {
    const onSettings = vi.fn();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const locked = models.map((m) => m.id === "motion" ? { ...m, lock: "adult_only" as const } : m);
    render(<FilmModelSettings t={t} models={locked} settings={{ ...settings, voice: { source: "creative_tts", model: "speech", voice_id: VOICES[0].id } }} readOnly onSettings={onSettings} />);
    expect(screen.getAllByRole("combobox").every((e) => (e as HTMLSelectElement).disabled)).toBe(true);
    expect((within(screen.getByLabelText(t.models.clip)).getByText(/motion model/) as HTMLOptionElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: t.models.changeSpeaker })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
