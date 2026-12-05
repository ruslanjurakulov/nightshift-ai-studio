/**
 * A top-level page navigation (the address bar, a link, a frame), as the browser itself marks it. A browser too old to
 * send Sec-Fetch-* is told apart by what it asks for: a navigation accepts HTML, a fetch() asks for JSON or anything.
 * Shared by the API gate (a call gets 401 JSON, a visit the sign-in page) and the language redirect (only a visit is
 * sent to its language; a router fetch or a prefetch is not), so the two cannot disagree about what a visit is.
 */
export function isBrowserNavigation(request: { method: string; headers: Headers }): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const mode = request.headers.get("sec-fetch-mode");
  if (mode !== null) return mode === "navigate" || request.headers.get("sec-fetch-dest") === "document";
  return /\btext\/html\b/i.test(request.headers.get("accept") ?? "");
}
