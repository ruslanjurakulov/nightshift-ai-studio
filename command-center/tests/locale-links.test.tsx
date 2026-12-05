// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

// The client half of the language URLs (docs/studio/S7_LOCALE_URLS.md): the switcher loads the same page in the
// other language rather than refreshing a URL that names the old one, the page-view beacon counts the page and not its
// language URL (the 0104 SQL list holds unprefixed paths only), and the footers link within the page's language.

const nav = vi.hoisted(() => ({ pathname: "/", push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: nav.push, refresh: nav.refresh, back: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { dictionaries } from "@/lib/i18n";
import { publicDictionary } from "@/lib/i18n/public";
import { PublicI18nProvider, localeNavigation, usePublicI18n } from "@/lib/i18n/public-context";
import { PageViewBeacon } from "@/components/site/PageViewBeacon";
import { PublicFooter } from "@/components/legal/PublicFooter";
import { LegalFooter } from "@/components/legal/LegalFooter";
import type { Locale } from "@/lib/i18n/core";

window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia;

function Switch({ to }: { to: Locale }) {
  const { setLocale } = usePublicI18n();
  return (
    <button type="button" onClick={() => setLocale(to)}>
      switch
    </button>
  );
}

function withProvider(locale: Locale, children: ReactNode) {
  return <PublicI18nProvider locale={locale} t={publicDictionary(dictionaries[locale])}>{children}</PublicI18nProvider>;
}

const assign = vi.fn();
localeNavigation.assign = assign;

beforeEach(() => {
  assign.mockReset();
  nav.push.mockReset();
  nav.refresh.mockReset();
  document.cookie = "chronos_locale=; path=/; max-age=0";
});
afterEach(cleanup);

describe("the language switcher", () => {
  // A document load, not router.push: the two URLs are one route behind the rewrite, and a soft navigation kept the old
  // language's page and <html lang> on screen (measured on a production build; see localeNavigation).
  it("on a localized page loads the same page in the new language, query and hash kept, and writes the cookie", () => {
    window.history.replaceState(null, "", "/pricing?plan=pro#faq");
    render(withProvider("en", <Switch to="ru" />));
    act(() => screen.getByRole("button").click());
    expect(assign).toHaveBeenCalledWith("/ru/pricing?plan=pro#faq");
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.refresh).not.toHaveBeenCalled();
    expect(document.cookie).toContain("chronos_locale=ru");
  });

  it("from a Russian URL to English goes to the unprefixed page", () => {
    window.history.replaceState(null, "", "/ru");
    render(withProvider("ru", <Switch to="en" />));
    act(() => screen.getByRole("button").click());
    expect(assign).toHaveBeenCalledWith("/");
    expect(document.cookie).toContain("chronos_locale=en");
  });

  it("on a page without a language URL (the sign-in flow) refreshes as before", () => {
    window.history.replaceState(null, "", "/login?next=%2Fstudio");
    render(withProvider("en", <Switch to="uz" />));
    act(() => screen.getByRole("button").click());
    expect(nav.refresh).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
  });

  // A refresh there answered from the URL's prefix again: the Russian 404 stayed Russian after choosing English.
  it("on a prefixed 404 (/ru/xyz) swaps the prefix and loads it, query and hash kept", () => {
    window.history.replaceState(null, "", "/ru/xyz?a=1#b");
    render(withProvider("ru", <Switch to="en" />));
    act(() => screen.getByRole("button").click());
    expect(assign).toHaveBeenCalledWith("/xyz?a=1#b");
    expect(nav.refresh).not.toHaveBeenCalled();
    cleanup();
    assign.mockReset();
    window.history.replaceState(null, "", "/uz/chronos/videos");
    render(withProvider("uz", <Switch to="ru" />));
    act(() => screen.getByRole("button").click());
    expect(assign).toHaveBeenCalledWith("/ru/chronos/videos");
  });

  it("never leaves the site from a prefixed 404 whose path starts with a second slash", () => {
    window.history.replaceState(null, "", "/ru//evil.example/x");
    render(withProvider("ru", <Switch to="en" />));
    act(() => screen.getByRole("button").click());
    expect(assign).toHaveBeenCalledWith("/evil.example/x");
    cleanup();
    assign.mockReset();
    render(withProvider("ru", <Switch to="uz" />));
    act(() => screen.getByRole("button").click());
    expect(assign).toHaveBeenCalledWith("/uz/evil.example/x");
  });
});

describe("the page-view beacon", () => {
  it("sends the page, not its language URL", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    nav.pathname = "/ru/pricing";
    render(<PageViewBeacon />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.path).toBe("/pricing");
    vi.unstubAllGlobals();
    nav.pathname = "/";
  });
});

describe("the footers link within the page's language", () => {
  it("PublicFooter on a Russian page points its localized links at /ru and leaves the rest alone", () => {
    const html = renderToStaticMarkup(withProvider("ru", <PublicFooter t={dictionaries.ru} />));
    for (const href of ['href="/ru"', 'href="/ru#how"', 'href="/ru/pricing"', 'href="/ru/privacy#cookies"', 'href="/ru/solutions/developers"']) {
      expect(html).toContain(href);
    }
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="https://myaccount.google.com/permissions"');
    expect(html).not.toContain('href="/pricing"');
  });

  it("PublicFooter in English is unprefixed", () => {
    const html = renderToStaticMarkup(withProvider("en", <PublicFooter t={dictionaries.en} />));
    expect(html).toContain('href="/pricing"');
    expect(html).not.toMatch(/href="\/(ru|uz)[/"#]/);
  });

  it("LegalFooter follows the provider's language", () => {
    const html = renderToStaticMarkup(withProvider("uz", <LegalFooter />));
    expect(html).toContain('href="/uz/pricing"');
    expect(html).toContain('href="/uz/privacy"');
    expect(html).toContain('href="/uz/terms"');
  });
});
