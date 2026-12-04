"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Coins } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { useChannelPath } from "@/lib/channels-client";
import { formatCredits } from "@/lib/credits";
import {
  formatPercent,
  planAllowance,
  relativeUntil,
  usageLimits,
  USAGE_LINKS,
  type FreeGap,
  type PlanAllowance,
  type UsageSummary,
} from "@/lib/usage";
import { Chip } from "@/components/ui/Chip";
import { Meter } from "@/components/ui/Meter";
import { Timecode } from "@/components/ui/Timecode";
import { useConfirm } from "@/components/feedback/ConfirmDialog";
import { entitlementText } from "@/components/pricing/PlanMatrix";
import { pluralForm } from "@/components/credits/Equivalents";
import { useDay } from "@/components/usage/useDay";
import { ErrorState, reloadPageWithFocus, SLOW_RETRY_MS } from "@/components/ReadError";

/**
 * The Usage page: how much of the plan's credits this billing period has been
 * used, the plan's other real limits, and the extra-credits switch with the
 * balance behind it. Every figure is the workspace's own, read through
 * usage_summary() (migration 0094); a state the data does not support is
 * written as that state (expired, not yet added, Free), never as 0% or a
 * made-up meter. There are no weekly or per-session meters: the platform has
 * none.
 *
 * Nothing here spends or buys: "Buy credits" and "Upgrade plan" are links to
 * the Credits page, where the terms and the price are on screen before any
 * checkout. The one write is the switch, through set_use_extra_credits(),
 * which the database only allows the person who runs the workspace.
 */
export function UsageView({
  summary,
  nowMs,
  orgId,
  canChange,
  canBuy,
  creditsReadFailed = false,
  canUpgrade,
  gaps,
}: {
  summary: UsageSummary;
  /** The server's clock, so server and browser agree on "in 21 days". */
  nowMs: number;
  orgId: string;
  /** The person who runs this workspace (the database re-checks). */
  canChange: boolean;
  /** The Credits page offers top-up packs here. */
  canBuy: boolean;
  /** The credit balance could not be read, so whether packs can be bought here is unknown. */
  creditsReadFailed?: boolean;
  /** A plan above this one is on the Credits page's plan cards, and this workspace is out of room (or on Free). */
  canUpgrade: boolean;
  /** What Free does not include, from the price list. */
  gaps: FreeGap[];
}) {
  const allowance = planAllowance(summary);
  const limits = usageLimits(summary);
  const showLimits = limits.runs !== null || limits.priority !== null || limits.api !== null;
  return (
    <div className="flex max-w-[64rem] flex-col gap-[var(--ns-gap)]">
      {allowance.kind === "free" ? (
        <FreePlan summary={summary} gaps={gaps} canUpgrade={canUpgrade} />
      ) : (
        <PlanCredits summary={summary} allowance={allowance} nowMs={nowMs} canChange={canChange} />
      )}
      <div className="g4-cols">
        {showLimits && allowance.kind !== "free" && <PlanLimits summary={summary} />}
        <ExtraCredits
          summary={summary}
          orgId={orgId}
          canChange={canChange}
          canBuy={canBuy}
          creditsReadFailed={creditsReadFailed}
          canUpgrade={canUpgrade && allowance.kind !== "free"}
          // The Free plan's own upgrade key is the page's one filled key.
          keyTaken={allowance.kind === "free" && canUpgrade}
        />
      </div>
    </div>
  );
}

/** A "{n} …" sentence with its figure in the counter face; {unit} is the credit word for that number. */
function withFigure(template: string, n: number, locale: string, unit: string) {
  const [before, after = ""] = template.replace("{unit}", unit).split("{n}");
  return (
    <>
      {before}
      <Timecode value={n} locale={locale} className="t-figure" wrapGroups />
      {after}
    </>
  );
}

function unitOf(n: number, locale: string, forms: Parameters<typeof pluralForm>[0]): string {
  return pluralForm(forms, n, locale);
}

// ── plan credits ─────────────────────────────────────────────────────────────

function PlanHeading({ id, title, lead, name, status, pastDue }: {
  id: string;
  title: string;
  lead: string;
  name: string;
  status?: string;
  pastDue?: boolean;
}) {
  const chipClass = "min-w-0 max-w-full py-1 [&>span]:whitespace-normal [&>span]:[overflow-wrap:anywhere]";
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex min-w-0 grow basis-56 flex-col gap-1.5">
        <h2 id={id} className="t-section [overflow-wrap:anywhere]">{title}</h2>
        <p className="text-sm font-light text-[var(--color-muted)]">{lead}</p>
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-start gap-1.5 sm:justify-end">
        <Chip plain tone="lit" className={chipClass}>{name}</Chip>
        {status && <Chip plain tone={pastDue ? "warn" : undefined} className={chipClass}>{status}</Chip>}
      </div>
    </div>
  );
}

function PlanCredits({ summary, allowance, nowMs, canChange }: {
  summary: UsageSummary;
  allowance: PlanAllowance;
  nowMs: number;
  canChange: boolean;
}) {
  const { t, locale } = useI18n();
  const u = t.usage;
  const forms = t.shell.creditUnit;
  const titleId = useId();
  const day = useDay();
  const status = summary.subscription?.status;

  return (
    <section id="plan" className="panel ns-desk flex scroll-mt-7 flex-col gap-5" aria-labelledby={titleId}>
      <PlanHeading
        id={titleId}
        title={u.plan.title}
        lead={u.plan.lead}
        name={summary.plan?.name ?? t.common.unknown}
        status={status && status !== "active" ? t.plans.status[status] : undefined}
        pastDue={status === "past_due"}
      />

      {allowance.kind === "period" && <Period summary={summary} allowance={allowance} nowMs={nowMs} canChange={canChange} />}

      {allowance.kind === "ended" && (
        <p className="text-sm leading-relaxed" role="status">
          {fmt(u.plan.ended, { date: day(allowance.endedAt) })}
        </p>
      )}
      {allowance.kind === "none" && (
        <p className="text-sm leading-relaxed" role="status">
          {u.plan.none}
        </p>
      )}

      {summary.bonus.available > 0 && (
        <p className="text-sm leading-relaxed text-[var(--color-muted)]">
          {fmt(u.plan.bonus, {
            n: formatCredits(summary.bonus.available, locale),
            unit: unitOf(summary.bonus.available, locale, forms),
          })}
        </p>
      )}
    </section>
  );
}

function Period({
  summary,
  allowance,
  nowMs,
  canChange,
}: {
  summary: UsageSummary;
  allowance: Extract<PlanAllowance, { kind: "period" }>;
  nowMs: number;
  canChange: boolean;
}) {
  const { t, locale } = useI18n();
  const u = t.usage;
  const forms = t.shell.creditUnit;
  const day = useDay();
  const pct = formatPercent(allowance.percent, locale);
  const used = formatCredits(allowance.spent, locale);
  const total = formatCredits(allowance.granted, locale);
  const heldN = allowance.held;
  const rel = relativeUntil(allowance.periodEnd, nowMs, locale);
  const date = allowance.periodEnd ? day(allowance.periodEnd) : null;
  const when = date ? `${fmt(allowance.ends ? u.plan.ends : u.plan.renews, { date })}${rel ? ` · ${rel}` : ""}` : null;
  const outOfPlan = allowance.left <= 0;
  const [before, after = ""] = u.plan.usedPercent.split("{pct}");

  const hasExtra = summary.extra.available > 0;
  const canSpend = summary.spendableNow > 0;
  const extraOff = hasExtra && !summary.extraEnabled;
  const extraSettingsCanHelp = !canSpend && extraOff;
  let nextStep: string | null = null;
  if (!canSpend) {
    nextStep = extraOff ? u.plan.usedUpOff : u.plan.usedUpNone;
  } else if (hasExtra && summary.extraEnabled) {
    nextStep = u.plan.usedUpOn;
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm [overflow-wrap:anywhere]" data-plan-used
          style={{ color: outOfPlan ? "var(--color-warn)" : "var(--color-fg)" }}>
          {before && <span className="min-w-0">{before}</span>}
          <span className="t-figure ns-tc">{pct}</span>
          {after && <span className="min-w-0">{after}</span>}
        </p>
        {/* The period's credits as a ladder: lit = used, hatched = on hold for runs
            in progress, outlined = left. Drawn from the real figures only. */}
        <Meter
          className="usage-meter"
          value={allowance.spent}
          held={allowance.held}
          max={allowance.granted}
          segments={20}
          size="lg"
          label={u.plan.meterLabel}
          valueText={`${fmt(u.plan.usedPercent, { pct })}: ${fmt(u.plan.usedOf, { used, total, unit: unitOf(allowance.granted, locale, forms) })}`}
        />
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-sm">
          <span className="min-w-0">
            <Timecode value={allowance.spent} locale={locale} wrapGroups /> / <Timecode value={allowance.granted} locale={locale} wrapGroups />{" "}
            <span className="text-[var(--color-muted)]">{unitOf(allowance.granted, locale, forms)}</span>
          </span>
          <span className="text-[var(--color-muted)]">
            {fmt(u.plan.left, { n: formatCredits(allowance.left, locale), unit: unitOf(allowance.left, locale, forms) })}
          </span>
        </div>
      </div>

      {outOfPlan && (
        <div className="flex min-w-0 flex-col items-start gap-2 rounded-[var(--ns-r-key)] border border-[var(--color-warn)] p-3 text-sm leading-relaxed" data-plan-ran-out>
          <div role="status" className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
            <p className="font-medium">{heldN > 0 ? u.plan.noneAvailable : u.plan.usedUp}</p>
            {nextStep && <p>{nextStep}</p>}
            {extraSettingsCanHelp && !canChange && <p>{u.plan.askAdmin}</p>}
          </div>
          {extraSettingsCanHelp && canChange && (
            <a href="#extra" className="tap-link max-w-full text-[var(--color-primary)] underline underline-offset-2 [overflow-wrap:anywhere]">
              {u.plan.openExtra}
            </a>
          )}
        </div>
      )}

      {heldN > 0 && (
        <p className="text-sm leading-relaxed text-[var(--color-muted)]">
          {fmt(u.plan.held, { n: formatCredits(heldN, locale), unit: unitOf(heldN, locale, forms) })}
        </p>
      )}

      {when && (
        <div className="flex flex-col gap-0.5 border-t border-[var(--color-border)] pt-3">
          <p className="text-sm" data-plan-when>
            {when}
          </p>
          <p className="text-xs text-[var(--color-muted)]">{u.plan.carry}</p>
        </div>
      )}
    </div>
  );
}

// ── the plan's other limits ──────────────────────────────────────────────────

function PlanLimits({ summary }: { summary: UsageSummary }) {
  const { t } = useI18n();
  const u = t.usage;
  const limits = usageLimits(summary);
  const titleId = useId();
  return (
    <section id="limits" className="panel flex scroll-mt-7 flex-col gap-4" aria-labelledby={titleId}>
      <h2 id={titleId} className="t-section">
        {u.limits.title}
      </h2>
      <ul className="flex flex-col [overflow-wrap:anywhere]">
        {limits.runs && (
          <li className="flex flex-col gap-2 border-t border-[var(--color-border)] py-3 first:border-t-0 first:pt-0">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <span className="text-sm">{u.limits.runs}</span>
              <span className="text-sm font-medium" data-runs-now>
                {fmt(u.limits.runsNow, { active: limits.runs.active, limit: limits.runs.limit })}
              </span>
            </div>
            {/* One cell per run the plan starts at once, each a fixed width: a plan of 2 is two cells, not two
                slabs across the page. */}
            <div style={{ maxWidth: `${Math.max(1, Math.min(limits.runs.limit, 12)) * 44}px` }}>
              <Meter
                className="usage-meter"
                value={Math.min(limits.runs.active, limits.runs.limit)}
                max={limits.runs.limit}
                segments={Math.max(1, Math.min(limits.runs.limit, 12))}
                size="lg"
                label={u.limits.meterLabel}
                valueText={fmt(u.limits.runsNow, { active: limits.runs.active, limit: limits.runs.limit })}
              />
            </div>
            <p className="text-xs leading-relaxed text-[var(--color-muted)]">{u.limits.runsHint}</p>
          </li>
        )}
        {limits.priority !== null && (
          <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-[var(--color-border)] py-3 first:border-t-0 first:pt-0">
            <span className="text-sm">{u.limits.priority}</span>
            <span className="text-sm font-medium">{entitlementText("queue_priority", "int", limits.priority, t)}</span>
          </li>
        )}
        {limits.api !== null && (
          <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-[var(--color-border)] py-3 first:border-t-0 first:pt-0">
            <span className="text-sm">{u.limits.api}</span>
            <span className="text-sm font-medium">{entitlementText("api_access", "bool", limits.api, t)}</span>
          </li>
        )}
      </ul>
    </section>
  );
}

// ── the Free plan ────────────────────────────────────────────────────────────

function FreePlan({ summary, gaps, canUpgrade }: { summary: UsageSummary; gaps: FreeGap[]; canUpgrade: boolean }) {
  const { t, locale } = useI18n();
  const path = useChannelPath();
  const u = t.usage;
  const titleId = useId();
  const left = summary.bonus.available;
  const gapText = (g: FreeGap): string => {
    const label = u.free.gap[g.key];
    return g.key === "concurrency" ? fmt(label, { free: g.free ?? "", best: g.best ?? "" }) : label;
  };
  return (
    <section id="plan" className="panel ns-desk flex scroll-mt-7 flex-col gap-5" aria-labelledby={titleId}>
      <PlanHeading id={titleId} title={u.free.title} lead={u.free.lead} name={summary.plan?.name ?? t.common.unknown} />
      <div className="flex flex-col gap-1">
        {left > 0 ? (
          <p className="min-w-0 text-[15px]" data-free-left>
            {withFigure(u.free.left, left, locale, unitOf(left, locale, t.shell.creditUnit))}
          </p>
        ) : (
          <p className="text-sm" role="status">
            {u.free.leftNone}
          </p>
        )}
      </div>
      {gaps.length > 0 && (
        <div className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-4">
          <h3 className="text-sm font-medium">{u.free.notIncluded}</h3>
          <ul className="flex flex-col gap-1.5 text-sm text-[var(--color-muted)]">
            {gaps.map((g) => (
              <li key={g.key} className="flex items-start gap-2">
                <span aria-hidden className="mt-[7px] block size-1.5 shrink-0 rounded-[1px] bg-[var(--color-muted)]" />
                <span>{gapText(g)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {canUpgrade && (
        <Link href={path(USAGE_LINKS.upgrade)} className="btn-primary self-start text-sm">
          {u.free.upgrade}
          <ArrowUpRight className="size-3.5" aria-hidden />
        </Link>
      )}
    </section>
  );
}

// ── extra credits ────────────────────────────────────────────────────────────

const EXTRA_CREDITS_SWITCH = "extra-credits-switch";

function ExtraCredits({
  summary,
  orgId,
  canChange,
  canBuy,
  creditsReadFailed = false,
  canUpgrade,
  keyTaken = false,
}: {
  summary: UsageSummary;
  orgId: string;
  canChange: boolean;
  canBuy: boolean;
  creditsReadFailed?: boolean;
  canUpgrade: boolean;
  /** The page's one filled key is already shown elsewhere (the Free plan's upgrade). */
  keyTaken?: boolean;
}) {
  const { t, locale } = useI18n();
  const path = useChannelPath();
  const router = useRouter();
  const u = t.usage;
  const forms = t.shell.creditUnit;
  const titleId = useId();
  const labelId = useId();
  const hintId = useId();
  const recoveryId = useId();
  const [requestedOn, setRequestedOn] = useState(summary.extraEnabled);
  const [saving, setSaving] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const [failed, setFailed] = useState(false);
  const [slow, setSlow] = useState(false);
  const [reloading, setReloading] = useState(false);
  const busy = saving || refreshing;
  const on = busy ? requestedOn : summary.extraEnabled;
  const blocked = busy || failed || reloading;
  const showRecovery = failed || slow || reloading;
  const switchRef = useRef<HTMLButtonElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const { confirm, dialog } = useConfirm();
  // Locked synchronously while the sheet is open: a second tap must not open a second sheet.
  const asking = useRef(false);
  useEffect(() => {
    if (failed || reloading) return;
    if (busy) {
      const timeout = window.setTimeout(() => setSlow(true), SLOW_RETRY_MS);
      return () => window.clearTimeout(timeout);
    }
    if (reloadRef.current === document.activeElement) switchRef.current?.focus();
    setSlow(false);
  }, [busy, failed, reloading]);

  async function flip() {
    // press() checks the same; kept here so no future caller can save past a pending or refused change.
    if (blocked || !canChange) return;
    const supabase = createClient();
    if (!supabase) {
      // Nothing to save through is a failure to say, not a tap that silently does nothing.
      setFailed(true);
      return;
    }
    const next = !on;
    setSaving(true);
    setRequestedOn(next);
    let saved = false;
    try {
      const { data, error } = await supabase.rpc("set_use_extra_credits", { p_org: orgId, p_on: next });
      saved = Boolean(!error && data && typeof data === "object" && (data as Record<string, unknown>).use_extra_credits === next);
    } catch {
      // The response can be lost after the database commits.
    }
    setSaving(false);
    if (!saved) {
      setFailed(true);
      return;
    }
    startRefresh(() => router.refresh());
  }

  /**
   * Turning extra credits ON lets runs spend credits that were bought, so it asks first and a word is typed. Turning
   * it OFF protects the packs and stays one tap.
   */
  async function press() {
    if (blocked || !canChange || asking.current) return;
    // Held until the save has been started, not only while the sheet is open, so a tap in between cannot start a second.
    asking.current = true;
    try {
      if (!on) {
        const cs = t.confirmSheets;
        const ok = await confirm({
          title: cs.extraOnTitle,
          message: cs.extraOnBody,
          confirmLabel: cs.extraOnConfirm,
          tone: "primary",
          typeToConfirm: cs.extraOnWord,
          focusTitleWhenCancelClipped: true,
          details: [
            {
              label: cs.dExtraBalance,
              value: fmt(u.extra.balanceValue, {
                n: formatCredits(summary.extra.available, locale),
                unit: unitOf(summary.extra.available, locale, forms),
              }),
            },
          ],
        });
        if (!ok) return;
      }
      await flip();
    } finally {
      asking.current = false;
    }
  }

  function reload() {
    if (reloading) return;
    setReloading(true);
    reloadPageWithFocus(reloadRef.current === document.activeElement ? EXTRA_CREDITS_SWITCH : undefined);
  }

  const day = useDay();
  const extra = summary.extra.available;
  // Extra credits affect the spendable total only through the pack balance from the same snapshot.
  const packDifference = (on ? extra : 0) - (summary.extraEnabled ? extra : 0);
  const spendable = summary.spendableNow + (saving ? packDifference : 0);
  const spendableMessage = failed ? u.extra.spendableLast : saving ? u.extra.spendablePreview : u.extra.spendable;
  const switchStatus = failed ? t.common.unknown : refreshing || reloading ? u.extra.checking : saving ? u.extra.saving : on ? u.extra.on : u.extra.off;
  const expiry = summary.extra.soonestExpiry ? fmt(u.extra.expires, { date: day(summary.extra.soonestExpiry) }) : null;
  return (
    <section id="extra" className="panel flex scroll-mt-7 flex-col gap-5" aria-labelledby={titleId} tabIndex={-1}>
      <div className="flex flex-col gap-1.5">
        <h2 id={titleId} className="t-section [overflow-wrap:anywhere]">
          {u.extra.title}
        </h2>
        <p className="text-sm font-light text-[var(--color-muted)]">{u.extra.lead}</p>
      </div>

      <div className="flex flex-col gap-2">
        <button
          ref={switchRef}
          id={EXTRA_CREDITS_SWITCH}
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={labelId}
          aria-describedby={showRecovery ? `${hintId} ${recoveryId}` : hintId}
          onClick={press}
          // Keep keyboard focus here while the click handler blocks presses during the save and refresh.
          disabled={!canChange}
          aria-disabled={blocked || undefined}
          aria-busy={busy || reloading || undefined}
          className="usage-switch"
          data-on={failed ? undefined : on ? "true" : "false"}
        >
          <span id={labelId} className="min-w-0 flex-1 basis-[12rem] text-left text-[15px] font-medium leading-snug">
            {u.extra.toggleLabel}
          </span>
          <span aria-hidden className="usage-switch-key">
            {!failed && <span className="usage-switch-lamp" />}
            <span>{switchStatus}</span>
          </span>
        </button>
        <p id={hintId} className="text-sm leading-relaxed text-[var(--color-muted)]">
          {u.extra.toggleHint}
        </p>
        {!canChange && <p className="text-xs text-[var(--color-muted)]">{u.extra.adminOnly}</p>}
        {showRecovery && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p id={recoveryId} role={failed ? "alert" : "status"} className="min-w-0 grow basis-48 text-sm text-[var(--color-muted)]">
              {failed ? u.extra.saveFailed : u.extra.saveDelayed}
            </p>
            <button
              ref={reloadRef}
              type="button"
              onClick={reload}
              aria-disabled={reloading || undefined}
              className="btn-quiet min-h-11 max-w-full whitespace-normal text-sm aria-disabled:opacity-40"
            >
              {reloading ? t.common.retrying : t.common.retryReloadPage}
            </button>
          </div>
        )}
      </div>

      <dl className="flex flex-col gap-1 rounded-[var(--ns-r-key)] border border-[var(--color-border)] p-4">
        <dt className="text-xs text-[var(--color-muted)]">{u.extra.balance}</dt>
        <dd className="flex flex-wrap items-baseline gap-x-2">
          <span className="t-figure min-w-0 max-w-full" data-extra-balance>
            <Timecode value={extra} locale={locale} wrapGroups />
          </span>
          <span className="text-sm text-[var(--color-muted)]">{unitOf(extra, locale, forms)}</span>
        </dd>
        {extra > 0 && <dd className="text-xs text-[var(--color-muted)]">{expiry ?? u.extra.noExpiry}</dd>}
        {extra <= 0 && <dd className="text-sm text-[var(--color-muted)]">{u.extra.none}</dd>}
        {extra > 0 && !on && !blocked && <dd className="text-sm">{u.extra.waitingOff}</dd>}
      </dl>

      <p className="text-sm text-[var(--color-muted)]" data-spendable aria-live="polite">
        {refreshing || reloading
          ? u.extra.spendableChecking
          : fmt(spendableMessage, { n: formatCredits(spendable, locale), unit: unitOf(spendable, locale, forms) })}
      </p>

      {/* A failed balance read hides the buy link; say so with a retry instead of quietly dropping it. */}
      {creditsReadFailed && <ErrorState compact message={t.credits.readFailed} retryFocusId="extra" />}
      {(canBuy || canUpgrade) && (
        <div className="flex flex-wrap gap-2">
          {canBuy && (
            <Link href={path(USAGE_LINKS.buy)} className={`${keyTaken ? "btn-quiet" : "btn-primary"} text-sm`}>
              <Coins className="size-3.5" aria-hidden />
              {u.extra.buy}
            </Link>
          )}
          {canUpgrade && (
            <Link href={path(USAGE_LINKS.upgrade)} className={`${canBuy || keyTaken ? "btn-quiet" : "btn-primary"} text-sm`}>
              {u.extra.upgrade}
              <ArrowUpRight className="size-3.5" aria-hidden />
            </Link>
          )}
        </div>
      )}
      {dialog}
    </section>
  );
}
