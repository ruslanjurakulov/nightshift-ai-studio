import { describe, expect, it } from "vitest";
import { appendVary, localeRoute, type LocaleRequest } from "@/lib/locale-routing";

// The decision table of docs/studio/S7_LOCALE_URLS.md §4. The middleware applies these answers; a wrong row is a
// redirect loop, a cached Russian page handed to an English visitor, or the app lost behind a language URL.

const visit = (over: Partial<LocaleRequest>): LocaleRequest => ({
  pathname: "/pricing",
  search: "",
  signedIn: false,
  navigation: true,
  cookie: undefined,
  acceptLanguage: null,
  ...over,
});

describe("/en is not a page", () => {
  it("308s /en and /en/<page> to the unprefixed URL, query kept", () => {
    expect(localeRoute(visit({ pathname: "/en" }))).toEqual({ kind: "redirect", status: 308, location: "/", personal: false });
    expect(localeRoute(visit({ pathname: "/en/pricing", search: "?a=1" }))).toEqual({
      kind: "redirect",
      status: 308,
      location: "/pricing?a=1",
      personal: false,
    });
  });

  it("answers the 404 for /en over something without a language URL", () => {
    expect(localeRoute(visit({ pathname: "/en/login" }))).toEqual({ kind: "not-found", locale: "en" });
  });
});

describe("a prefixed URL", () => {
  it("serves the page under it in that language, by rewrite", () => {
    expect(localeRoute(visit({ pathname: "/ru/pricing", cookie: "ru" }))).toEqual({
      kind: "serve",
      path: "/pricing",
      locale: "ru",
      rewrite: true,
      rememberAs: null,
    });
    expect(localeRoute(visit({ pathname: "/uz" }))).toMatchObject({ kind: "serve", path: "/", locale: "uz" });
  });

  it("remembers the language on a visit when the cookie says otherwise, never on a router fetch", () => {
    expect(localeRoute(visit({ pathname: "/ru/pricing", cookie: "en" }))).toMatchObject({ rememberAs: "ru" });
    expect(localeRoute(visit({ pathname: "/ru/pricing" }))).toMatchObject({ rememberAs: "ru" });
    expect(localeRoute(visit({ pathname: "/ru/pricing", cookie: "en", navigation: false }))).toMatchObject({ rememberAs: null });
  });

  it("is never redirected by the cookie or the browser's language: the URL decides", () => {
    expect(localeRoute(visit({ pathname: "/ru/pricing", cookie: "uz", acceptLanguage: "en" }))).toMatchObject({
      kind: "serve",
      locale: "ru",
    });
  });

  it("answers the 404 over a path that has no language URL", () => {
    for (const p of ["/ru/chronos/videos", "/ru/login", "/uz/api/v1/videos", "/ru/docs/cli", "/ru/pricing/x", "/ru/atelier"]) {
      expect(localeRoute(visit({ pathname: p })), p).toEqual({ kind: "not-found", locale: p.slice(1, 3) });
    }
  });

  it("signed in, /ru and /ru/studio mean the app: 307 to the unprefixed URL, uncached", () => {
    expect(localeRoute(visit({ pathname: "/ru", signedIn: true }))).toEqual({ kind: "redirect", status: 307, location: "/", personal: true });
    expect(localeRoute(visit({ pathname: "/uz/studio", signedIn: true, search: "?x=1" }))).toEqual({
      kind: "redirect",
      status: 307,
      location: "/studio?x=1",
      personal: true,
    });
    // A page a signed-in person may read is served in the URL's language as for anyone.
    expect(localeRoute(visit({ pathname: "/ru/pricing", signedIn: true }))).toMatchObject({ kind: "serve", locale: "ru" });
  });
});

describe("an unprefixed localized page", () => {
  it("sends a visit to the cookie's language with a 307, query kept", () => {
    expect(localeRoute(visit({ cookie: "ru", search: "?plan=pro" }))).toEqual({
      kind: "redirect",
      status: 307,
      location: "/ru/pricing?plan=pro",
      personal: true,
    });
    expect(localeRoute(visit({ pathname: "/", cookie: "uz" }))).toMatchObject({ location: "/uz" });
  });

  it("with no cookie, sends a visit to the browser's preferred language", () => {
    expect(localeRoute(visit({ acceptLanguage: "uz,en;q=0.5" }))).toMatchObject({ kind: "redirect", location: "/uz/pricing" });
    expect(localeRoute(visit({ acceptLanguage: "en-US,ru;q=0.9" }))).toMatchObject({ kind: "serve", locale: "en" });
  });

  it("a cookie that says English wins over the browser's language (no loop back to /ru after picking English)", () => {
    expect(localeRoute(visit({ cookie: "en", acceptLanguage: "ru" }))).toMatchObject({ kind: "serve", locale: "en" });
  });

  it("a junk cookie is no choice: the browser's language decides", () => {
    expect(localeRoute(visit({ cookie: "xx", acceptLanguage: "ru" }))).toMatchObject({ location: "/ru/pricing" });
  });

  it("serves a crawler (no cookie, no Accept-Language) the English page", () => {
    expect(localeRoute(visit({}))).toEqual({ kind: "serve", path: "/pricing", locale: "en", rewrite: false, rememberAs: null });
  });

  it("never redirects a router fetch, a prefetch or a non-GET: it serves the URL in the cookie's language", () => {
    // The signed-in app's <Link href="/pricing"> is a soft navigation under a Russian root layout: an English body there
    // mixed two languages on one screen.
    expect(localeRoute(visit({ cookie: "ru", navigation: false }))).toEqual({
      kind: "serve",
      path: "/pricing",
      locale: "ru",
      rewrite: false,
      rememberAs: null,
    });
    expect(localeRoute(visit({ pathname: "/", cookie: "uz", navigation: false }))).toMatchObject({ kind: "serve", locale: "uz", rewrite: false });
    // No cookie (a crawler, a first fetch), an English or a junk one: English, whatever the browser prefers.
    expect(localeRoute(visit({ navigation: false, acceptLanguage: "ru" }))).toMatchObject({ kind: "serve", locale: "en" });
    expect(localeRoute(visit({ cookie: "en", navigation: false }))).toMatchObject({ kind: "serve", locale: "en" });
    expect(localeRoute(visit({ cookie: "xx", navigation: false }))).toMatchObject({ kind: "serve", locale: "en" });
  });

  it("signed in, / and /studio are the app's: left to the gate", () => {
    expect(localeRoute(visit({ pathname: "/", cookie: "ru", signedIn: true }))).toEqual({ kind: "none" });
    expect(localeRoute(visit({ pathname: "/studio", cookie: "ru", signedIn: true }))).toEqual({ kind: "none" });
  });
});

describe("everything else is not the language routing's", () => {
  it.each(["/login", "/login/verify", "/auth/callback", "/oauth/authorize", "/api/x", "/chronos/videos", "/docs/cli", "/rux", "/i/abcdefghijklmnop"])(
    "%s → none",
    (pathname) => {
      expect(localeRoute(visit({ pathname, cookie: "ru", acceptLanguage: "ru" }))).toEqual({ kind: "none" });
    },
  );

  // Both normalise to "/", and the 307 built from them was `Location: ///`, which `new URL` rejects (a 500).
  it.each(["//", "///", "//pricing", "//ru/pricing", "//en"])("%s → none, never a redirect to a protocol-relative URL", (pathname) => {
    expect(localeRoute(visit({ pathname, cookie: "ru", acceptLanguage: "ru" }))).toEqual({ kind: "none" });
  });
});

describe("appendVary", () => {
  it("adds to an existing Vary without clobbering or duplicating it", () => {
    const h = new Headers({ Vary: "Sec-Fetch-Mode, cookie" });
    appendVary(h, ["Cookie", "Accept-Language"]);
    expect(h.get("vary")).toBe("Sec-Fetch-Mode, cookie, Accept-Language");
    const empty = new Headers();
    appendVary(empty, ["Cookie", "Accept-Language"]);
    expect(empty.get("vary")).toBe("Cookie, Accept-Language");
  });
});
