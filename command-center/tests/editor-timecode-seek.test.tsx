// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseSeekTimecode, TimecodeSeek } from "@/components/editor/TimecodeSeek";
import { formatTimecode } from "@/components/ui/Timecode";
import { FPS_VALUES } from "@/lib/editor";
import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries, type Locale } from "@/lib/i18n";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(cleanup);
describe("frame-addressed seek", () => {
  it.each(FPS_VALUES)("round-trips at %i frames per second", (fps) => {
    for (const frame of [0, 1, fps - 1, fps, 90 * fps + 2, 3609 * fps + 7]) {
      const sec = frame / fps;
      expect(parseSeekTimecode(formatTimecode(sec, "frames", { fps }), fps, 3610)).toBe(sec);
    }
  });

  it("rejects impossible fields, partial entries, extra text and frames past a fractional end", () => {
    const end = 4.07;
    expect(parseSeekTimecode("00:00:04:02", 30, end)).toBe(122 / 30);
    for (const bad of ["00:00:04:03", "00:00:01:30", "00:60:00:00", "00:00:60:00", "-1", "1:02", "1:2:03:04", "00:00:00:00x"]) {
      expect(parseSeekTimecode(bad, 30, end)).toBeNull();
    }
  });

  it.each(["en", "uz", "ru"] as const)("keeps an editing draft stable as playback advances and validates it in %s", (locale: Locale) => {
    const copy = dictionaries[locale].editor.core.timecode;
    const seek = vi.fn();
    const panel = (value: number, total = 10) =>
      <I18nProvider locale={locale}><TimecodeSeek value={value} total={total} fps={25} onSeek={seek} /></I18nProvider>;
    const view = render(panel(3));
    fireEvent.click(screen.getByRole("button", { name: copy.open.replace("{time}", "00:00:03:00") }));
    const box = screen.getByRole<HTMLInputElement>("textbox", { name: copy.label });
    expect(document.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, 11]);
    fireEvent.change(box, { target: { value: "00:00:08:24" } });
    view.rerender(panel(4, 7));
    expect(box.value).toBe("00:00:08:24");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toContain("00:00:07:00");
    expect(seek).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "00:00:06:24" } });
    fireEvent.click(screen.getByRole("button", { name: copy.apply }));
    expect(seek.mock.calls).toEqual([[6 + 24 / 25]]);
    const button = screen.getByRole("button");
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(seek).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByRole("button"));
  });
});
