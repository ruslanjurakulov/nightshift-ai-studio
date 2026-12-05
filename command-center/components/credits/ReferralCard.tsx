"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Send, Share2 } from "lucide-react";
import { useI18n } from "@/lib/i18n/context";
import { fmt } from "@/lib/i18n";
import { formatCredits } from "@/lib/credits";
import { inviteUrl } from "@/lib/friend-invites";
import { InviteLink, useInviteCreation } from "@/components/credits/InviteLink";
import { hasReferrals, telegramShareUrl, type MyReferrals } from "@/lib/referrals";
import { REFERRAL_PATH } from "@/lib/public-paths";

/**
 * "Invite friends" on the Credits page (migration 0165): the person's link, Copy / Share / Telegram, the reward terms in one
 * line, and their own referrals as the database counts them — joined, qualified, pending, credits earned.
 *
 * Every number is the database's (claim_referral_rewards(), read server-side in the member's own session). A referral on hold
 * shows as "pending" with the date its hold ends, never as credits: it is not earned until the payment can no longer be
 * refunded. Nothing here grants, settles or spends: the only write is create_friend_invite(), which makes the link (0092).
 */
export function ReferralCard({ referrals, orgId }: { referrals: MyReferrals; orgId: string }) {
  const { t, locale } = useI18n();
  const c = t.referral;
  const [state, setState] = useState(referrals);
  const [origin, setOrigin] = useState("");
  const [canShare, setCanShare] = useState(false);
  const [shareState, setShareState] = useState<"idle" | "sharing" | "failed">("idle");
  const sharePending = useRef(false);
  const shareErrorId = useId();
  // create_friend_invite still answers the legacy shape. Only the new link belongs in this card.
  const { create, busy, failed, errorId, focusLink } = useInviteCreation(orgId, (next) => {
    setState((current) => ({ ...current, link: next.link }));
  });

  useEffect(() => setState(referrals), [referrals]);
  useEffect(() => {
    setOrigin(window.location.origin);
    setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function");
  }, []);

  const url = state.link && origin ? inviteUrl(origin, state.link.token) : "";

  async function onShare() {
    if (!url || !canShare || sharePending.current) return;
    sharePending.current = true;
    setShareState("sharing");
    try {
      await navigator.share({ title: c.title, text: c.shareText, url });
      setShareState("idle");
    } catch (error) {
      setShareState(error instanceof DOMException && error.name === "AbortError" ? "idle" : "failed");
    } finally {
      sharePending.current = false;
    }
  }

  const termsLine = fmt(c.terms, {
    credits: formatCredits(state.credits, locale),
    min: formatCredits(state.minCredits, locale),
    hold: state.holdDays,
    cap: state.monthlyCap,
  });
  const qualified = state.held + state.paid;
  const next = state.nextReleaseOn;
  const waiting = state.held - state.due;

  return (
    <section id="invite" className="panel flex scroll-mt-7 flex-col gap-4 p-5 sm:p-6" aria-labelledby="invite-title" data-referral-card>
      <div className="flex flex-col gap-1">
        <h2 id="invite-title" className="t-section" tabIndex={-1}>
          {c.title}
        </h2>
        <p className="max-w-[64ch] text-sm leading-relaxed text-[var(--color-muted)]" data-referral-terms>
          {termsLine}{" "}
          <Link href={REFERRAL_PATH} className="tap-link text-[var(--color-primary)] underline underline-offset-2">
            {c.termsLink}
          </Link>
        </p>
      </div>

      {!state.link ? (
        <div className="flex flex-col items-start gap-2">
          <button
            type="button"
            onClick={create}
            disabled={!state.enabled}
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            aria-describedby={failed ? errorId : undefined}
            className="btn-quiet min-h-11 px-5 text-sm disabled:opacity-40"
          >
            {busy ? c.creating : c.create}
          </button>
          {!state.enabled && <p className="text-xs text-[var(--color-muted)]">{c.closedShort}</p>}
          {failed && (
            <p id={errorId} role="alert" className="text-xs" style={{ color: "var(--color-fail)" }}>
              {c.createFailed}
            </p>
          )}
        </div>
      ) : (
        <>
          <InviteLink url={url} labels={c} focusLink={focusLink}>
            {canShare && (
              <button
                type="button"
                onClick={onShare}
                disabled={!url}
                aria-disabled={shareState === "sharing" || undefined}
                aria-busy={shareState === "sharing" || undefined}
                aria-describedby={shareState === "failed" ? shareErrorId : undefined}
                className="btn-quiet inline-flex min-h-12 items-center justify-center gap-2 px-4 text-sm disabled:opacity-40"
                data-referral-share
              >
                <Share2 aria-hidden className="size-4" />
                {c.share}
              </button>
            )}
            {url && (
              <a
                href={telegramShareUrl(url, c.shareText)}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-quiet inline-flex min-h-12 items-center justify-center gap-2 px-4 text-sm"
                data-referral-telegram
              >
                <Send aria-hidden className="size-4" />
                {c.telegram}
              </a>
            )}
            {shareState === "failed" && (
              <p id={shareErrorId} role="alert" className="w-full text-xs text-[var(--color-fail)]">
                {c.shareFailed}
              </p>
            )}
          </InviteLink>

          <div className="flex flex-col gap-2">
            <h3 className="text-xs text-[var(--color-muted)]">{c.statsLabel}</h3>
            <dl className={referralStatsGrid} data-referral-stats>
              <Stat label={c.joined} hint={c.joinedHint} value={String(state.joined)} />
              <Stat label={c.qualified} hint={c.qualifiedHint} value={String(qualified)} />
              <Stat label={c.pending} hint={c.pendingHint} value={state.held > 0 ? String(state.held) : c.pendingNone} />
              <Stat label={c.earned} hint={state.org ? fmt(c.earnedHint, { workspace: state.org.name }) : ""} value={formatCredits(state.earned, locale)} />
            </dl>
            {!hasReferrals(state) ? (
              <p className="text-sm text-[var(--color-muted)]" data-referral-empty>
                {c.empty}
              </p>
            ) : (
              <ul className="flex flex-col gap-1 text-sm text-[var(--color-fg)]" data-referral-notes>
                {waiting > 0 && next && <li>{fmt(c.heldUntil, { n: waiting, date: next })}</li>}
                {state.due > 0 && <li>{fmt(c.heldDue, { n: state.due })}</li>}
                {state.paidThisMonth > 0 && <li>{fmt(c.monthUsed, { n: state.paidThisMonth, cap: state.monthlyCap })}</li>}
                {state.clawed > 0 && <li>{fmt(c.clawed, { n: state.clawed, credits: formatCredits(state.clawedCredits, locale) })}</li>}
                {state.clawOwed > 0 && <li>{fmt(c.clawOwed, { credits: formatCredits(state.clawOwed, locale) })}</li>}
                {state.void > 0 && <li className="text-[var(--color-muted)]">{fmt(c.void, { n: state.void })}</li>}
              </ul>
            )}
            {state.milestoneCredits !== null && state.milestoneCredits > 0 && (
              <p className="text-xs text-[var(--color-muted)]">{fmt(c.milestone, { credits: formatCredits(state.milestoneCredits, locale) })}</p>
            )}
          </div>
          {!state.enabled && <p className="text-sm text-[var(--color-muted)]">{c.closed}</p>}
        </>
      )}

      <p className="max-w-[64ch] text-xs leading-relaxed text-[var(--color-muted)]">{c.notTracked}</p>
    </section>
  );
}

const referralStatsGrid = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-2";

function Stat({ label, hint, value }: { label: string; hint: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-[var(--color-border)] p-3 [overflow-wrap:anywhere]">
      <dt className="text-xs text-[var(--color-muted)]">{label}</dt>
      <dd className="tnum text-lg text-[var(--color-fg)]">{value}</dd>
      {hint && <dd className="text-[0.7rem] leading-snug text-[var(--color-muted)]">{hint}</dd>}
    </div>
  );
}

/** While the Credits page settles and reads the person's referrals (the claim runs in the database). */
export function ReferralCardSkeleton() {
  const { t } = useI18n();
  return (
    <section id="invite" className="panel flex scroll-mt-7 flex-col gap-4 p-5 sm:p-6" aria-labelledby="invite-title" aria-busy="true" data-referral-loading>
      <h2 id="invite-title" className="t-section" tabIndex={-1}>
        {t.referral.title}
      </h2>
      <p role="status" className="text-sm text-[var(--color-muted)]">
        {t.referral.loading}
      </p>
      <div className={referralStatsGrid} aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-[4.5rem] animate-pulse rounded-lg border border-[var(--color-border)] bg-[var(--color-bg)]" />
        ))}
      </div>
    </section>
  );
}
