"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "@/lib/i18n/context";
import { useChannelPath } from "@/lib/channels-client";
import { refreshCredits } from "@/lib/credits-live";
import { formatCredits } from "@/lib/credits";
import { newIdempotencyKey, parseFilmId, type Film } from "@/lib/films";
import { filmStudioStrings } from "@/lib/i18n/film-studio";
import { coerceRecoveryQuote, coerceRecoveryReceipt, recoveryWord, type RecoveryQuote, type RecoveryReceipt } from "@/lib/studio/filmRecovery";
import { startReasonText } from "@/lib/studio/useFilmStart";

type Stage =
  | { at: "idle"; error?: string }
  | { at: "quoting" }
  | { at: "quoted"; quote: RecoveryQuote }
  | { at: "starting" }
  | { at: "unknown"; receipt: RecoveryReceipt; error?: string }
  | { at: "queued" };

/**
 * Refusals 0215 raises only after its replay lookup found no segment for this key (start_film_resume under the organization's lock;
 * rerun_film_assembly only when the key is unknown). A retry that hears one of them can drop the stored confirmation: without this,
 * a film edited or switched off after a lost answer left the panel on "retry" forever.
 */
const SETTLED_AFTER_REPLAY = new Set(["film_not_resumable", "film_changed", "nothing_to_resume", "not_assembly_failure", "assembly_not_retryable", "film_studio_disabled"]);

/**
 * Refusals no retry of this film can cure. 0215's remedy is a new film from the storyboard, so the panel links to both halves of
 * that (this storyboard, and the Projects shelf with its New project key) instead of a support route the app does not have.
 */
const NEW_FILM_REMEDY = new Set(["assembly_not_retryable", "regional_recovery_unavailable", "country_blocked"]);

function savedReceipt(key: string): RecoveryReceipt | null {
  try {
    return coerceRecoveryReceipt(JSON.parse(sessionStorage.getItem(key) ?? "null"));
  } catch {
    return null;
  }
}

function writeReceipt(key: string, receipt: RecoveryReceipt | null) {
  try {
    if (receipt) sessionStorage.setItem(key, JSON.stringify(receipt));
    else sessionStorage.removeItem(key);
  } catch {
    // The mounted panel still retains the confirmation if the browser blocks storage.
  }
}

async function submit(filmId: string, step: "quote" | "start", body: Record<string, unknown>) {
  try {
    const response = await fetch(`/api/films/${encodeURIComponent(filmId)}/resume/${step}`, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const error = response.status === 401 ? "session_expired" : recoveryWord(data?.error);
      return { data: null, error, uncertain: !error || response.status >= 500 };
    }
    return { data, error: null, uncertain: false };
  } catch {
    return { data: null, error: null, uncertain: true };
  }
}

export function filmRecoveryKey(film: Film, viewer: string, segment: string): string {
  return `nightshift:film-recovery:${viewer}:${film.orgId}:${film.id}:${film.version}:${segment}`;
}

/** Explicit quote + confirmation against one stopped segment. Storage contains only the two opaque tokens and action. */
export function FilmRecovery({ film, viewer, segment, stale, onQueued }: {
  film: Film;
  viewer: string;
  segment: string;
  stale: boolean;
  onQueued: () => void;
}) {
  const { t, fmt, locale } = useI18n();
  const path = useChannelPath();
  const c = t.studioLive.recovery;
  const headingId = useId();
  const key = filmRecoveryKey(film, viewer, segment);
  const [stage, setStage] = useState<Stage>(() => {
    const receipt = savedReceipt(key);
    return receipt ? { at: "unknown", receipt } : { at: "idle" };
  });
  const busy = useRef(false);
  const mounted = useRef(false);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  // Focus follows the person's own presses only: a panel restored from storage on load must not take focus from the page.
  const acted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!acted.current) return;
    // The key that was pressed is often removed or replaced by this stage; without a target, focus falls to <body> (Pixel M1).
    const target =
      stage.at === "quoted" ? (stage.quote.startable ? confirmButton.current : statusRef.current)
      : stage.at === "idle" ? (stage.error ? alertRef.current : checkButton.current)
      : stage.at === "unknown" ? retryButton.current
      : stage.at === "starting" || stage.at === "queued" ? statusRef.current
      : null;
    target?.focus();
  }, [stage]);
  const reason = (word: string) => {
    if (Object.prototype.hasOwnProperty.call(c.reasons, word)) return c.reasons[word];
    const generic = filmStudioStrings(locale).errors as Record<string, string>;
    return startReasonText(word, t.studioTimeline) ?? (Object.prototype.hasOwnProperty.call(generic, word) ? generic[word] : c.reasons.failed);
  };

  async function getQuote() {
    if (busy.current || stale) return;
    acted.current = true;
    busy.current = true;
    setStage({ at: "quoting" });
    const result = await submit(film.id, "quote", { version: film.version });
    busy.current = false;
    if (!mounted.current) return;
    const quote = coerceRecoveryQuote(result.data?.quote);
    if (!quote) setStage({ at: "idle", error: result.error ?? "failed" });
    else if (quote.from !== segment) setStage({ at: "idle", error: "film_changed" });
    else setStage({ at: "quoted", quote });
  }

  async function send(receipt: RecoveryReceipt, retry: boolean) {
    if (busy.current || stale) return;
    acted.current = true;
    busy.current = true;
    writeReceipt(key, receipt);
    setStage({ at: "starting" });
    const result = await submit(film.id, "start", { ...receipt });
    const start = result.data?.start;
    const accepted = start?.ok === true && parseFilmId(start.id) && typeof start.replayed === "boolean";
    const refusal = result.error ?? (start?.ok === false ? recoveryWord(start.reason) : null);
    busy.current = false;
    if (accepted) {
      writeReceipt(key, null);
      refreshCredits(film.orgId);
      if (!mounted.current) return;
      setStage({ at: "queued" });
      onQueued();
      return;
    }
    if (!result.uncertain && refusal && (!retry || start?.ok === false || SETTLED_AFTER_REPLAY.has(refusal))) {
      // start_film_resume (and rerun_film_assembly) answer an existing key's segment before these checks, so any of these words
      // proves this key made nothing. Earlier web/permission errors (session, rate, role) cannot settle a request that may have
      // already gone through, so the confirmation is kept for the next retry.
      writeReceipt(key, null);
      if (mounted.current) setStage({ at: "idle", error: refusal });
    } else if (mounted.current) {
      setStage({ at: "unknown", receipt, ...(refusal ? { error: refusal } : {}) });
    }
  }

  const quote = stage.at === "quoted" ? stage.quote : null;
  const error = (stage.at === "idle" || stage.at === "unknown") ? stage.error : null;
  const newFilmLinks = (
    <span className="lv-recovery-links">
      <Link href={path(`/create/projects/${encodeURIComponent(film.id)}`)} data-testid="recovery-open-storyboard">{c.openStoryboard}</Link>
      <Link href={path("/studio?shelf=projects")} data-testid="recovery-new-project">{c.newProject}</Link>
    </span>
  );
  const login = () => `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;

  const links = (word: string) => (
    <>
      {word === "session_expired" ? <Link className="lv-recovery-link" href={typeof window === "undefined" ? "/login" : login()}>{t.studioLive.signIn}</Link> : null}
      {word === "insufficient_credits" ? <Link className="lv-recovery-link" href={path("/billing")}>{c.credits}</Link> : null}
      {NEW_FILM_REMEDY.has(word) ? newFilmLinks : null}
    </>
  );
  const quoting = stage.at === "quoting";

  return (
    <section className="lv-recovery" aria-labelledby={headingId} data-testid="live-film-recovery">
      <h2 id={headingId}>{c.heading}</h2>
      {stage.at === "idle" || stage.at === "quoting" ? <p>{c.intro}</p> : null}
      {error || stage.at === "unknown" ? (
        // One alert: a lost answer with a refusal says both in one message, never two alerts stacked.
        <div role="alert" tabIndex={-1} ref={alertRef} className="lv-recovery-alert">
          {stage.at === "unknown" ? <p>{c.unknown}</p> : null}
          {error ? <p>{reason(error)} {links(error)}</p> : null}
        </div>
      ) : null}
      {quote ? (
        <>
          {quote.startable ? <p>{quote.mode === "assembly" ? c.assemblyOnly : c.remaining}</p> : null}
          {quote.carried > 0 ? <p>{fmt(c.carried, { n: quote.carried })}</p> : null}
          {quote.total !== null ? <p>{quote.exempt || quote.total === 0 ? c.noHold : fmt(c.total, { n: formatCredits(quote.total, locale) })}</p> : null}
        </>
      ) : null}
      {/* Always in the page, so the live region exists before its words arrive and screen readers announce them. */}
      <div role="status" tabIndex={-1} ref={statusRef} className="lv-recovery-status" data-testid="recovery-status">
        {stage.at === "starting" || stage.at === "queued" ? <p>{stage.at === "starting" ? c.starting : c.queued}</p> : null}
        {quote && !quote.startable ? (
          <ul>
            {(quote.blockedBy.length ? quote.blockedBy : ["failed"]).map((word) => (
              <li key={word}>{reason(word)} {links(word)}</li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="lv-recovery-actions">
        {stage.at === "idle" || quoting || (quote && !quote.startable) ? (
          // aria-disabled, not disabled, while asking: a disabled key drops focus to <body> (Pixel M1); busy guards a second press.
          <button ref={checkButton} type="button" className="cv-kbtn" disabled={stale} aria-disabled={quoting || undefined}
            onClick={() => void getQuote()}>
            {quoting ? c.quoting : stage.at === "idle" && !error ? c.getQuote : c.checkAgain}
          </button>
        ) : null}
        {quote?.startable && quote.quoteId ? (
          <>
            <button ref={confirmButton} type="button" className="cv-kbtn" disabled={stale}
              onClick={() => quote.quoteId && void send({ quote_id: quote.quoteId, idem: newIdempotencyKey(), mode: quote.mode }, false)}>
              {quote.mode === "assembly" ? c.confirmAssembly : c.confirmResume}
            </button>
            <button type="button" className="cv-kbtn" onClick={() => { acted.current = true; setStage({ at: "idle" }); }}>{c.back}</button>
          </>
        ) : null}
        {stage.at === "unknown" ? (
          <button ref={retryButton} type="button" className="cv-kbtn" disabled={stale} onClick={() => void send(stage.receipt, true)}>
            {c.retryConfirmation}
          </button>
        ) : null}
      </div>
    </section>
  );
}
