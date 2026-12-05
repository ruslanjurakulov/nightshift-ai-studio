"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useI18n } from "@/lib/i18n/context";
import { filmStudioStrings } from "@/lib/i18n/film-studio";
import { useChannelPath } from "@/lib/channels-client";
import { pluralText } from "@/lib/plural";
import { refreshCredits } from "@/lib/credits-live";
import { filmErrorFromResponse, newIdempotencyKey, type FilmError } from "@/lib/films";
import { assembleLabel, coerceQuote, coerceStart, startOnce, type FilmQuote, type StartOutcome } from "@/lib/studio/timeline";
import { quoteLineText, startRemedy } from "@/lib/studio/useFilmStart";
import { supportHref } from "@/lib/legal";

/** Line refusals of quote_film (0218, 0272) that name their own fix; each has a sentence in lib/i18n `creative.errors`. */
const FIXABLE_LINE_REFUSALS = ["prompt_too_long", "negative_prompt_not_supported", "seed_not_supported", "prompt_required"] as const;

type Phase =
  | { at: "idle" }
  | { at: "quoting" }
  | { at: "quoted"; quote: FilmQuote }
  | { at: "unpriced"; error?: FilmError; refusal?: string | null; quote?: FilmQuote }
  | { at: "confirm"; quote: FilmQuote }
  | { at: "starting"; quote: FilmQuote }
  | { at: "started"; replayed: boolean }
  | { at: "refused"; reason: Extract<StartOutcome, { ok: false }>["reason"] }
  // No answer (the start may have gone through), or 0266's country_unverified (nothing was held and the quote is still good). Either
  // way the key and the quote are kept, and the key reopens the confirmation of that same quote.
  | { at: "failed"; reason?: "country_unverified" };

/**
 * "Assemble the film": 0171's quote → the person confirms the server's number → start_film holds it (the worker captures on success
 * and refunds on failure). The browser never prices: until quote_film answered, the key carries no number (rule 5), and it only calls
 * the two routes and stops (rule 3). One idempotency key per confirmed quote, so a double press starts once.
 */
export function AssemblePanel({
  filmId,
  orgId,
  version,
  editable,
  status,
  compact = false,
  onStarted,
}: {
  filmId: string;
  /** The project's workspace: its credits balance is re-read once a start held credits. */
  orgId: string;
  version: number;
  editable: boolean;
  status: string;
  /** The phone's bottom bar: one key, the note above it only when there is something to say. */
  compact?: boolean;
  onStarted: () => void;
}) {
  const { t, fmt, locale } = useI18n();
  const c = t.studioTimeline;
  const path = useChannelPath();
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const [problem, setProblem] = useState<"quoteFailed" | "notEditableNow" | null>(null);

  const assembleKey = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const wayOn = useRef<HTMLAnchorElement>(null);
  const quoteRef = useRef<FilmQuote | null>(null);
  const starter = useMemo(
    () =>
      startOnce(async (idem: string) => {
        const q = quoteRef.current;
        if (!q?.quoteId) return { ok: false as const, reason: "other" as const };
        let res: Response;
        try {
          res = await fetch(`/api/films/${encodeURIComponent(filmId)}/start`, {
            method: "POST",
            cache: "no-store",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ quote_id: q.quoteId, idem }),
          });
        } catch {
          throw new Error("network");
        }
        const json: unknown = await res.json().catch(() => null);
        if (!res.ok) throw new Error(filmErrorFromResponse(res.status, json).error);
        return coerceStart((json as { start?: unknown } | null)?.start);
      }, newIdempotencyKey),
    [filmId],
  );

  // The version on screen, and which quote request is the current one: an answer for an older version or an older press is
  // dropped, so the price the person confirms is always the price of what they see (Breach BR-803-01).
  const versionRef = useRef(version);
  const starterRef = useRef(starter);
  const quoteSeq = useRef(0);

  // A new version of the project is a new price: whatever was quoted is forgotten. Not while a confirmed start is waiting for
  // its answer: the panel stays "starting" with that start's key, so a second start can never be sent under a new key while
  // the first may still go through (Breach BR-803-02).
  // A layout effect, so it runs in the commit that puts the version on screen: as a passive effect it ran after a press made in
  // the first frame, counted that press's quote as one for an older version and put the key back to "Get the price", with the
  // request already sent (the CI flakes on #824).
  useLayoutEffect(() => {
    // Defence in depth (#835): the mount run is a no-op whatever the effect timing, so a quote already sent for the version on
    // screen is never counted as stale. Another project (a new starter) still resets, even at the same version number.
    if (versionRef.current === version && starterRef.current === starter) return;
    versionRef.current = version;
    starterRef.current = starter;
    quoteSeq.current += 1;
    if (starter.busy) return;
    // A start that went through keeps its "Started" note: starting the project itself bumps the version.
    setPhase((p) => (p.at === "started" || p.at === "idle" ? p : { at: "idle" }));
    setProblem(null);
  }, [version, starter]);

  async function quote() {
    if (starter.busy) return;
    const seq = ++quoteSeq.current;
    const asked = version;
    const stale = () => seq !== quoteSeq.current || asked !== versionRef.current;
    setProblem(null);
    setPhase({ at: "quoting" });
    try {
      const res = await fetch(`/api/films/${encodeURIComponent(filmId)}/quote`, {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version }),
      });
      const json: unknown = await res.json().catch(() => null);
      if (stale()) return;
      if (!res.ok) {
        const e = filmErrorFromResponse(res.status, json).error;
        // Only a missing quote_film (0171 not applied) means pricing is not live; any other refusal is a failed read, said as one.
        if (e === "not_available") setPhase({ at: "unpriced", error: e });
        else {
          setProblem(e === "film_not_editable" ? "notEditableNow" : "quoteFailed");
          setPhase({ at: "idle" });
        }
        return;
      }
      const q = coerceQuote((json as { quote?: unknown } | null)?.quote);
      if (!q) {
        setProblem("quoteFailed");
        setPhase({ at: "idle" });
        return;
      }
      if (starter.busy) return;
      quoteRef.current = q;
      starter.reset();
      setPhase(q.priced ? { at: "quoted", quote: q } : { at: "unpriced", refusal: q.refusal, quote: q });
    } catch {
      if (stale()) return;
      setProblem("quoteFailed");
      setPhase({ at: "idle" });
    }
  }

  async function start(q: FilmQuote) {
    if (starter.busy) return;
    setPhase({ at: "starting", quote: q });
    try {
      const out = await starter.run();
      if (out.ok) {
        starter.reset();
        setPhase({ at: "started", replayed: out.replayed });
        void refreshCredits(orgId);
        onStarted();
      } else if (startRemedy(out.reason) === "retry") {
        // 0266 country_unverified: the country could not be confirmed (a VPN or proxy, most often). start_film returned before the
        // hold and wrote no segment under this key, so the quote and the key stay good: after a reload the press reopens the
        // confirmation of the same quote, never a new price (Sentinel S1/S2, START_REMEDIES "retry").
        setPhase({ at: "failed", reason: "country_unverified" });
      } else {
        // Every other refusal spends its quote (BR-790-02). country_blocked ("none") also leaves the key disabled below: the
        // project's models were chosen when the film was planned, so a new price would only be refused again (Probe, 0266).
        forgetQuote();
        setPhase({ at: "refused", reason: out.reason });
      }
    } catch (e) {
      if (e instanceof Error && e.message === "network") {
        // No answer: the start may have gone through, so the key and the quote are kept and pressing again replays the same
        // start (0171 answers the first segment), never a second one.
        setPhase({ at: "failed" });
      } else {
        // The server answered with a refusal: that quote is spent (BR-790-02), the next press asks for a new price.
        forgetQuote();
        setPhase({ at: "refused", reason: "other" });
      }
    }
  }

  /** After a refusal the old quote and its key are never sent again: the next press re-quotes. */
  function forgetQuote() {
    starter.reset();
    quoteRef.current = null;
  }

  // After a start with no answer the key reopens the confirmation of the quote it holds, so it shows that quote's credits,
  // not "Get the price" (Pixel M2).
  const q =
    phase.at === "quoted" || phase.at === "confirm" || phase.at === "starting" ? phase.quote : phase.at === "failed" ? quoteRef.current : null;
  const label = assembleLabel(q);
  const blocked = q?.blockedBy ?? [];
  const canStart = Boolean(q && q.startable);
  const insufficient = blocked.includes("insufficient_credits") || (phase.at === "refused" && phase.reason === "insufficient_credits");

  // The background key never starts anything: it asks for a price, then opens the confirmation. Only the dialog's own Confirm
  // calls start (Lens H2: Enter held on this key once ran quote → confirm → start with no confirmation).
  const press = () => {
    if (phase.at === "quoted" && canStart) setPhase({ at: "confirm", quote: phase.quote });
    else if (phase.at === "failed" && quoteRef.current) setPhase({ at: "confirm", quote: quoteRef.current });
    else if (phase.at !== "quoting" && phase.at !== "starting" && phase.at !== "quoted" && phase.at !== "confirm") void quote();
  };
  const noRepeat = (e: ReactKeyboardEvent) => {
    if (e.repeat) e.preventDefault();
  };

  const disabled =
    !editable ||
    phase.at === "quoting" ||
    phase.at === "starting" ||
    phase.at === "started" ||
    phase.at === "confirm" ||
    (phase.at === "quoted" && !canStart) ||
    (phase.at === "refused" && startRemedy(phase.reason) === "none");

  const statusWord = (filmStudioStrings(locale).status as Record<string, string>)[status] ?? status;
  const unpricedText =
    phase.at === "unpriced" && phase.refusal ? quoteLineText(phase.refusal, { create: c.create, startFailed: c.startFailed }, phase.quote ?? null) : null;
  const fixLink = (
    <Link href={path(`/create/projects/${encodeURIComponent(filmId)}`)} data-testid="assemble-open-project">
      {c.create.openToFix}
    </Link>
  );
  let note: React.ReactNode = null;
  if (!editable && phase.at !== "started") note = fmt(c.notEditable, { status: statusWord });
  else if (problem === "notEditableNow") note = fmt(c.notEditable, { status: statusWord });
  else if (problem) note = c[problem];
  // 0218: a scene line the person can fix (a prompt too long for its model, a negative prompt or a seed the model does not take)
  // says what to change, never "can't be worked out right now".
  else if (phase.at === "unpriced" && phase.refusal && (FIXABLE_LINE_REFUSALS as readonly string[]).includes(phase.refusal))
    note = <>{t.creative.errors[phase.refusal as (typeof FIXABLE_LINE_REFUSALS)[number]]} {fixLink}</>;
  // Any other line with its own sentence (0269's length and output format among them) is said as FilmCreateButton says it, with the
  // way to the project when the person fixes it there: "pricing is not live" was false for those, and pressing again only looped.
  else if (phase.at === "unpriced" && unpricedText)
    note = startRemedy(phase.refusal ?? "") === "fix_and_requote" ? <>{unpricedText} {fixLink}</> : unpricedText;
  else if (phase.at === "unpriced") note = <><b>{c.noPrice}</b> {c.noPriceBody}</>;
  else if (phase.at === "quoted" && blocked.length) note = blocked.map((b) => c.blocked[b]).join(" ");
  else if (phase.at === "quoted" && !q?.mayStart) note = c.notAdmin;
  // The phone's bar has no room for the standing explanation: it shows a note only when something needs the person.
  else if ((phase.at === "quoted" || phase.at === "confirm") && !compact) note = c.priceNote;
  else if (phase.at === "started") note = phase.replayed ? c.replayed : c.started;
  else if (phase.at === "refused") note = c.startFailed[phase.reason];
  else if (phase.at === "failed" && phase.reason) note = c.startFailed[phase.reason];
  // No answer is not a refusal: the start may have gone through, so it never says "nothing was held" (rule 5).
  else if (phase.at === "failed") note = c.startNoAnswer;
  // The two country refusals name support (and country_blocked, planning again in Nightshift AI) as the way on: both are links
  // beside the sentence, never only words (Sentinel S1).
  // Only beside the country sentence itself: a note that says something else (not editable, a failed read) gets no such links.
  const sayingCountry = editable && !problem;
  const countryBlocked = sayingCountry && phase.at === "refused" && phase.reason === "country_blocked";
  const countryRefusal = countryBlocked || (sayingCountry && phase.at === "failed" && phase.reason === "country_unverified");

  // After country_blocked the key is off for good on this project: it says why, never "Get the price" it will not do (Pixel N5).
  const right =
    phase.at === "quoting" ? c.quoting : phase.at === "starting" ? c.starting : countryBlocked ? c.unavailableHere : label.kind === "credits" ? fmt(compact ? c.creditsShort : c.credits, { n: label.total }) : c.getPrice;

  // Confirm closes the dialog while the key is disabled ("starting"), so its focus return would drop to the page body: the
  // panel takes focus instead, and the key takes it back once it is usable (Pixel M1, Lens nit 5).
  useEffect(() => {
    // The panel itself holding focus is lost too: it took focus while the key was disabled, and the key must take it back on a
    // refusal, or a keyboard user is left on a container with nothing to press (Pixel M4).
    const lost = !document.activeElement || document.activeElement === document.body || document.activeElement === panelRef.current;
    if (!lost || phase.at === "confirm" || phase.at === "idle") return;
    if (assembleKey.current && !assembleKey.current.disabled) assembleKey.current.focus();
    // country_blocked disables the key: the first way on (Nightshift AI) takes focus, never the unnamed panel (Pixel N1).
    else if (wayOn.current) wayOn.current.focus();
    else if (phase.at === "starting" || phase.at === "started") panelRef.current?.focus();
  }, [phase.at]);

  return (
    <div className={compact ? "tl-assemble is-compact" : "tl-assemble"} data-testid="assemble" ref={panelRef} tabIndex={-1}>
      <button type="button" className="tl-price" ref={assembleKey} onClick={press} onKeyDown={noRepeat} disabled={disabled} aria-busy={phase.at === "quoting" || phase.at === "starting"} data-testid="assemble-key">
        <span>{compact ? c.assembleShort : c.assemble}</span>
        <span data-testid="assemble-amount">{right}</span>
      </button>
      {/* Always in the page, empty when there is nothing to say, so the first message is announced too (as FilmCreateButton, Pixel M4). */}
      <p className="tl-note" role="status" aria-live="polite" data-testid="assemble-note">
        {note && (
          <>
            {/* The sentence alone, apart from the links that follow it (a test reads it without their labels). */}
            <span data-testid="assemble-note-text">{note}</span>
            {insufficient && (
              <>
                {" "}
                <Link href={path("/billing")} data-testid="assemble-add-credits">
                  {c.addCredits}
                </Link>
              </>
            )}
            {/* Separate keys of their own, each at least 44px tall, not two words run together in the sentence (Pixel N2). */}
            {countryRefusal && (
              <span className="tl-note-ways">
                {countryBlocked && (
                  <Link href={path("/brain")} ref={wayOn} className="btn-quiet inline-flex min-h-11 items-center px-3 text-sm" data-testid="assemble-open-ai">
                    {c.openAi}
                  </Link>
                )}
                <a href={supportHref()} className="btn-quiet inline-flex min-h-11 items-center px-3 text-sm" data-testid="assemble-support">
                  {c.create.support}
                </a>
              </span>
            )}
          </>
        )}
      </p>
      {phase.at === "confirm" && (
        <ConfirmDialog
          title={c.confirmTitle}
          body={pluralText(c.confirmBody, phase.quote.total ?? 0, locale)}
          cancel={c.cancel}
          confirm={pluralText(c.confirm, phase.quote.total ?? 0, locale)}
          onCancel={() => setPhase({ at: "quoted", quote: phase.quote })}
          onConfirm={() => void start(phase.quote)}
        />
      )}
    </div>
  );
}

/**
 * The one place a start is confirmed. Focus moves into it (on Cancel, so a held Enter cannot confirm), Tab stays inside, Escape
 * cancels, and a repeated key press is ignored: holding a key down never confirms a hold of credits.
 */
function ConfirmDialog({ title, body, cancel, confirm, onCancel, onConfirm }: { title: string; body: string; cancel: string; confirm: string; onCancel: () => void; onConfirm: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    first.current?.focus();
    return () => back?.focus?.();
  }, []);
  const onKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.repeat) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key !== "Tab") return;
    const keys = [...(box.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    if (keys.length === 0) return;
    const i = keys.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.shiftKey ? (i <= 0 ? keys.length - 1 : i - 1) : i === keys.length - 1 ? 0 : i + 1;
    e.preventDefault();
    keys[next].focus();
  };
  return (
    <div className="tl-confirm" role="dialog" aria-modal="true" aria-labelledby="tl-confirm-h" data-testid="assemble-confirm" onKeyDown={onKey} ref={box}>
      <div className="tl-confirm-card">
        <h2 id="tl-confirm-h">{title}</h2>
        <p>{body}</p>
        <div className="tl-confirm-keys">
          <button type="button" className="cv-kbtn" onClick={onCancel} ref={first} data-testid="assemble-confirm-cancel">
            {cancel}
          </button>
          <button type="button" className="cv-kbtn is-primary" onClick={onConfirm} data-testid="assemble-confirm-key">
            {confirm}
          </button>
        </div>
      </div>
    </div>
  );
}
