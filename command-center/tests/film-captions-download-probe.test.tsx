// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/x/library",
  useSearchParams: () => new URLSearchParams(),
}));

import { I18nProvider } from "@/lib/i18n/context";
import { en } from "@/lib/i18n/en";
import { ru } from "@/lib/i18n/ru";
import { uz } from "@/lib/i18n/uz";
import { AssetDownloads } from "@/components/media/AssetDownloads";
import { CAPTIONS_FILE_MAX_BYTES, vttCues, vttToSrt } from "@/lib/libraryDownload";

/**
 * Probe gaps for S4 G3 (film captions as SRT): what the PR's own tests did not
 * pin. Long films (> 1 h), every-language text, the exact size cap, header-only
 * files, en/ru/uz parity of the new keys, and the remedy a film is told when
 * its captions file was purged.
 */

const B = (s: string) => Buffer.from(s, "utf8");

describe("WebVTT to SRT: what a real film can contain", () => {
  it("cue times past one hour keep their hours (a 2 h film's last cue is not at 00:xx)", () => {
    const srt = vttToSrt(B("WEBVTT\n\n01:02:03.456 --> 01:02:05.000\nlate\n\n125:00:00.000 --> 125:00:01.001\nvery late\n"));
    expect(srt).toContain("01:02:03,456 --> 01:02:05,000");
    expect(srt).toContain("125:00:00,000 --> 125:00:01,001");
  });

  it("minutes-only timestamps (no hours) are hours zero", () => {
    expect(vttToSrt(B("WEBVTT\n\n59:59.999 --> 60:00.000\nx\n"))).toBeNull(); // 60 minutes is not a valid mm field
    expect(vttToSrt(B("WEBVTT\n\n59:58.000 --> 59:59.999\nx\n"))).toContain("00:59:58,000 --> 00:59:59,999");
  });

  it("a cue that ends where it starts, or before, refuses the whole file", () => {
    expect(vttToSrt(B("WEBVTT\n\n00:00:01.000 --> 00:00:01.000\nx\n"))).toBeNull();
    expect(vttToSrt(B("WEBVTT\n\n00:00:02.000 --> 00:00:01.000\nx\n"))).toBeNull();
  });

  it("Cyrillic, Uzbek Latin, CJK, emoji and RTL text survive byte for byte", () => {
    const lines = ["Река течёт на запад", "Daryo gʻarbga oqadi", "川は西へ流れる", "🌊 west 🌍", "النهر يجري"];
    const vtt = "WEBVTT\n\n" + lines.map((l, i) => `00:00:0${i}.000 --> 00:00:0${i}.900\n${l}`).join("\n\n") + "\n";
    const srt = vttToSrt(B(vtt));
    for (const l of lines) expect(srt).toContain(l);
  });

  it("an empty file, a header alone, a header and a NOTE, or whitespace are no subtitles (null), never an empty SRT", () => {
    for (const body of ["", "WEBVTT", "WEBVTT\n", "WEBVTT\n\nNOTE nothing here\n", "   \n\n", "﻿"]) {
      expect(vttToSrt(B(body))).toBeNull();
    }
  });

  it("a header with a title is still WebVTT", () => {
    expect(vttToSrt(B("WEBVTT - The river\n\n00:00:00.000 --> 00:00:01.000\nx\n"))).toContain("x");
  });

  it("the cap is exact: a file of exactly CAPTIONS_FILE_MAX_BYTES parses, one byte more is refused whole", () => {
    const head = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n";
    const pad = (n: number) => B(head + "x".repeat(n - Buffer.byteLength(head)));
    const at = pad(CAPTIONS_FILE_MAX_BYTES);
    expect(at.byteLength).toBe(CAPTIONS_FILE_MAX_BYTES);
    expect(vttCues(at)).not.toBeNull();
    expect(vttCues(pad(CAPTIONS_FILE_MAX_BYTES + 1))).toBeNull();
  });

  it("a multibyte character split by the cap's edge is not a decoded fragment: invalid UTF-8 refuses the file", () => {
    const full = B("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nРека\n");
    expect(vttToSrt(full.subarray(0, full.length - 2))).toBeNull();
  });
});

describe("en / ru / uz parity of the asset-download copy", () => {
  const keys = (o: Record<string, unknown>, p = ""): string[] =>
    Object.entries(o).flatMap(([k, v]) =>
      v && typeof v === "object" ? keys(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`],
    );
  const dicts = { en: en.assetDownload, ru: ru.assetDownload, uz: uz.assetDownload };

  it("the three dictionaries have the same keys, none empty", () => {
    const want = keys(dicts.en).sort();
    for (const [lang, d] of Object.entries(dicts)) {
      expect(keys(d).sort(), lang).toEqual(want);
      for (const k of want) {
        const v = k.split(".").reduce<unknown>((o, s) => (o as Record<string, unknown>)[s], d);
        expect(typeof v === "string" && v.trim() !== "", `${lang}.${k}`).toBe(true);
      }
    }
  });

  it("captions_unreadable and noFilmCaptions are translated, not English copied into ru/uz", () => {
    for (const lang of ["ru", "uz"] as const) {
      expect(dicts[lang].errors.captions_unreadable).not.toBe(dicts.en.errors.captions_unreadable);
      expect(dicts[lang].noFilmCaptions).not.toBe(dicts.en.noFilmCaptions);
    }
    expect(dicts.uz.errors.captions_unreadable).not.toMatch(/'/);
  });
});

describe("the remedy a film is told (rule 6)", () => {
  const ID = "aaaaaaaa-1111-4222-8333-444444444444";
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  for (const [lang, dict] of [["en", en], ["ru", ru], ["uz", uz]] as const) {
    it(`[${lang}] a film whose captions file was purged (410 gone) is not told to "export it again": a film master has no export`, async () => {
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "gone" }), { status: 410 }));
      render(
        <I18nProvider locale={lang}>
          <AssetDownloads assetId={ID} preview="ready" captions="film" />
        </I18nProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: dict.assetDownload.captions }));
      // The generic "gone" sentence names an export the film does not have; the person would look for a button that is not there.
      await screen.findByText(dict.assetDownload.captions + ":");
      expect(screen.queryByText(dict.assetDownload.errors.gone)).toBeNull();
      expect(screen.getByText(dict.assetDownload.filmCaptionsGone)).toBeTruthy();
    });
  }
});
