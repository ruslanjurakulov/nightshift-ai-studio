"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useI18n } from "@/lib/i18n/context";
import { useChannelPath } from "@/lib/channels-client";
import { fmt } from "@/lib/i18n";
import { resolvedTheme } from "@/lib/theme";
import { checkoutCustomData, paddleLocale, purchaseArrived, type CreditPackId, type PaddleConfig, type SellablePack } from "@/lib/paddle";
import { ensurePaddle, previewPrices, type PaddleEventData } from "@/lib/paddle-client";
import type { GenerationRates } from "@/lib/plans";
import { Equivalents } from "@/components/credits/Equivalents";
import { Chip } from "@/components/ui/Chip";
import { PriceButton } from "@/components/ui/PriceButton";
import { Timecode } from "@/components/ui/Timecode";
import "./credit-purchase.css";

/**
 * Buy credits for the current organization with Paddle's overlay checkout.
 *
 * Paddle.js draws the checkout in its own iframe: card details are typed into
 * Paddle's page, never ours, and nothing here sees, stores or logs them. When
 * the payment completes, Paddle tells the webhook (a Supabase Edge Function
 * with the service role), which credits the organization; this component only
 * waits for the balance to grow, re-reading the page every few seconds.
 *
 * The page renders this only for an owner/admin of an organization that pays,
 * and only when this deployment has Paddle configured (lib/paddle.ts). The
 * one-time, validity and refund terms sit above the Buy buttons, and the
 * customer-facing copy names no payment provider.
 */

type Phase = "idle" | "opening" | "open" | "paid" | "arrived" | "slow" | "cancelled" | "error" | "load_failed";

const OPEN_TIMEOUT_MS = 15_000;
const POLL_MS = 3000;
const POLL_TRIES = 20;

export function BuyCredits({
  config,
  orgId,
  userId,
  email,
  balance,
  rates = null,
  packValidMonths,
  extraOff = false,
}: {
  config: PaddleConfig;
  orgId: string;
  userId: string | null;
  email: string | null;
  balance: number;
  /** Today's generation prices, for each pack's "≈ N images" line; null = not shown. */
  rates?: GenerationRates | null;
  /** How long pack credits last: months, null = never expire, undefined = unknown (then not stated). */
  packValidMonths?: number | null;
  /** The workspace's extra-credits switch is off (0094): a pack waits unused until it is turned on. */
  extraOff?: boolean;
}) {
  const { t, locale } = useI18n();
  const path = useChannelPath();
  const cp = t.creditsPage;
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("idle");
  const [selectedPack, setSelectedPack] = useState<CreditPackId | null>(null);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const feedbackId = useId();
  const phaseRef = useRef<Phase>("idle");
  const openingTimer = useRef<number | null>(null);
  const balanceAtCheckout = useRef<number>(balance);
  const tries = useRef(0);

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
      switch (e.name) {
        case "checkout.loaded":
          if (phaseRef.current === "opening") go("open");
          break;
        case "checkout.completed":
          tries.current = 0;
          go("paid");
          break;
        case "checkout.closed":
          // Closing the overlay after paying is the normal end of a purchase.
          if (active) go("cancelled");
          break;
        case "checkout.error":
          if (active) go("error");
          break;
      }
    },
    [go],
  );

  // Load Paddle.js and ask it for localized prices. A price that cannot be
  // previewed is shown as "at checkout", never as a number we made up. Keyed
  // on the values, not the config object: every router.refresh() hands this
  // component a new (equal) object, and that must not re-run Paddle's setup.
  const { environment, clientToken } = config;
  const priceKey = config.packs.map((p) => p.priceId).join(",");
  useEffect(() => {
    let alive = true;
    ensurePaddle({ environment, clientToken })
      .then((paddle) => previewPrices(paddle, priceKey.split(",")))
      .then((out) => {
        if (alive) setPrices(out);
      })
      .catch(() => {
        // Not fatal here: the prices read "at checkout", and a click retries
        // the load and says so if it fails again.
      });
    return () => {
      alive = false;
    };
  }, [environment, clientToken, priceKey]);

  // After payment: re-read the page (the balance comes from the server) until
  // the webhook's credit shows up, or say plainly that it is taking long.
  const [pollTick, setPollTick] = useState(0);
  useEffect(() => {
    if (phase !== "paid") return;
    if (purchaseArrived(balanceAtCheckout.current, balance)) {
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
      // A refresh that returns the same balance re-renders nothing; the tick
      // schedules the next attempt regardless.
      setPollTick((n) => n + 1);
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [phase, balance, pollTick, router, go]);

  async function buy(pack: SellablePack) {
    if (phaseRef.current === "opening" || phaseRef.current === "open") return;
    setSelectedPack(pack.id);
    go("opening");
    balanceAtCheckout.current = balance;
    const timer = window.setTimeout(() => go("load_failed"), OPEN_TIMEOUT_MS);
    openingTimer.current = timer;
    try {
      const paddle = await ensurePaddle({ environment, clientToken });
      // A timeout or navigation can make this SDK load obsolete.
      if (openingTimer.current !== timer) return;
      paddle.Update({ eventCallback: onEvent });
      paddle.Checkout.open({
        items: [{ priceId: pack.priceId, quantity: 1 }],
        customData: checkoutCustomData(orgId, userId),
        ...(email ? { customer: { email } } : {}),
        settings: {
          displayMode: "overlay",
          theme: resolvedTheme(),
          locale: paddleLocale(locale),
          allowLogout: false,
          variant: "one-page",
        },
      });
    } catch {
      if (openingTimer.current === timer) go("load_failed");
    }
  }

  const message: Partial<Record<Phase, { text: string; ok?: boolean }>> = {
    paid: { text: cp.packPaid, ok: true },
    arrived: { text: cp.packArrived, ok: true },
    slow: { text: cp.packSlow },
    cancelled: { text: cp.cancelled },
    error: { text: t.addCredits.checkoutIssue },
    load_failed: { text: t.addCredits.checkoutFailed },
  };
  const msg = message[phase];
  const checkoutActive = phase === "opening" || phase === "open";
  const feedbackIsError = phase === "error" || phase === "load_failed";
  const feedback = msg && (
    <p
      id={feedbackId}
      className="m-0 text-sm"
      style={{ color: msg.ok ? "var(--color-ok)" : feedbackIsError ? "var(--color-fail)" : "var(--color-muted)" }}
      data-buy-message={phase}
      role={feedbackIsError ? "alert" : "status"}
    >
      {msg.text}
    </p>
  );
  const validity =
    packValidMonths === undefined
      ? cp.packTermsBase
      : packValidMonths === null
        ? cp.packTermsNever
        : fmt(cp.packTermsMonths, { months: packValidMonths });

  return (
    <section id="topups" tabIndex={-1} className="panel flex scroll-mt-7 flex-col gap-5 p-5 sm:p-6" aria-labelledby="topups-title">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="topups-title" className="t-section">
            {cp.packsTitle}
          </h2>
          {config.environment === "sandbox" && (
            <Chip plain tone="warn">
              {cp.testMode}
            </Chip>
          )}
        </div>
        <p className="text-sm font-light text-[var(--color-muted)]">
          {cp.packsLead}
        </p>
        {extraOff && (
          <p className="text-sm leading-relaxed" data-extra-off-note>
            {t.usage.credits.packsOff}{" "}
            <Link href={path("/usage") + "#extra"} className="tap-link text-[var(--color-primary)] underline underline-offset-2">
              {t.usage.refusal.openUsage}
            </Link>
          </p>
        )}
      </div>

      {/* The terms come before the buttons: read before any checkout opens. */}
      <p className="text-xs leading-relaxed text-[var(--color-muted)]" data-purchase-terms>
        {validity} {cp.refunds}{" "}
        <Link href="/terms#credits" className="underline underline-offset-2 hover:text-[var(--color-fg)]">
          {cp.termsLink}
        </Link>
      </p>

      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {config.packs.map((pack) => {
          const selected = selectedPack === pack.id;
          const opening = phase === "opening" && selected;
          return (
            <li key={pack.id} className="flex flex-col gap-3 rounded-[var(--ns-r-panel)] border border-[var(--color-border)] p-4">
              <span className="text-[15px] font-medium">{t.credits.buy.pack[pack.id]}</span>
              <div className="flex flex-col gap-1">
                <span className="text-[28px] font-semibold leading-none">
                  <Timecode value={pack.credits} locale={locale} />
                </span>
                <span className="text-sm text-[var(--color-muted)]">{cp.unit}</span>
              </div>
              <Equivalents credits={pack.credits} rates={rates} />
              <div className="mt-auto flex flex-col gap-2 border-t border-[var(--color-border)] pt-3">
                {/* The price is the provider's quote, drawn as given; with none, the key says so in words. */}
                {!prices[pack.priceId] && <span className="text-xs text-[var(--color-muted)]">{cp.priceAtCheckout}</span>}
                <PriceButton
                  className="credit-purchase-action"
                  tone="quiet"
                  onClick={() => buy(pack)}
                  aria-disabled={checkoutActive || undefined}
                  aria-busy={opening || undefined}
                  aria-describedby={selected && feedback ? feedbackId : undefined}
                  label={opening ? cp.opening : cp.buy}
                  priceText={prices[pack.priceId] ?? null}
                />
                {selected && feedback}
              </div>
            </li>
          );
        })}
      </ul>
      {rates && <p className="text-xs text-[var(--color-muted)]">{cp.eq.note}</p>}

      {!config.packs.some((pack) => pack.id === selectedPack) && feedback}

      {/* Legal disclosure, not branding: the Merchant of Record must be named before payment. */}
      <p className="text-xs text-[var(--color-muted)]">
        {t.credits.buy.merchant}{" "}
        <Link href="/terms" className="underline">
          {t.credits.buy.terms}
        </Link>
      </p>
    </section>
  );
}

/** For an editor or viewer of a paying organization: who can buy, not a button. */
export function BuyCreditsAdminOnly() {
  const { t } = useI18n();
  return <div className="panel p-5 sm:p-6 text-sm text-[var(--color-muted)]">{t.credits.buy.adminOnly}</div>;
}
