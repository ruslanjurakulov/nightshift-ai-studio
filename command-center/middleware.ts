import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { SUPABASE_ANON_KEY, SUPABASE_URL, isSupabaseConfigured } from "@/lib/config";
import {
  ALL_CHANNELS_SLUG,
  CHANNEL_COOKIE,
  CHANNEL_HEADER,
  PATH_HEADER,
  SEARCH_HEADER,
  isSection,
  isUnknownRootPath,
} from "@/lib/channels";
import {
  SIGNED_MEDIA_PREFIX,
  gateDecision,
  isPublicApiPath,
  isPublicFontPath,
  isReviewLinkPath,
  isSignedMediaPath,
  isUnknownDocsPath,
  isUnknownSolutionPath,
  isWelcomePath,
} from "@/lib/public-paths";
import { authorizeReturnPath } from "@/lib/oauth/authorize";
import { safeNextPath, studioNext } from "@/lib/safe-redirect";
import { zombieRedirect } from "@/lib/studioRoutes";
import { hardenSessionCookie } from "@/lib/supabase/cookie-options";
import { conceptDecision, conceptsEnabled } from "@/lib/concepts";
import { devPageDecision, devPagesEnabled } from "@/lib/dev-pages";
import { customVoiceDecision, customVoiceEnabled } from "@/lib/custom-voice";
import { ENROL_PATH, MFA_VERIFY_PATH, isEnrolOnlyPath, parseAdminMfaMode } from "@/lib/security/admin-mfa";
import { mfaMiddlewareAction, type MfaMiddlewareClient } from "@/lib/security/mfa-middleware";
import { buildCsp, cspHeaderName, cspMode, makeNonce, reportUri } from "@/lib/security/csp";
import { stripMiddlewareOwnedHeaders } from "@/lib/security/internal-headers";
import {
  FRAME_SRC_HEADER,
  VIEW_COOKIE,
  frameSrcFor,
  framedBySelf,
  parseViewChoice,
} from "@/lib/view-mode";
import { isBrowserNavigation } from "@/lib/browser-navigation";
import { LOCALE_COOKIE } from "@/lib/i18n/core";
import { LOCALE_HEADER } from "@/lib/i18n/locale-path";
import { LOCALE_VARY, appendVary, localeRoute, type LocaleRoute } from "@/lib/locale-routing";

/** Next's own route for app/not-found.tsx (it is what an unmatched URL renders). */
const NOT_FOUND_PATH = "/_not-found";

/**
 * Which channel a URL is about, and where a URL that does not say lands.
 *
 * Every screen lives at `/{channel}/{section}` — `/chronos/videos`,
 * `/all-channels/analytics` — so a URL carries the whole view. Paste one and it
 * opens on the same channel and the same screen, in any tab, on any machine.
 *
 * That only works if the channel is read from the path rather than from a
 * cookie, and Server Components cannot see route params from a shared helper.
 * So the segment is resolved here, once, and passed inward as a request header.
 *
 * A URL with no channel — "/" or an old `/videos` link — is redirected rather
 * than guessed at, using the cookie as a memory of the channel last viewed.
 * The redirect is what makes the address bar honest: you always end up looking
 * at a URL that says what you are looking at.
 */
function channelRedirect(request: NextRequest): URL | null {
  const path = request.nextUrl.pathname;
  const first = path.split("/")[1] ?? "";
  if (path !== "/" && !isSection(first)) return null;

  const remembered = request.cookies.get(CHANNEL_COOKIE)?.value;
  // A remembered channel that is now a section name is not a channel, and an
  // unset cookie is not an error — both mean "every channel".
  const slug = remembered && !isSection(remembered) ? remembered : ALL_CHANNELS_SLUG;

  const url = request.nextUrl.clone();
  // With no channel remembered, "/" goes to the bare every-channel segment:
  // its index page lands on the first channel (app/(app)/[channel]/page.tsx),
  // so nobody starts on a roll-up they did not ask for.
  // "/" goes to the channel's index, which picks the viewer's landing
  // (operator: Command Center; customer: Studio) — middleware cannot tell them apart.
  url.pathname = path === "/" ? `/${slug}` : `/${slug}${path}`;
  return url;
}

/**
 * Every response gets the Content-Security-Policy (lib/security/csp.ts), with
 * a nonce minted for this request. The policy goes on the REQUEST too: that is
 * where Next looks for the nonce to stamp on the scripts it renders, and every
 * NextResponse.next({ request }) below forwards it. The signed media file
 * route is left alone: it answers with its own, stricter policy
 * (`default-src 'none'; sandbox`), and a second policy is not needed there.
 */
export async function middleware(request: NextRequest) {
  // The channel, path, search, phone-frame and CSP request headers are ours alone (lib/security/internal-headers.ts):
  // whatever a client sent under those names is dropped before anything is decided, so every return below, early or
  // not, forwards only values this function set. A spoofed `x-nightshift-channel` once reached /pricing untouched.
  stripMiddlewareOwnedHeaders(request.headers);
  // The Mobile / Desktop view (lib/view-mode.ts): the header the layout reads to draw the phone frame.
  const fetchDest = request.headers.get("sec-fetch-dest");
  const pathname = request.nextUrl.pathname;
  const frameSrc = frameSrcFor({
    choice: parseViewChoice(request.cookies.get(VIEW_COOKIE)?.value),
    fetchDest,
    pathname,
    search: request.nextUrl.search,
  });
  if (frameSrc) request.headers.set(FRAME_SRC_HEADER, frameSrc);
  const byself = framedBySelf({ fetchDest, fetchSite: request.headers.get("sec-fetch-site"), pathname });

  const response = await respond(request, { frameSelf: frameSrc !== null, framedBySelf: byself });

  if (byself) {
    // Our own page, framing itself: the one case the static DENY (next.config.ts) is lifted. A page on another
    // site sends Sec-Fetch-Site: cross-site and keeps DENY; so does everything the browser did not mark as a frame.
    response.headers.set("X-Frame-Options", "SAMEORIGIN");
    // The enforcing mode carries frame-ancestors in its full policy (buildCsp); in any other mode only the
    // config's `frame-ancestors 'none'` is enforced, so it is replaced by the same directive with 'self'.
    if (cspHeaderName(cspMode(process.env.CSP_MODE)) !== "Content-Security-Policy") {
      response.headers.set("Content-Security-Policy", "frame-ancestors 'self'");
    }
  }
  return response;
}

async function respond(request: NextRequest, frame: { frameSelf: boolean; framedBySelf: boolean }) {
  if (request.nextUrl.pathname.startsWith(SIGNED_MEDIA_PREFIX)) return gate(request);
  const header = cspHeaderName(cspMode(process.env.CSP_MODE));
  if (!header) return gate(request);
  const report = reportUri(process.env.CSP_REPORT_URI);
  const policy = buildCsp({
    nonce: makeNonce(),
    supabaseUrl: SUPABASE_URL,
    dev: process.env.NODE_ENV === "development",
    reportUri: report,
    frameSelf: frame.frameSelf,
    framedBySelf: frame.framedBySelf,
  });
  request.headers.set(header, policy);
  const response = await gate(request);
  response.headers.set(header, policy);
  if (report) response.headers.set("Reporting-Endpoints", `csp="${report}"`);
  return response;
}

/**
 * Refreshes the Supabase auth session on every request and gates the app: an
 * unauthenticated visitor is sent to /login, except on the public landing,
 * Privacy, Terms and Pricing pages and the sign-up flow. When Supabase isn't configured we let requests
 * through so the pages can render the NOT CONFIGURED state.
 */
/** The public 404, rendered in place with its status. `request` carries the CSP nonce on. */
function notFoundResponse(request: NextRequest): NextResponse {
  return NextResponse.rewrite(new URL(NOT_FOUND_PATH, request.url), { request, status: 404 });
}

/** Mirrors writeLocaleCookie (lib/i18n/public-context.tsx): one cookie, whichever side wrote it last. */
const LOCALE_COOKIE_OPTIONS = { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" } as const;

/** The language decision for this request (lib/locale-routing.ts), from what the request carries. */
function routeLocale(request: NextRequest, signedIn: boolean): LocaleRoute {
  return localeRoute({
    pathname: request.nextUrl.pathname,
    search: request.nextUrl.search,
    signedIn,
    navigation: isBrowserNavigation(request),
    cookie: request.cookies.get(LOCALE_COOKIE)?.value,
    acceptLanguage: request.headers.get("accept-language"),
  });
}

/**
 * Applies a language decision, or returns null for "none" (the gate decides). `carry` is the response holding any auth
 * cookies the Supabase client refreshed; they reach the browser whatever is answered. A served page is handed on with
 * `{ request: { headers } }` built from the request, so the CSP nonce (set on the request in respond()) comes along.
 */
function localeResponse(request: NextRequest, route: LocaleRoute, carry: NextResponse | null): NextResponse | null {
  if (route.kind === "none") return null;
  let answer: NextResponse;
  if (route.kind === "redirect") {
    answer = NextResponse.redirect(new URL(route.location, request.nextUrl.origin), route.status);
    if (route.personal) {
      answer.headers.set("Cache-Control", "private, no-store");
      appendVary(answer.headers, LOCALE_VARY);
    }
  } else if (route.kind === "not-found") {
    request.headers.set(LOCALE_HEADER, route.locale);
    answer = notFoundResponse(request);
  } else {
    const headers = new Headers(request.headers);
    headers.set(LOCALE_HEADER, route.locale);
    if (route.rewrite) {
      const url = request.nextUrl.clone();
      url.pathname = route.path;
      answer = NextResponse.rewrite(url, { request: { headers } });
    } else {
      answer = NextResponse.next({ request: { headers } });
    }
    if (route.rememberAs) answer.cookies.set(LOCALE_COOKIE, route.rememberAs, LOCALE_COOKIE_OPTIONS);
    appendVary(answer.headers, LOCALE_VARY);
  }
  carry?.cookies.getAll().forEach((c) => answer.cookies.set(c));
  return answer;
}

/** What a retryable auth failure looks like: the auth server did not answer (offline, 5xx), as opposed to "no session". */
function authUnavailable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { name?: unknown; status?: unknown };
  if (e.name === "AuthRetryableFetchError") return true;
  return typeof e.status === "number" && (e.status === 0 || e.status >= 500);
}

/** The answer depends on how the request was made, so a cache must not hand one kind's answer to the other. */
const VARY_FETCH = "Sec-Fetch-Mode, Sec-Fetch-Dest";

async function gate(request: NextRequest): Promise<NextResponse> {
  // The Atelier concept prototypes (lib/concepts.ts): a separate namespace,
  // decided before the gate and only for it. Off, every path under /atelier is
  // the public 404; on, exactly three URLs are served, noindex. Nothing here
  // touches the matcher, gateDecision() or the public-path lists.
  const concept = conceptDecision(request.nextUrl.pathname, conceptsEnabled());
  if (concept === "hide") return notFoundResponse(request);
  if (concept === "serve") {
    const served = NextResponse.next({ request });
    served.headers.set("X-Robots-Tag", "noindex, nofollow");
    return served;
  }
  // The CLI and Skills pages (lib/dev-pages.ts): public only while DEV_CLI_PAGE=1.
  // Off, exactly those two paths are the public 404 — signed in or out, with or
  // without a backend; on, they are public pages like /docs/api. Decided here,
  // for these two exact strings only: the matcher, gateDecision() and the
  // public-path lists are untouched (BR-H-001).
  const devPage = devPageDecision(request.nextUrl.pathname, devPagesEnabled());
  if (devPage === "hide") return notFoundResponse(request);
  if (devPage === "serve") return NextResponse.next({ request });
  // The custom voice page (lib/custom-voice.ts): CUSTOM_VOICE_ENABLED=1 or the public 404, decided here, before the auth gate and
  // before any Supabase call, so a request with the flag off asks the database nothing. On, the gate below decides as usual.
  if (customVoiceDecision(request.nextUrl.pathname, customVoiceEnabled()) === "hide") return notFoundResponse(request);
  // The public pages' two self-hosted font files, by exact name: static, public,
  // and on the critical path of a Russian page's first paint.
  if (isPublicFontPath(request.nextUrl.pathname)) return NextResponse.next({ request });
  if (!isSupabaseConfigured) {
    // No backend, so no account and no app to show. A built site answers every
    // app URL with the public 404 — never the app's frame or its setup notice
    // (env-var names, vendor names). API routes answer for themselves, and
    // `next dev` keeps the setup notice for whoever is wiring the site up.
    // Language URLs work without a backend too; nobody can be signed in, so `/ru` is the landing in Russian.
    const localized = localeResponse(request, routeLocale(request, false), null);
    if (localized) return localized;
    const path = request.nextUrl.pathname;
    if (
      process.env.NODE_ENV === "production" &&
      !path.startsWith("/api/") &&
      gateDecision(path, false) === "to-login"
    ) {
      return notFoundResponse(request);
    }
    // `{ request }` so the page still receives the CSP nonce set above.
    return NextResponse.next({ request });
  }
  // The public API authenticates its own bearer key (lib/public-paths.ts);
  // there is no session to refresh and nothing to redirect. `{ request }` even so: a bare next() forwards the
  // client's ORIGINAL headers, so the strip at the top of middleware() would not reach the handler.
  if (isPublicApiPath(request.nextUrl.pathname)) return NextResponse.next({ request });
  // A signed media link carries its own authorization (lib/server/media.ts).
  if (isSignedMediaPath(request.nextUrl.pathname)) return NextResponse.next({ request });
  // A review link carries its own authorization too (its token, checked by the database): no session to
  // refresh, and none to spend a round trip on for every range a phone asks for.
  if (isReviewLinkPath(request.nextUrl.pathname)) return NextResponse.next({ request });

  let response = NextResponse.next({ request });

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, hardenSessionCookie(options)),
        );
      },
    },
  });

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  // The public pages' language URLs (lib/locale-routing.ts). Decided after the session lookup because signed in, `/ru`
  // and `/ru/studio` mean the app; every localized page is "pass" for the gate below, so nothing it would have done
  // (the second factor, the channel) is skipped. Any other URL gets "none" and goes on unchanged.
  const localized = localeResponse(request, routeLocale(request, Boolean(user)), response);
  if (localized) return localized;

  // Only /login, /signup, the auth callback and the public pages (landing,
  // Privacy, Terms, Pricing) are reachable signed out; see lib/public-paths.ts
  // for why the match is exact.
  const decision = gateDecision(request.nextUrl.pathname, Boolean(user), request.nextUrl.search);
  // A signed-out visitor who mistyped a URL (/blog, /about) gets the 404, not a
  // sign-in form for a page that was never there. The rewrite serves only the
  // root not-found page: no layout of the app runs, nothing is read.
  if (
    decision === "to-login" &&
    (isUnknownRootPath(request.nextUrl.pathname) ||
      isUnknownSolutionPath(request.nextUrl.pathname) ||
      isUnknownDocsPath(request.nextUrl.pathname))
  ) {
    return notFoundResponse(request);
  }
  // A signed-out CALL to an API route is answered, not redirected. A fetch() follows a 307 to /login and gets the
  // sign-in page back as a 200, so a client that only looks at `res.ok` reports a success that never happened (a
  // refresh, a recorded payment, a price). 401 JSON is what every route already answers once it is reached.
  // A browser NAVIGATION to an API-shaped URL (the YouTube connect link, a download link) keeps the redirect: the
  // person sees the sign-in page, not raw JSON. Anything that is not a navigation (fetch, XHR, curl, every non-GET)
  // is a call. When the auth server itself did not answer (offline, 5xx), "no user" is not "signed out": the call gets
  // 503 auth_unavailable, which a client words as a server problem, not as an ended session.
  const apiPath = request.nextUrl.pathname.startsWith("/api/");
  if (decision === "to-login" && apiPath && !isBrowserNavigation(request)) {
    const answer = authUnavailable(userError)
      ? NextResponse.json({ error: "auth_unavailable" }, { status: 503, headers: { "cache-control": "no-store" } })
      : NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: { "cache-control": "no-store" } });
    answer.headers.set("Vary", VARY_FETCH);
    response.cookies.getAll().forEach((c) => answer.cookies.set(c));
    return answer;
  }
  if (decision === "to-login" || decision === "to-home") {
    const url = request.nextUrl.clone();
    url.pathname = decision === "to-login" ? "/login" : "/";
    // An AI app's connection request comes back to itself after sign-in. The
    // login page only honours a return path of exactly this shape
    // (lib/safe-redirect.ts safeLoginReturn), so this is no open redirect.
    const { pathname, search } = request.nextUrl;
    const [, root, section] = pathname.split("/");
    if (decision === "to-login" && pathname === "/oauth/authorize") {
      url.search = `?next=${encodeURIComponent(authorizeReturnPath(request.nextUrl.search))}`;
    } else if (decision === "to-login" && !apiPath && (root === "owner" || root === "owner-analytics" || section === "owner-analytics")) {
      // Keep the report and its filters together when the session expires before it loads.
      url.search = `?next=${encodeURIComponent(safeNextPath(pathname + search, pathname))}`;
    }
    // Signed in on /login or /signup with a Studio form to come back to (the landing's idea box, a sample's "Try this prompt"):
    // the static landing cannot know who is signed in, so it always links through sign-up, and "/" would lose the form. Only the
    // one Studio shape sign-up itself carries passes (lib/safe-redirect.ts studioNext), so this is no open redirect; the Studio
    // URL then goes through this gate, the second-factor check included, like any other.
    const studioBack = decision === "to-home" ? studioNext(request.nextUrl.searchParams.get("next")) : null;
    const redirect = NextResponse.redirect(studioBack ? new URL(studioBack, request.nextUrl.origin) : url);
    // An API-shaped URL is answered by how it was asked for (above), so its redirect varies the same way.
    if (apiPath) redirect.headers.set("Vary", VARY_FETCH);
    return redirect;
  }
  // Served as-is, with any refreshed auth cookies. The public pages sit outside
  // the channel layout, so they get no channel header.
  // /welcome is the one signed-in page the gate serves as "pass": it is checked for the second factor below
  // like any app URL (a password-only session must not reach onboarding either). /reset-password stays exempt.
  if (decision === "pass" && !isWelcomePath(request.nextUrl.pathname)) return response;

  // The second factor (docs/security/ADMIN_MFA.md). A signed-in app URL or API
  // call from a password-only session whose account has an authenticator needs
  // the code first: a page goes to /login/verify, an API route answers 401
  // `mfa_required`. Admins are only sent in `enforce`; with no factor, or in
  // `off`, nothing here ever blocks (lib/security/admin-mfa.ts).
  const mfaAction = await mfaMiddlewareAction(
    supabase as unknown as MfaMiddlewareClient,
    user,
    parseAdminMfaMode(process.env.NIGHTSHIFT_ADMIN_MFA),
  );
  // Strict `enforce`: an admin with NO authenticator may open only /security (to enrol one). Everything else goes
  // there, an API route answers 403 `mfa_enrol_required`. Sign-out and the enrolment itself talk to the auth
  // server from the browser, not through this app, so they are never in the way. NIGHTSHIFT_ADMIN_MFA=warn|off
  // undoes it (docs/security/ADMIN_MFA.md).
  if (mfaAction === "enrol_only" && !isEnrolOnlyPath(request.nextUrl.pathname)) {
    let blocked: NextResponse;
    if (request.nextUrl.pathname.startsWith("/api/")) {
      blocked = NextResponse.json({ error: "mfa_enrol_required" }, { status: 403, headers: { "cache-control": "no-store" } });
    } else {
      const url = request.nextUrl.clone();
      url.pathname = ENROL_PATH;
      url.search = "";
      blocked = NextResponse.redirect(url);
    }
    response.cookies.getAll().forEach((c) => blocked.cookies.set(c));
    return blocked;
  }
  if (mfaAction === "challenge") {
    let blocked: NextResponse;
    if (request.nextUrl.pathname.startsWith("/api/")) {
      blocked = NextResponse.json({ error: "mfa_required" }, { status: 401, headers: { "cache-control": "no-store" } });
    } else {
      const url = request.nextUrl.clone();
      url.pathname = MFA_VERIFY_PATH;
      url.search = `?next=${encodeURIComponent(`${request.nextUrl.pathname}${request.nextUrl.search}`)}`;
      blocked = NextResponse.redirect(url);
    }
    // Any auth cookies the Supabase client just refreshed still reach the browser.
    response.cookies.getAll().forEach((c) => blocked.cookies.set(c));
    return blocked;
  }
  if (decision === "pass") return response;

  // A channelless URL is sent to one that names its channel.
  const redirectTo = channelRedirect(request);
  if (redirectTo) return NextResponse.redirect(redirectTo);

  // A list screen that moved into Nightshift Studio (lib/studioRoutes ZOMBIE_SECTIONS) goes there before anything renders: a
  // page-level redirect() came after the streamed shell. After every gate above, so it decides nothing about access; the target
  // is an app URL that passes through this same gate.
  const zombie = zombieRedirect(request.nextUrl.pathname, request.nextUrl.search);
  if (zombie) {
    const moved = NextResponse.redirect(new URL(zombie, request.nextUrl.origin));
    response.cookies.getAll().forEach((c) => moved.cookies.set(c));
    return moved;
  }

  // Otherwise the first segment IS the channel: hand it inward as a header, so
  // any Server Component can read the selection without threading params
  // through every page. Copied rather than mutated — a request's own headers
  // are not writable in place.
  const headers = new Headers(request.headers);
  headers.set(CHANNEL_HEADER, request.nextUrl.pathname.split("/")[1] ?? "");
  // The layout needs the whole path to correct a URL naming a channel that does
  // not exist, and a layout cannot read the pathname any other way.
  headers.set(PATH_HEADER, request.nextUrl.pathname);
  // …and the query string, so that redirect keeps it.
  headers.set(SEARCH_HEADER, request.nextUrl.search);
  const withChannel = NextResponse.next({ request: { headers } });
  // Carry over any refreshed auth cookies the Supabase client just set.
  response.cookies.getAll().forEach((c) => withChannel.cookies.set(c));
  return withChannel;
}

export const config = {
  // Run on everything except Next internals, a few exact static files and the
  // body of a media upload (PUT /api/media/uploads/<ticket>). Next buffers a
  // request body in memory for middleware and silently truncates it at 10 MB
  // (experimental.middlewareClientMaxBodySize), so an upload that passed
  // through here would sit whole in RAM and arrive cut short. That route
  // checks the session itself.
  //
  // Every exclusion is ANCHORED (BR-H-001). A request this matcher skips gets
  // no auth gate at all, and the router still resolves it as an app page when
  // it can: an unanchored `favicon.ico` skipped `/favicon.icox/providers`, and
  // `.*\.png$` skipped `/chronos/videos/x.png` — both rendered the console
  // signed out. So Next's own prefixes end in a slash or at the end of the
  // path, each static file is named exactly (dots escaped), and an upload is
  // one segment. A new file under public/ must be named here
  // (tests/middleware-matcher.test.ts fails until it is); until then it is
  // gated, never the other way round. The public site's icon.svg and its
  // self-hosted font files (FONT_FILES in next.config.ts) are named the same way.
  // Trend-template media (0183): one slug segment (lower-case words joined by hyphens, never a dot) and exactly
  // preview.mp4 or poster.webp. Marketing previews, public by design; anything else under /templates stays gated.
  // Landing showcase reel (lib/showcase/items.ts): one hyphenated slug and exactly .mp4, .webp or .vtt (a piece's captions), directly under
  // /showcase/; anything deeper or with another extension stays gated.
  matcher: [
    "/((?!_next/static/|_next/image$|favicon\\.ico$|icon\\.png$|icon\\.svg$|apple-icon\\.png$|og\\.png$|manifest\\.webmanifest$|pwa-192\\.png$|pwa-512\\.png$|pwa-maskable-192\\.png$|pwa-maskable-512\\.png$|fonts/onest-latin-v1\\.woff2$|fonts/onest-latin-ext-v1\\.woff2$|fonts/onest-cyrillic-v1\\.woff2$|fonts/onest-cyrillic-ext-v1\\.woff2$|fonts/unbounded-latin-v1\\.woff2$|fonts/unbounded-latin-ext-v1\\.woff2$|fonts/unbounded-cyrillic-v1\\.woff2$|fonts/unbounded-cyrillic-ext-v1\\.woff2$|templates/[a-z0-9]+(?:-[a-z0-9]+)+/preview\\.mp4$|templates/[a-z0-9]+(?:-[a-z0-9]+)+/poster\\.webp$|showcase/[a-z0-9]+(?:-[a-z0-9]+)+\\.mp4$|showcase/[a-z0-9]+(?:-[a-z0-9]+)+\\.webp$|showcase/[a-z0-9]+(?:-[a-z0-9]+)+\\.vtt$|api/media/uploads/[^/]+$).*)",
  ],
};
