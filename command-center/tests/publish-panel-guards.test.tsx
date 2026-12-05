// @vitest-environment jsdom
/**
 * "Publish to platforms": the reason words the worker writes for a refused or failed cross-post, in all three
 * languages. A word without a sentence shows as a bare "Failed.", so each new word is pinned here: the TikTok
 * "unaudited app" error and the pre-upload file checks. The panel only reads rows; nothing here publishes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
const readStatus = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        limit: () => query,
        abortSignal: readStatus,
      };
      return query;
    },
  }),
}));
vi.mock("@/lib/channels-client", () => ({ useChannelPath: () => (p: string) => `/chronos${p}` }));
vi.mock("@/components/videos/DownloadMenu", () => ({ DownloadMenu: () => null }));

import { I18nProvider } from "@/lib/i18n/context";
import { dictionaries } from "@/lib/i18n";
import { PublishPanel, type PublishPanelProps } from "@/components/videos/PublishPanel";
import { PUBLISH_REASONS, type PublishRequestRow } from "@/lib/publish";
import type { SocialAccount } from "@/lib/social-accounts";
import type { Locale } from "@/lib/i18n";

const LOCALES: Locale[] = ["en", "ru", "uz"];
const ACC = "3f2b8c1e-8d4a-4b7e-9a51-0c2d6e7f8a90";

const account = (platform: "instagram" | "tiktok"): SocialAccount => ({
  id: ACC,
  org_id: "org",
  platform,
  external_id: "1",
  username: "night.owl",
  display_name: null,
  avatar_url: null,
  status: "connected",
  scopes: [],
  connected_at: null,
  connected_by_email: null,
  revoked_at: null,
  auth_flow: platform === "instagram" ? "unified_login" : null,
});

const request = (over: Partial<PublishRequestRow> = {}): PublishRequestRow => ({
  id: 1,
  video_id: "vid1",
  account_id: ACC,
  target_channel_id: null,
  platform: "tiktok",
  status: "failed",
  reason: null,
  error: null,
  result_id: null,
  result_url: null,
  privacy: null,
  created_at: null,
  finished_at: null,
  ...over,
});

function panel(locale: Locale, over: Partial<PublishPanelProps> = {}) {
  const props: PublishPanelProps = {
    video: {
      video_id: "vid1",
      channel_id: "news",
      title: "T",
      privacy: "private",
      published_at: "2026-10-01T00:00:00Z",
      publish_state: "uploaded",
      review_state: "approved",
      preview_path: null,
    },
    channelName: "News",
    accounts: [account("tiktok")],
    youtube: [],
    requests: [],
    available: true,
    role: "editor",
    downloads: {} as PublishPanelProps["downloads"],
    ...over,
  };
  return render(
    <I18nProvider locale={locale}>
      <PublishPanel {...props} />
    </I18nProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  readStatus.mockReset();
});

it("lets owners choose a target by its visible name and keeps post links separate", () => {
  const t = dictionaries.en.publish;
  const published = request({ status: "published", result_url: "https://example.invalid/post" });
  panel("en", { requests: [published] });
  const checkbox = screen.getByRole<HTMLInputElement>("checkbox", { name: "@night.owl", description: /TikTok/ });
  expect(checkbox.labels?.[0]?.textContent).toBe("@night.owl");
  expect(checkbox.checked).toBe(false);

  fireEvent.click(screen.getByText("@night.owl", { exact: true }));
  expect(checkbox.checked).toBe(true);
  expect(checkbox.labels?.[0]?.contains(screen.getByRole("link", { name: t.openPost }))).toBe(false);
  expect(screen.getByText(/Already on this YouTube channel/)).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "YouTube" })).toBeNull();
});

describe("publishing status refresh", () => {
  const t = dictionaries.en;
  const active = request({ status: "uploading" });
  const desk = { channel_id: "desk", name: "Documentary Desk", avatarUrl: null, connected: true, active: true };

  it("pauses sending and preserves a selection until the latest status is confirmed", async () => {
    vi.useFakeTimers();
    readStatus.mockResolvedValueOnce({ error: { code: "temporary_failure" }, status: 503 });
    panel("en", { requests: [active], youtube: [desk] });
    const checkbox = screen.getByRole<HTMLInputElement>("checkbox", { name: desk.name });
    fireEvent.click(checkbox);
    const send = screen.getByRole("button", { name: t.publish.sendN.replace("{n}", "1") });
    expect(send.getAttribute("aria-disabled")).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    const error = screen.getByRole("alert");
    expect(error.textContent).toContain(t.publish.statusReadFailed);
    expect(screen.getByText(t.publish.status.uploading)).toBeTruthy();
    expect(send.getAttribute("aria-disabled")).toBe("true");
    expect(checkbox.checked).toBe(true);

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(readStatus).toHaveBeenCalledOnce();
    const published = request({ id: 2, status: "published", result_url: "https://example.invalid/post" });
    readStatus.mockResolvedValueOnce({ data: [published, active], error: null });
    await act(async () => { fireEvent.click(within(error).getByRole("button", { name: t.common.retry })); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(send.getAttribute("aria-disabled")).toBeNull();
    expect(checkbox.checked).toBe(true);
    expect(screen.getByRole("link", { name: t.publish.openPost }).getAttribute("href")).toBe(published.result_url);

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(readStatus).toHaveBeenCalledTimes(2);
  });

  it("hides cached publication links when access to status is denied", async () => {
    vi.useFakeTimers();
    readStatus.mockResolvedValueOnce({ error: { code: "42501" }, status: 403 });
    const published = request({ id: 2, account_id: null, target_channel_id: desk.channel_id, platform: "youtube", status: "published", result_url: "https://example.invalid/desk" });
    panel("en", { requests: [published, active], youtube: [desk], role: "viewer" });
    expect(screen.getByRole("link", { name: t.publish.openPost })).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByRole("alert").textContent).toContain(t.publish.statusReadFailed);
    expect(screen.queryByRole("link", { name: t.publish.openPost })).toBeNull();
    expect(screen.queryByText(t.publish.status.uploading)).toBeNull();
    // With the rows hidden, no target may read as never sent: each says its status could not be checked.
    expect(screen.queryByText(t.publish.youtubePrivate)).toBeNull();
    expect(screen.queryByText(t.publish.tiktokPrivate)).toBeNull();
    expect(screen.getAllByText(t.publish.targetStatusUnknown)).toHaveLength(2);
  });
});

describe("publishing read failures", () => {
  it("keeps a connected YouTube target available when the social account read fails", () => {
    const tp = dictionaries.en.publish;
    panel("en", {
      accounts: [],
      youtube: [{ channel_id: "desk", name: "Documentary Desk", avatarUrl: null, connected: true, active: true }],
      socialReadFailed: true,
    });
    const checkbox = screen.getByRole<HTMLInputElement>("checkbox", { name: "Documentary Desk" });
    expect(checkbox.disabled).toBe(false);
    expect(screen.getByRole("alert").textContent).toContain(tp.socialReadFailed);
    expect(screen.queryByText(tp.noAccounts, { exact: false })).toBeNull();
    expect(screen.queryByText(tp.notAvailable)).toBeNull();
  });

  it("offers retry and prevents choosing targets when publishing history could not load", () => {
    const tp = dictionaries.en.publish;
    panel("en", {
      available: false,
      requestsReadFailed: true,
      youtube: [{ channel_id: "desk", name: "Documentary Desk", avatarUrl: null, connected: true, active: true }],
    });
    expect(screen.getByRole("alert").textContent).toContain(tp.requestsReadFailed);
    expect(screen.getByRole("button", { name: dictionaries.en.common.retry })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Documentary Desk" })).toBeNull();
    expect(screen.queryByText(tp.notAvailable)).toBeNull();
  });
});

describe("every reason word has a sentence in en, ru and uz", () => {
  it.each(LOCALES)("%s: one non-empty sentence per word, and none without a word", (locale) => {
    const reasons = dictionaries[locale].publish.reasons as Record<string, string>;
    expect(Object.keys(reasons).sort()).toEqual([...PUBLISH_REASONS].sort());
    for (const word of PUBLISH_REASONS) expect(reasons[word].trim().length, word).toBeGreaterThan(3);
  });

  it("the three languages say it in their own words", () => {
    for (const word of PUBLISH_REASONS) {
      const en = (dictionaries.en.publish.reasons as Record<string, string>)[word];
      expect((dictionaries.ru.publish.reasons as Record<string, string>)[word], word).not.toBe(en);
      expect((dictionaries.uz.publish.reasons as Record<string, string>)[word], word).not.toBe(en);
    }
  });
});

describe("TikTok: the unaudited-app error", () => {
  const WORDS: Record<Locale, RegExp> = { en: /private TikTok account/, ru: /приватного аккаунта/, uz: /shaxsiy \(private\) akkaunt/ };

  it.each(LOCALES)("%s: the panel says to make the account private, with the worker's own detail", (locale) => {
    const detail = "tiktok init: HTTP 403, unaudited_client_can_only_post_to_private_accounts";
    panel(locale, { requests: [request({ reason: "tiktok_unaudited", error: detail })] });
    const sentence = (dictionaries[locale].publish.reasons as Record<string, string>).tiktok_unaudited;
    expect(sentence).toMatch(WORDS[locale]);
    expect(screen.getByText(`${sentence} — ${detail}`)).toBeTruthy();
    // It is a failure with a fix, not the generic "platform refused".
    expect(screen.queryByText(dictionaries[locale].publish.reasons.platform_error)).toBeNull();
  });

  it.each(LOCALES)("%s: the note under the account says the account must be private, and SELF_ONLY stays", (locale) => {
    panel(locale);
    const note = dictionaries[locale].publish.tiktokPrivate;
    expect(screen.getByText(note)).toBeTruthy();
    expect(note).toMatch({ en: /TikTok account itself to be private/, ru: /сам аккаунт TikTok был приватным/, uz: /akkauntning oʻzi ham shaxsiy/ }[locale]);
  });

  it("an unknown word still reads as the generic failure, never as the TikTok advice", () => {
    panel("en", { requests: [request({ reason: "something_else" })] });
    expect(screen.getByText(dictionaries.en.publish.reasons.worker_error)).toBeTruthy();
    expect(screen.queryByText(dictionaries.en.publish.reasons.tiktok_unaudited)).toBeNull();
  });
});

describe("Instagram through Unified Login (0204)", () => {
  it.each(LOCALES)("%s: an old Instagram Login account is shown as needing a reconnect and cannot be ticked", (locale) => {
    const old = { ...account("instagram"), auth_flow: null };
    panel(locale, { accounts: [old] });
    expect(screen.getByText(dictionaries[locale].publish.reconnect)).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "@night.owl" }) as HTMLInputElement).disabled).toBe(true);
  });
  it("a Unified Login account can be ticked", () => {
    panel("en", { accounts: [account("instagram")] });
    expect((screen.getByRole("checkbox", { name: "@night.owl" }) as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText(dictionaries.en.publish.reconnect)).toBeNull();
  });
  it.each(LOCALES)("%s: a partial post reads as partial, with the worker's detail, never as a clean success", (locale) => {
    const detail = "instagram config_issue: CAPTION_NOT_ATTACHED";
    panel(locale, {
      accounts: [account("instagram")],
      requests: [request({ platform: "instagram", status: "published", reason: "published_partially", error: detail, result_id: "M1" })],
    });
    expect(screen.getByText(`${dictionaries[locale].publish.reasons.published_partially} — ${detail}`)).toBeTruthy();
  });
  it.each(LOCALES)("%s: a missing permission is named with its remedy, not the generic platform failure", (locale) => {
    panel(locale, { accounts: [account("instagram")], requests: [request({ platform: "instagram", reason: "ig_permission_missing" })] });
    const sentence = dictionaries[locale].publish.reasons.ig_permission_missing;
    expect(screen.getByText(sentence)).toBeTruthy();
    expect(sentence).toMatch({ en: /Meta configuration/, ru: /конфигурацию Meta/, uz: /Meta konfiguratsiyasi/ }[locale]);
    expect(screen.queryByText(dictionaries[locale].publish.reasons.platform_error)).toBeNull();
  });
});

describe("the pre-upload file checks", () => {
  const WORDS = ["unreadable_video", "bad_codec", "bad_audio", "bad_framerate", "too_wide", "bad_resolution", "not_faststart"] as const;
  const KEY: Record<(typeof WORDS)[number], Record<Locale, RegExp>> = {
    unreadable_video: { en: /could not be read/, ru: /не удалось прочитать/, uz: /oʻqib boʻlmadi/ },
    bad_codec: { en: /picture format/, ru: /формат изображения/, uz: /tasvir formatini/ },
    bad_audio: { en: /AAC/, ru: /AAC/, uz: /AAC/ },
    bad_framerate: { en: /23 to 60/, ru: /23–60/, uz: /23–60/ },
    too_wide: { en: /1920/, ru: /1920/, uz: /1920/ },
    bad_resolution: { en: /360 to 4096/, ru: /360 до 4096/, uz: /360 dan 4096/ },
    not_faststart: { en: /index/, ru: /индекс/, uz: /indeks/ },
  };

  it.each(LOCALES)("%s: a refusal shows its own sentence and the worker's detail, as a refusal", (locale) => {
    for (const word of WORDS) {
      cleanup();
      const detail = `the file says ${word}`;
      panel(locale, { requests: [request({ platform: "instagram", status: "refused", reason: word, error: detail })] });
      const sentence = (dictionaries[locale].publish.reasons as Record<string, string>)[word];
      expect(sentence, word).toMatch(KEY[word][locale]);
      expect(screen.getByText(`${sentence} — ${detail}`), word).toBeTruthy();
      expect(screen.getByText(dictionaries[locale].publish.status.refused), word).toBeTruthy();
    }
  });
});

describe("the Channels page note", () => {
  it.each(LOCALES)("%s: names the private-account requirement", (locale) => {
    const note = dictionaries[locale].socialAccounts.tiktokPrivateNote;
    expect(note).toMatch({ en: /private TikTok account/, ru: /приватного аккаунта/, uz: /shaxsiy akkauntdan/ }[locale]);
    expect(note).toContain("SELF_ONLY");
  });
});
