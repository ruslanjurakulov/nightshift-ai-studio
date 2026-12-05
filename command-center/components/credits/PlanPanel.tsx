"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Check, ExternalLink } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt, type Dictionary } from "@/lib/i18n";
import { resolvedTheme } from "@/lib/theme";
import { checkoutCustomData, paddleLocale } from "@/lib/paddle";
import { displayPriceText } from "@/lib/pricing";
import { columnPrice, type BillingSummary, type GenerationRates, type PlanMatrix, type SubscribeAccess } from "@/lib/plans";
import { ensurePaddle, previewPrices, type PaddleEventData } from "@/lib/paddle-client";
import { ErrorState } from "@/components/ReadError";
import { entitlementText } from "@/components/pricing/PlanMatrix";
import { useDay } from "@/components/usage/useDay";
import { Equivalents, shortDate } from "@/components/credits/Equivalents";
import { Chip } from "@/components/ui/Chip";
import { PriceButton } from "@/components/ui/PriceButton";
import { Timecode } from "@/components/ui/Timecode";
import { assignTop } from "@/components/view-mode/frame-nav";
import { useChannelPath } from "@/lib/channels-client";
import { openDodoCheckout, takeDodoReturn } from "@/lib/dodo-client";
import type { DodoView } from "@/lib/dodo";
import "./credit-purchase.css";

/** A "{n} credits a month" line with its figure in the counter face. */
function withFigure(template: string, value: number, locale: string) {
  const [before, after = ""] = template.split("{n}");
  return (
    <>
      {before}
      <Timecode value={value} locale={locale} />
      {after}
    </>
  );
}

type Phase = "idle" | "opening" | "open" | "paid" | "arrived" | "slow" | "cancelled" | "error" | "load_failed" | "too_many" | "not_on_sale" | "already_subscribed";
const OPEN_TIMEOUT_MS = 15_000;
const POLL_MS = 3000;
const POLL_TRIES = 20;

function checkoutBlocked(phase: Phase) {
  return phase === "opening" || phase === "open" || phase === "paid" || phase === "arrived" || phase === "slow" || phase === "already_subscribed";
}

/**
 * The organization's plan on the Credits page: which plan, its status and
 * renewal (or end) date, the plans as cards (monthly credits, what they buy at
 * today's prices, what each unlocks), and — for an owner/admin — either
 * Subscribe (Paddle's overlay checkout) or "Manage subscription" (Paddle's
 * customer portal, through /api/billing/portal). The renewal, cancellation
 * and refund terms sit above the buttons, so they are read before a checkout
 * opens. The credits by source live in BalanceHero. Nothing here grants
 * anything: the webhook does, and this component waits for the plan to show
 * up. The customer-facing copy names no payment provider.
 */
/**
 * "Renews 1 Dec" / "Ends 1 Dec" under the plan, or words when the period's end is not known: the line read "Renews –" (a dash where
 * a date belongs reads as a broken page, and a date must never be guessed). Null without a subscription.
 */
export function planDateLine(
  p: Pick<Dictionary["plans"], "renews" | "renewsUnknown" | "endsOn" | "endsUnknown">,
  sub: { status: string; cancelAtPeriodEnd: boolean; periodEnd: string | null } | null,
  locale: string,
  day = (iso: string | null) => shortDate(iso, locale),
): string | null {
  if (!sub) return null;
  const ends = sub.status === "canceled" || sub.cancelAtPeriodEnd;
  const known = sub.periodEnd !== null && Number.isFinite(new Date(sub.periodEnd).getTime());
  if (!known) return ends ? p.endsUnknown : p.renewsUnknown;
  const date = day(sub.periodEnd);
  return fmt(ends ? p.endsOn : p.renews, { date });
}

export function PlanPanel({
  summary,
  matrix,
  access,
  orgId,
  userId,
  email,
  plansUnread = false,
  rates = null,
  dodo = null,
}: {
  summary: BillingSummary | null;
  matrix: PlanMatrix | null;
  access: SubscribeAccess;
  orgId: string;
  userId: string | null;
  email: string | null;
  /** The plan catalog could not be read: the plans to choose from are unknown, not absent. */
  plansUnread?: boolean;
  /** Today's generation prices, for each plan's "≈ N images" line; null = not shown. */
  rates?: GenerationRates | null;
  /** Set when this deployment sells through Dodo Payments (PAYMENTS_PROVIDER=dodo): Subscribe asks the server for a
   *  Dodo checkout by plan id instead of opening Paddle's overlay. Absent (the default), this panel is Paddle's, unchanged. */
  dodo?: DodoView | null;
}) {
  const { t, locale } = useI18n();
  const day = useDay();
  const p = t.plans;
  const cp = t.creditsPage;
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("idle");
  const [selectedPlan, setSelectedPlan] = useState<string | null>(null);
  const [prices, setPrices] = useState<Record<string, string> | null>(null);
  const [portal, setPortal] = useState<"idle" | "opening" | "failed" | "missing">("idle");
  const phaseRef = useRef<Phase>("idle");
  const openingTimer = useRef<number | null>(null);
  const portalOpening = useRef(false);
  const tries = useRef(0);
  const feedbackId = useId();
  const portalHintId = useId();
  const portalFeedbackId = useId();
  const live = Boolean(summary?.subscription?.live);
  const path = useChannelPath();

  const clearOpeningTimer = useCallback(() => {
    if (openingTimer.current === null) return;
    window.clearTimeout(openingTimer.current);
    openingTimer.current = null;
  }, []);

  const go = useCallback((next: Phase) => {
    clearOpeningTimer();
    phaseRef.current = next;
    setPhase(next);
  }, [clearOpeningTimer]);

  useEffect(() => clearOpeningTimer, [clearOpeningTimer]);

  const onEvent = useCallback(
    (e: PaddleEventData) => {
      const active = phaseRef.current === "opening" || phaseRef.current === "open";
      if (e.name === "checkout.loaded" && phaseRef.current === "opening") go("open");
      else if (e.name === "checkout.completed") {
        tries.current = 0;
        go("paid");
      } else if (e.name === "checkout.closed" && active) go("cancelled");
      else if (e.name === "checkout.error" && active) go("error");
    },
    [go],
  );

  const environment = matrix?.paddle?.environment ?? null;
  const clientToken = matrix?.paddle?.clientToken ?? null;
  const priceKey = (matrix?.columns ?? []).flatMap((c) => (c.priceId ? [c.priceId] : [])).join(",");
  useEffect(() => {
    if (access !== "allowed" || !environment || !clientToken || !priceKey) return;
    let alive = true;
    ensurePaddle({ environment, clientToken })
      .then((pd) => previewPrices(pd, priceKey.split(",")))
      .then((out) => {
        if (alive) setPrices(out);
      })
      .catch(() => {
        // Prices then read "at checkout"; the checkout itself still opens.
      });
    return () => {
      alive = false;
    };
  }, [access, environment, clientToken, priceKey]);

  // After payment: re-read the page until the webhook's subscription shows up.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (phase !== "paid") return;
    if (live) {
      go("arrived");
      return;
    }
    if (tries.current >= POLL_TRIES) {
      go("slow");
      return;
    }
    const timer = setTimeout(() => {
      tries.current += 1;
      router.refresh();
      setTick((n) => n + 1);
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [phase, live, tick, router, go]);

  async function subscribe(planId: string, priceId: string) {
    if (!environment || !clientToken || checkoutBlocked(phaseRef.current)) return;
    setSelectedPlan(planId);
    go("opening");
    const timer = window.setTimeout(() => go("load_failed"), OPEN_TIMEOUT_MS);
    openingTimer.current = timer;
    try {
      const paddle = await ensurePaddle({ environment, clientToken });
      if (openingTimer.current !== timer) return;
      paddle.Update({ eventCallback: onEvent });
      paddle.Checkout.open({
        items: [{ priceId, quantity: 1 }],
        customData: checkoutCustomData(orgId, userId),
        ...(email ? { customer: { email } } : {}),
        settings: { displayMode: "overlay", theme: resolvedTheme(), locale: paddleLocale(locale), allowLogout: false, variant: "one-page" },
      });
    } catch {
      if (openingTimer.current === timer) go("load_failed");
    }
  }

  // Back from a Dodo checkout: wait for the webhook's subscription the same way as after Paddle's overlay.
  useEffect(() => {
    if (!dodo) return;
    const state = takeDodoReturn("plan");
    if (state === "cancelled") go("cancelled");
    else if (state === "return") {
      tries.current = 0;
      go("paid");
    }
  }, [dodo, go]);

  async function subscribeDodo(planId: string) {
    if (checkoutBlocked(phaseRef.current)) return;
    setSelectedPlan(planId);
    go("opening");
    const res = await openDodoCheckout({ kind: "plan", id: planId }, path("/credits"), null);
    if (res === "redirecting") return;
    go(res === "failed" ? "load_failed" : res);
    if (res === "already_subscribed" || res === "not_on_sale") router.refresh();
  }

  async function manage() {
    if (portalOpening.current) return;
    portalOpening.current = true;
    setPortal("opening");
    try {
      const res = await fetch("/api/billing/portal", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { url?: unknown; error?: unknown };
      if (res.ok && typeof data.url === "string") {
        // Same tab: a window opened after an await is what popup blockers stop.
        assignTop(data.url);
        return;
      }
      setPortal(data.error === "portal_not_configured" ? "missing" : "failed");
    } catch {
      setPortal("failed");
    }
    portalOpening.current = false;
  }

  const sub = summary?.subscription ?? null;
  // A summary without a plan is an unknown plan — never "Free".
  // The default plan's name in the catalog is one English word; /pricing already says it in the page's language.
  const planName = summary?.plan ? (summary.plan.isDefault ? p.freeName : summary.plan.name) : t.common.unknown;
  const currentId = summary?.plan?.id ?? null;
  const statusText = sub ? p.status[sub.status] : null;
  const dateLine = planDateLine(p, sub, locale, day);
  const message: Partial<Record<Phase, { text: string; ok?: boolean }>> = {
    paid: { text: cp.planPaid, ok: true },
    arrived: { text: cp.planArrived, ok: true },
    slow: { text: cp.planSlow },
    cancelled: { text: cp.cancelled },
    error: { text: t.addCredits.checkoutIssue },
    load_failed: { text: t.addCredits.checkoutFailed },
    too_many: { text: t.addCredits.tooMany },
    not_on_sale: { text: t.addCredits.notOnSale },
    already_subscribed: { text: t.addCredits.alreadySubscribed },
  };
  const msg = message[phase];
  const feedbackIsError = phase === "error" || phase === "load_failed" || phase === "too_many" || phase === "not_on_sale" || phase === "already_subscribed";
  const feedback = msg && (
    <p
      id={feedbackId}
      className="m-0 text-sm"
      style={{ color: msg.ok ? "var(--color-ok)" : feedbackIsError ? "var(--color-fail)" : "var(--color-muted)" }}
      data-plan-message={phase}
      role={feedbackIsError ? "alert" : "status"}
    >
      {msg.text}
    </p>
  );
  const portalMessage = portal === "failed" ? cp.manageFailed : portal === "missing" ? cp.manageMissing : null;
  // The plans are shown to anyone who could act on them or already has one;
  // the buttons only to the person who may buy (access "allowed").
  const showCards = Boolean(matrix) && (access === "allowed" || access === "manage" || access === "admin_only");
  const cards = (matrix?.columns ?? []).filter((col) => !col.isDefault && (col.priceId || col.displayPrice || col.id === currentId));

  return (
    <section id="plans" tabIndex={-1} className="panel flex scroll-mt-7 flex-col gap-5 p-5 sm:p-6" aria-labelledby="plan-title">
      <div className="flex flex-col gap-1.5">
        <h2 id="plan-title" className="t-section">
          {cp.plansTitle}
        </h2>
        <p className="text-sm font-light text-[var(--color-muted)]">{cp.plansLead}</p>
      </div>

      <div className="flex items-start justify-between gap-3 rounded-[var(--ns-r-key)] border border-[var(--color-border)] p-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs text-[var(--color-muted)]">{cp.yourPlan}</span>
          <span className="text-[17px] font-medium">{planName}</span>
          {dateLine && <span className="text-xs text-[var(--color-muted)]">{dateLine}</span>}
        </div>
        {statusText && (
          <Chip plain tone={sub?.status === "past_due" ? "warn" : undefined} className="shrink-0">
            {statusText}
          </Chip>
        )}
      </div>
      {sub?.status === "past_due" && <p className="text-sm text-[var(--color-warn)]">{cp.pastDue}</p>}
      {summary?.runSlots && summary.runSlots.limit !== null && (
        <p className="text-xs text-[var(--color-muted)]">
          {fmt(p.runSlots, { active: summary.runSlots.active, limit: summary.runSlots.limit })}
        </p>
      )}

      {(!showCards || !cards.some((col) => col.id === selectedPlan)) && feedback}

      {access === "manage" && (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={manage}
              aria-disabled={portal === "opening" || undefined}
              aria-busy={portal === "opening" || undefined}
              aria-describedby={portalMessage ? [portalHintId, portalFeedbackId].join(" ") : portalHintId}
              className="btn-quiet max-w-full self-start whitespace-normal break-words text-sm"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {portal === "opening" ? p.manageOpening : p.manage}{" "}
                <ExternalLink className="inline-block size-[.875em] align-[-.125em]" aria-hidden />
              </span>
            </button>
            {portalMessage && (
              <p id={portalFeedbackId} role="alert" data-portal-message={portal} className="m-0 text-sm text-[var(--color-fail)]">
                {portalMessage}
              </p>
            )}
          </div>
          <p id={portalHintId} className="text-xs text-[var(--color-muted)]">{cp.manageHint}</p>
          <p className="text-xs text-[var(--color-muted)]">{cp.changePlan}</p>
        </div>
      )}

      {plansUnread && !live && <ErrorState compact message={p.readFailed} />}

      {access === "admin_only" && <p className="text-sm text-[var(--color-muted)]">{p.adminOnly}</p>}

      {showCards && matrix && cards.length > 0 && (
        <div className="flex flex-col gap-4">
          {/* The terms come before the buttons: read before any checkout opens. */}
          {access === "allowed" && (
            <p className="text-xs leading-relaxed text-[var(--color-muted)]" data-purchase-terms>
              {cp.planTerms} {cp.refunds}{" "}
              <Link href="/terms#credits" className="underline underline-offset-2 hover:text-[var(--color-fg)]">
                {cp.termsLink}
              </Link>
            </p>
          )}
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {cards.map((col) => {
              const i = matrix.columns.indexOf(col);
              const price = columnPrice(col, prices, prices === null && access === "allowed");
              // Written as /pricing writes it ("$19", not Paddle's "$19.00" or an owner's "19 USD"); text only, no amount math.
              const priceText = price.kind === "preview" || price.kind === "display" ? displayPriceText(price.text, locale) : null;
              const current = col.id === currentId;
              const canBuy = access === "allowed" && (dodo ? dodo.plans.includes(col.id) : Boolean(col.priceId)) && !current;
              const selected = selectedPlan === col.id;
              const opening = phase === "opening" && selected;
              return (
                <li
                  key={col.id}
                  className="flex flex-col gap-3 rounded-[var(--ns-r-panel)] border p-4"
                  style={{ borderColor: current ? "var(--color-primary)" : "var(--color-border)" }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[15px] font-medium">{col.name}</span>
                    {current && (
                      <Chip plain tone="lit">
                        {cp.yourPlan}
                      </Chip>
                    )}
                  </div>
                  <div className="flex flex-wrap items-baseline gap-1.5">
                    {priceText ? (
                      <>
                        <span className="ns-tc plan-card-price max-w-full font-semibold leading-none">{priceText}</span>
                        <span className="text-sm text-[var(--color-muted)]">{cp.perMonth}</span>
                      </>
                    ) : (
                      <span className="text-sm text-[var(--color-muted)]">{cp.priceAtCheckout}</span>
                    )}
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="text-[15px] font-medium">
                      {withFigure(cp.monthlyCredits, col.monthlyCredits, locale)}
                    </span>
                    <Equivalents credits={col.monthlyCredits} rates={rates} />
                  </div>
                  {matrix.rows.length > 0 && (
                    <ul className="flex flex-col gap-1.5 border-t border-[var(--color-border)] pt-3 text-xs">
                      {matrix.rows.map((row) => (
                        <li key={row.key} className="flex items-start gap-2">
                          <Check className="mt-0.5 size-3.5 shrink-0 text-[var(--color-primary)]" aria-hidden />
                          <span>
                            <span className="text-[var(--color-muted)]">{(p.row as Record<string, string>)[row.key] ?? row.key}: </span>
                            {entitlementText(row.key, row.type, row.cells[i], t)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {(canBuy || (selected && feedback)) && (
                    <div className="mt-auto flex flex-col gap-2">
                      {canBuy && (
                        <PriceButton
                          tone="quiet"
                          className="credit-purchase-action"
                          onClick={() => (dodo ? subscribeDodo(col.id) : col.priceId && subscribe(col.id, col.priceId))}
                          aria-disabled={checkoutBlocked(phase) || undefined}
                          aria-busy={opening || undefined}
                          aria-describedby={selected && feedback ? feedbackId : undefined}
                          label={opening ? cp.opening : p.subscribe}
                          priceText={priceText}
                        />
                      )}
                      {selected && feedback}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {rates && <p className="text-xs text-[var(--color-muted)]">{cp.eq.note}</p>}
        </div>
      )}
    </section>
  );
}
