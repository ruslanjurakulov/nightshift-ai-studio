import { SOLUTIONS_PATH, SOLUTION_IDS, solutionHref } from "@/lib/solutions";
import { OAUTH_PUBLIC_PATHS, WELL_KNOWN_PATHS } from "@/lib/oauth/config";

/**
 * Which URLs a signed-out visitor may see, and what the auth gate does with
 * every other one.
 *
 * Google's OAuth verification for `youtube.upload` requires a homepage that
 * describes the app and a Privacy Policy and Terms of Service on the same
 * domain, reachable without an account; Paddle's seller verification adds a
 * pricing page anyone can read before paying. Self-serve sign-up adds the
 * account form and the route its confirmation email lands on. Those pages are
 * the entire public surface. Everything else — every channel screen and every
 * API route — stays behind the sign-in exactly as before.
 *
 * Matching is exact on purpose. `/privacy` is public; `/privacy/videos` is not,
 * because the router resolves it as the Videos screen of a channel whose URL
 * segment happens to be "privacy". A prefix match here would have published
 * that screen to anyone.
 */

/**
 * The Refund Policy (app/refund/page.tsx). Paddle's seller verification asks for
 * "publicly accessible Terms of Service, Privacy Policy, and Refund Policy pages".
 * It is listed in the sitemap and llms.txt (lib/site-pages.ts UNCOUNTED_PAGE_PATHS)
 * but NOT in SITEMAP_PATHS, for the same reason as /roadmap: SITEMAP_PATHS must
 * equal the page-view counter's closed SQL list (migration 0104), and widening it
 * needs a migration. So a visit to /refund is not counted.
 */
export const REFUND_PATH = "/refund";

/**
 * Data deletion instructions (app/data-deletion/page.tsx): the URL Meta's App Settings ask for before the Instagram
 * connect can go live. Public and uncounted, like /refund (it is not in SITEMAP_PATHS, which must equal the page-view
 * counter's closed SQL list).
 */
export const DATA_DELETION_PATH = "/data-deletion";

/** Always public: the legal pages Google's, Paddle's and Meta's reviewers and users must be able to read. */
export const LEGAL_PATHS = ["/privacy", "/terms", REFUND_PATH, DATA_DELETION_PATH] as const;

/** Always public: what a credit pack costs. Paddle's reviewers read it signed
 *  out, and a signed-in user sees the same page (plus the live credit rates).
 *  The API reference and its OpenAPI spec are read before anyone has a key,
 *  and so is the page that says how to connect an AI assistant (/mcp, a page —
 *  the server itself is /api/mcp, below). /docs/cli and /docs/skills are not
 *  here: they are public only while DEV_CLI_PAGE=1 (lib/dev-pages.ts). */
export const INFO_PATHS = ["/pricing", "/docs/api", "/docs/api/openapi.json", "/mcp"] as const;

/**
 * Invite links (migration 0092). `/i/<token>` is a route handler that works
 * signed out: it checks the link, keeps the token in a short-lived httpOnly
 * cookie and sends the visitor to /signup with no token in the address bar.
 * The match is anchored and the token alphabet is closed: one segment of
 * letters, digits, `_` and `-`, 16 to 64 long. `/i`, `/i/`, `/i/x/y`, a dot
 * (so no `.rsc` form) or an encoded slash is not an invite link and is gated
 * like any other app URL. A link that is the wrong shape for a real token still
 * passes here and gets the same neutral answer as a dead one (no 404 that would
 * tell a guesser the shape was wrong).
 */
export const INVITE_LINK_PATTERN = /^\/i\/[A-Za-z0-9_-]{16,64}$/;

/**
 * Private review links (migration 0101). `/r/<token>` is a page and
 * `/r/<token>/video` the stream behind it; each works signed out, because the
 * token in the path IS the authorization (checked by the database on every
 * request, never by a session). Anchored and closed like the invite pattern:
 * one segment of letters, digits, `_` and `-`, 16 to 128 long, optionally
 * followed by exactly `/video`. A wrong-shaped token still passes the gate and
 * gets the same "not available" as a dead one. `/r`, `/r/`, `/r/x/y`, a dot or
 * an encoded slash is gated like any other app URL.
 */
export const REVIEW_LINK_PATTERN = /^\/r\/[A-Za-z0-9_-]{16,128}(\/video)?$/;

/** Public: the plain page an invite link lands on when it cannot be used
 *  (`?s=invalid`) or when the visitor already has an account (`?s=existing`). */
export const INVITE_NOTICE_PATH = "/invite";

/**
 * "Stop these e-mails" (migration 0103): the page the link in an e-mail opens, and the route its button and a
 * mail program's one-click POST go to. Both work signed out — the person clicking is in a mail app, not
 * necessarily signed in — and each is exact. The page changes nothing on a GET; the route accepts POST only, and
 * the long random token in the query is its authority (it can only switch mail off).
 */
export const UNSUBSCRIBE_PATH = "/unsubscribe";
export const UNSUBSCRIBE_API_PATH = "/api/email/unsubscribe";

/**
 * The public /studio page ("What you can make and edit", app/studio/page.tsx).
 *
 * "studio" is also a section of the app (lib/channels.ts SECTIONS), and an old
 * `/studio` link, signed in, is sent on to `/<channel>/studio`. That keeps
 * working: the page is public for a signed-OUT visitor only, exactly like "/"
 * (see gateDecision), and a signed-in request falls through to the section
 * redirect. So it is in PUBLIC_PATHS and the sitemap but NOT in
 * ALWAYS_PUBLIC_PATHS, which pass for everyone.
 */
export const STUDIO_PAGE_PATH = "/studio";

/**
 * The public /roadmap page ("Kutilayotgan yangiliklar", app/roadmap/page.tsx): what is coming. Always public, like
 * /pricing. It is listed in the sitemap and llms.txt (lib/site-pages.ts UNCOUNTED_PAGE_PATHS) but NOT in SITEMAP_PATHS,
 * because SITEMAP_PATHS must equal the page-view counter's closed list in SQL (migration 0104, site_page_path_ok), and
 * adding a path there needs a migration. So a visit to /roadmap is not counted.
 */
export const ROADMAP_PATH = "/roadmap";

/**
 * The referral programme's terms (app/referral/page.tsx, migration 0165): the full rules with today's numbers, read from the
 * database. Always public, like /roadmap and for the same reason it is listed but not counted (UNCOUNTED_PAGE_PATHS: the
 * page-view counter's SQL list would need a migration).
 */
export const REFERRAL_PATH = "/referral";

/**
 * The public /trust page ("Trust and safety", app/trust/page.tsx): what Nightshift may do with a channel, keys and
 * money, checked against the code. Always public, linked from the footer, and listed like /roadmap and /refund (lib/site-pages.ts
 * UNCOUNTED_PAGE_PATHS) rather than in SITEMAP_PATHS, which must equal the page-view counter's SQL list (migration 0104).
 */
export const TRUST_PATH = "/trust";

/** Always public: the crawler files (app/robots.ts, app/sitemap.ts, app/llms.txt/route.ts). */
export const CRAWLER_PATHS = ["/robots.txt", "/sitemap.xml", "/llms.txt"] as const;

/** Always public: what the product does, by who it is for (lib/solutions.ts).
 *  Listed one by one — the index and each page — never as a prefix. */
export const SOLUTION_PATHS = [SOLUTIONS_PATH, ...SOLUTION_IDS.map(solutionHref)] as const;

/**
 * The public API (migration 0031). Its callers are programs holding an API
 * key, never a browser session: each route authenticates the bearer key
 * itself, so the cookie gate must neither redirect them to /login nor spend a
 * Supabase round trip on a session they do not have. Exactly /api/v1 and the
 * paths under it — /api/v10 or /api/v1x are not the API and stay gated.
 */
export const PUBLIC_API_PREFIX = "/api/v1";

/**
 * The public site's page count (app/api/pv, lib/page-views.ts, migration 0104): the page posts four short strings,
 * the route answers 204 whatever happened. It reads no cookie and no session, so the cookie gate must neither
 * redirect it nor spend a Supabase round trip on a session the visitor does not have. Exactly this path.
 */
export const PAGE_VIEW_PATH = "/api/pv";

/** The local container probe returns an empty readiness response. */
const WEB_HEALTH_PATH = "/api/health";

/** The MCP endpoint (Streamable HTTP): the same bearer keys, exactly this path. */
export const MCP_PATH = "/api/mcp";

/**
 * The server-to-server half of MCP over OAuth (migration 0093): the discovery
 * documents and the registration, token and revocation endpoints. An AI app's
 * backend calls them with no browser session, and each authenticates by what
 * it is handed (a code, a refresh token), so the cookie gate must neither
 * redirect them nor spend a session lookup. EXACT names only: `/.well-known/x`,
 * `/oauth/token/x` and `/oauth/tokens` are not public. /oauth/authorize (the
 * consent page) and /oauth/decision need a signed-in person and stay gated.
 */
export function isOAuthPublicPath(pathname: string): boolean {
  return (
    (OAUTH_PUBLIC_PATHS as readonly string[]).includes(pathname) || (WELL_KNOWN_PATHS as readonly string[]).includes(pathname)
  );
}

export function isPublicApiPath(pathname: string): boolean {
  return (
    pathname === PAGE_VIEW_PATH ||
    pathname === WEB_HEALTH_PATH ||
    pathname === PUBLIC_API_PREFIX ||
    pathname.startsWith(PUBLIC_API_PREFIX + "/") ||
    pathname === MCP_PATH ||
    isOAuthPublicPath(pathname)
  );
}

/**
 * Media files behind a signed link (migration 0038,
 * app/api/media/file/[id]/[variant]). The HMAC in the query string is the
 * authorization — minted only after an RLS read under a member's session —
 * so the cookie gate neither redirects nor spends a Supabase round trip on
 * every range request a <video> makes. Exactly `/api/media/file/<id>/<variant>`.
 */
export const SIGNED_MEDIA_PREFIX = "/api/media/file/";

export function isSignedMediaPath(pathname: string): boolean {
  return /^\/api\/media\/file\/[0-9a-f-]{36}\/(original|thumb|proxy)$/.test(pathname);
}

/**
 * The product's typeface (Onest, app/fonts.css), self-hosted from public/fonts
 * so any page, signed in or not, can preload it by a stable name
 * (components/site/fonts.ts). Static OFL font files, listed one by one and
 * matched exactly: the gate lets them through before any session work, like
 * the signed media files, so a font never waits on an auth round trip.
 * Nothing else under /fonts is public.
 */
export const PUBLIC_FONT_PATHS = [
  "/fonts/onest-latin-v1.woff2",
  "/fonts/onest-latin-ext-v1.woff2",
  "/fonts/onest-cyrillic-v1.woff2",
  "/fonts/onest-cyrillic-ext-v1.woff2",
  // The former display face (Unbounded, OFL; brand/og-fonts/OFL-Unbounded.txt). No stylesheet names it since 2026-11-22
  // (app/fonts.css); its files stay until the owner decides, and stay public so an old cached page never hits /login for one.
  "/fonts/unbounded-latin-v1.woff2",
  "/fonts/unbounded-latin-ext-v1.woff2",
  "/fonts/unbounded-cyrillic-v1.woff2",
  "/fonts/unbounded-cyrillic-ext-v1.woff2",
] as const;

/** What each language needs on its first paint (the rest load on demand). */
export const CRITICAL_FONT_PATHS = {
  en: ["/fonts/onest-latin-v1.woff2"],
  uz: ["/fonts/onest-latin-v1.woff2"],
  ru: ["/fonts/onest-latin-v1.woff2", "/fonts/onest-cyrillic-v1.woff2"],
} as const satisfies Record<"en" | "ru" | "uz", readonly (typeof PUBLIC_FONT_PATHS)[number][]>;

export function isPublicFontPath(pathname: string): boolean {
  return (PUBLIC_FONT_PATHS as readonly string[]).includes(pathname);
}

/**
 * A URL under /solutions that is not one of the listed pages: a mistyped
 * solution link. Nothing in the app lives there (`solutions` is a reserved
 * segment, so no channel can), so a signed-out visitor gets the 404 rather
 * than a sign-in form (middleware.ts). It opens nothing: the rewrite serves
 * only the not-found page.
 */
export function isUnknownSolutionPath(pathname: string): boolean {
  const p = normalize(pathname);
  return p.startsWith(SOLUTIONS_PATH + "/") && !(SOLUTION_PATHS as readonly string[]).includes(p);
}

/**
 * A URL under /docs that is not one of the listed pages: a mistyped link.
 * Nothing in the app lives there (`docs` is a reserved segment), so a
 * signed-out visitor gets the 404 rather than a sign-in form (middleware.ts).
 * /docs/cli and /docs/skills are decided earlier, by their flag
 * (lib/dev-pages.ts), and never reach this check.
 */
export function isUnknownDocsPath(pathname: string): boolean {
  const p = normalize(pathname);
  return p.startsWith("/docs/") && !(ALWAYS_PUBLIC_PATHS as readonly string[]).includes(p);
}

/** Served as-is to anyone, signed in or not, without channel resolution. */
export const ALWAYS_PUBLIC_PATHS = [
  ...LEGAL_PATHS,
  ...INFO_PATHS,
  ...SOLUTION_PATHS,
  ...CRAWLER_PATHS,
  INVITE_NOTICE_PATH,
  UNSUBSCRIBE_PATH,
  ROADMAP_PATH,
  REFERRAL_PATH,
  TRUST_PATH,
] as const;

/** The pages the sitemap lists: every public page a visitor reads, not the
 *  sign-in flow, the machine-readable spec or the crawler files. */
export const SITEMAP_PATHS = ["/", STUDIO_PAGE_PATH, "/pricing", ...SOLUTION_PATHS, "/docs/api", "/mcp", "/privacy", "/terms"] as const;

/** Listed in the sitemap and llms.txt, not counted by the page-view beacon: SITEMAP_PATHS must equal the counter's closed
 *  SQL list (migration 0104), and widening that needs a migration. Here rather than in lib/site-pages.ts so the
 *  client-safe locale helper (lib/i18n/locale-path.ts) can read it without the dev-page flag module. */
export const UNCOUNTED_PAGE_PATHS = [ROADMAP_PATH, REFUND_PATH, TRUST_PATH, REFERRAL_PATH, DATA_DELETION_PATH] as const;

/** Create an account. Like /login, only for someone signed out: a signed-in
 *  user asking for it is sent on to their app. */
export const SIGNUP_PATH = "/signup";

/** "Forgot password?": asks for a reset e-mail. Like /login, only for someone signed out. */
export const FORGOT_PASSWORD_PATH = "/forgot-password";

/** Where a reset link ends up: choose a new password. Reachable signed out (the page itself sends a
 *  visitor with no recovery session to /forgot-password) and signed in (a recovery session IS one). */
export const RESET_PASSWORD_PATH = "/reset-password";

/** The sign-up form's username check, asked signed out (app/api/handle-available). Exactly this path;
 *  it answers a bare yes/no and is limited per address and, in the database, platform-wide (0096). */
export const HANDLE_CHECK_PATH = "/api/handle-available";

/** Where the confirmation email lands. Public because the person opening it is
 *  not signed in yet — this route is what signs them in. */
export const AUTH_CALLBACK_PATH = "/auth/callback";

/** "Continue as <email>?" for an emailed link that is not bound to this
 *  browser (lib/auth-confirm.ts). Public for the same reason as the callback:
 *  the person on it is not signed in yet, or is replacing an older session. */
export const AUTH_CONFIRM_PATH = "/auth/confirm";

/** First-run onboarding: needs a session, but sits outside the channel layout
 *  (a new account has no channel, and possibly no organization, to resolve). */
export const WELCOME_PATH = "/welcome";

/** Public for a signed-out visitor. `/` is the landing page for them; a signed-in
 *  user asking for `/` is sent on to their Command Center as before. */
export const PUBLIC_PATHS = [
  "/",
  STUDIO_PAGE_PATH,
  ...ALWAYS_PUBLIC_PATHS,
  SIGNUP_PATH,
  FORGOT_PASSWORD_PATH,
  RESET_PASSWORD_PATH,
  AUTH_CALLBACK_PATH,
  AUTH_CONFIRM_PATH,
] as const;

/**
 * Top-level URL segments that are pages of their own, so no channel may take
 * one as its id — a channel called "privacy" would have its index shadowed by
 * the Privacy Policy.
 *
 * The database refuses the same words (migration 0279, is_reserved_channel_id),
 * so a channel created through the API or the SQL editor cannot take one either.
 * The bot refuses them as well (modules/channels.py RESERVED_CHANNEL_IDS).
 * tests/reserved-channel-ids.test.ts holds this list and the SQL one equal, and
 * tests/test_reserved_channel_ids_three_places.py all three: a word added here
 * needs a migration that adds it there, and the same word in the Python list.
 */
export const RESERVED_ROOT_SEGMENTS = [
  "login",
  "signup",
  "forgot-password",
  "reset-password",
  "auth",
  "welcome",
  "privacy",
  "terms",
  "pricing",
  "solutions",
  "api",
  "docs",
  // The consent page and the token endpoints of MCP over OAuth (0093).
  "oauth",
  // The page about connecting an AI assistant (/mcp); the server is /api/mcp.
  "mcp",
  // Invite links (/i/<token>) and their notice page (/invite).
  "i",
  "invite",
  // The page the unsubscribe link in an e-mail opens (/unsubscribe).
  "unsubscribe",
  // Private review links (/r/<token>, migration 0101).
  "r",
  // The self-hosted font files live under /fonts (PUBLIC_FONT_PATHS).
  "fonts",
  // The design concept prototypes (lib/concepts.ts): the whole /atelier path is
  // the public 404 unless the flag is on, so a channel called "atelier" (or a
  // channel named "Atelier", whose URL slug would be it) would lose every
  // screen. Reserved so no customer can take the word.
  "atelier",
  // The Agent Builder page (/agent-builder) and its draft routes (migration 0130): a channel of that id would be shadowed by it.
  "agent-builder",
  // The platform owner's console (/owner, the account switcher's Owner account): a channel of that id would be shadowed by it.
  "owner",
  // The public /roadmap page (ROADMAP_PATH): a channel of that id would be shadowed by it.
  "roadmap",
  // The Refund Policy (REFUND_PATH): a channel of that id would be shadowed by it.
  "refund",
  // The data deletion instructions (DATA_DELETION_PATH): a channel of that id would be shadowed by it.
  "data-deletion",
  // The referral programme's terms (REFERRAL_PATH): a channel of that id would be shadowed by it.
  "referral",
  // The public /trust page (TRUST_PATH): a channel of that id would be shadowed by it.
  "trust",
  // The public site's language prefixes (/ru/pricing, /uz; /en redirects to the unprefixed URL — docs/studio/S7_LOCALE_URLS.md): a channel of that id would be shadowed by them.
  "en",
  "ru",
  "uz",
] as const;

/** Next's router treats `/terms/` as `/terms`; the gate must agree with it. */
function normalize(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") || "/" : pathname;
}

export function isInviteLinkPath(pathname: string): boolean {
  return INVITE_LINK_PATTERN.test(normalize(pathname));
}

export function isReviewLinkPath(pathname: string): boolean {
  return REVIEW_LINK_PATTERN.test(normalize(pathname));
}

export function isLegalPath(pathname: string): boolean {
  return (LEGAL_PATHS as readonly string[]).includes(normalize(pathname));
}

export function isAlwaysPublicPath(pathname: string): boolean {
  return (ALWAYS_PUBLIC_PATHS as readonly string[]).includes(normalize(pathname));
}

export function isPublicPath(pathname: string): boolean {
  return (PUBLIC_PATHS as readonly string[]).includes(normalize(pathname));
}

/** The sign-in page. */
export const LOGIN_PATH = "/login";

/**
 * The second step of sign-in: enter the code from the authenticator app. It
 * needs a session (the password step made one) and is the only place a
 * password-only session on an account with a factor may be: the gate sends
 * those sessions here, so the page must never send them back (no loop).
 */
export const MFA_VERIFY_PATH = "/login/verify";

export function isMfaVerifyPath(pathname: string): boolean {
  return normalize(pathname) === MFA_VERIFY_PATH;
}

export function isLoginPath(pathname: string): boolean {
  // Exact, like every other public path (BR-H-001). The original gate matched
  // the prefix, so `/loginx/providers` and `/login/providers` passed signed
  // out and the router served them as the Providers screen of a channel
  // called "loginx" or "login".
  return normalize(pathname) === LOGIN_PATH;
}

export function isSignupPath(pathname: string): boolean {
  return normalize(pathname) === SIGNUP_PATH;
}

export function isForgotPasswordPath(pathname: string): boolean {
  return normalize(pathname) === FORGOT_PASSWORD_PATH;
}

export function isResetPasswordPath(pathname: string): boolean {
  return normalize(pathname) === RESET_PASSWORD_PATH;
}

export function isHandleCheckPath(pathname: string): boolean {
  return normalize(pathname) === HANDLE_CHECK_PATH;
}

export function isAuthCallbackPath(pathname: string): boolean {
  const p = normalize(pathname);
  return p === AUTH_CALLBACK_PATH || p === AUTH_CONFIRM_PATH;
}

export function isWelcomePath(pathname: string): boolean {
  return normalize(pathname) === WELCOME_PATH;
}

/** Is the query exactly one of the fixed /forgot-password notice codes (`?s=expired`, `?s=needs_link`)? */
function hasRecoveryNotice(search: string): boolean {
  const s = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("s");
  return s === "expired" || s === "needs_link";
}

/**
 * What the middleware does with a request, given only who is asking.
 *
 * - `to-login`: signed out and not public — the app is private.
 * - `to-home`:  signed in and on /login or /signup — nothing to do there.
 * - `pass`:     serve as-is, without channel resolution (public pages, /login,
 *               /signup, the auth callback, and /welcome once signed in).
 * - `app`:      a signed-in app URL — resolve the channel as before, including
 *               redirecting `/` to the last channel viewed.
 */
export type GateDecision = "to-login" | "to-home" | "pass" | "app";

export function gateDecision(pathname: string, signedIn: boolean, search: string = ""): GateDecision {
  if (isPublicApiPath(pathname)) return "pass";
  // The route itself decides: signed out it starts the sign-up, signed in it
  // explains that an invite is for new accounts.
  if (isInviteLinkPath(pathname)) return "pass";
  // The e-mail unsubscribe route: signed out is the normal case, and it authenticates by its token (POST only).
  if (normalize(pathname) === UNSUBSCRIBE_API_PATH) return "pass";
  // A review link's page and stream: the token in the path is the authorization (lib/server/review-link.ts).
  if (isReviewLinkPath(pathname)) return "pass";
  // /reset-password sends a signed-in person without a recovery session to
  // /forgot-password?s=needs_link (and a failed reset link may arrive signed in):
  // that notice page must open for them rather than bounce home.
  if (isForgotPasswordPath(pathname) && hasRecoveryNotice(search)) return "pass";
  // Signed in: the page decides (it asks the auth server whether a code is needed). Signed out there is nothing to verify.
  if (isMfaVerifyPath(pathname)) return signedIn ? "pass" : "to-login";
  if (isLoginPath(pathname) || isSignupPath(pathname) || isForgotPasswordPath(pathname)) return signedIn ? "to-home" : "pass";
  // A recovery session is a signed-in one: the page decides (session + the
  // marker the callback set), so the gate neither redirects nor resolves a channel.
  if (isResetPasswordPath(pathname)) return "pass";
  // The sign-up form's username check works signed out; it is a route handler
  // that authenticates nothing and says one boolean (see HANDLE_CHECK_PATH).
  if (isHandleCheckPath(pathname)) return "pass";
  if (isAlwaysPublicPath(pathname)) return "pass";
  // /studio: the marketing page signed out; signed in it is the old section link and goes on (middleware channelRedirect).
  if (normalize(pathname) === STUDIO_PAGE_PATH) return signedIn ? "app" : "pass";
  // Either way: a confirmation link opened in a browser that still holds an
  // older session must be able to replace it.
  if (isAuthCallbackPath(pathname)) return "pass";
  if (isWelcomePath(pathname)) return signedIn ? "pass" : "to-login";
  if (!signedIn) return isPublicPath(pathname) ? "pass" : "to-login";
  return "app";
}
