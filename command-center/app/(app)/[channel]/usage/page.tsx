import { isSupabaseConfigured } from "@/lib/config";
import { NotConfigured } from "@/components/NotConfigured";
import { PageHeader } from "@/components/PageHeader";
import { ScrollToHash } from "@/components/navigation/ScrollToHash";
import { USAGE_HEADING } from "@/lib/navigation";
import { ErrorState, RestoreReadReloadFocus } from "@/components/ReadError";
import { UsageView } from "@/components/usage/UsageView";
import { CreditsLink } from "@/components/usage/CreditsLink";
import { getOrgContext } from "@/lib/orgs-server";
import { createClient } from "@/lib/supabase/server";
import { getDictionary } from "@/lib/i18n/server";
import { isCreditExempt } from "@/lib/credits";
import { atLeast } from "@/lib/auth/roles-shared";
import { siteBuyAccess, sitePlanMatrix } from "@/lib/server/payments";
import { subscribeAccess } from "@/lib/plans";
import { freeGaps, offerUpgrade } from "@/lib/usage";
import { planValue, readBillingSummary, readPlanCatalog } from "@/lib/server/plans";
import { readCreditAccount } from "@/lib/server/credits";
import { readUsageSummary } from "@/lib/server/usage";
import "../../app-pages-g4.css";

const FAILED_READ = { state: "failed" as const };

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function generateMetadata() {
  const { t } = await getDictionary();
  return { title: `${t.usage.title} · ${t.brand.name}` };
}

/**
 * The Usage page: how much of the plan's credits this billing period has
 * used, the plan's other limits, and the extra-credits switch (migration
 * 0094). Phone-first, one column.
 *
 * Everything is read as the signed-in person, through usage_summary(), which
 * answers for their own workspace only. The Credits page keeps buying and the
 * ledger; this page only links there ("Buy credits", "Upgrade plan"), so no
 * checkout is duplicated and the terms stay where the price is.
 *
 * Reads end three ways and never blur (CLAUDE.md #5): a real summary, "not
 * available yet" (0094 not applied: the page says so and the Credits page is
 * unchanged) and "could not read" (no figure, no 0%, a retry).
 */
export default async function UsagePage() {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const { t, locale } = await getDictionary();
  const [org, supabase] = await Promise.all([getOrgContext(), createClient()]);
  const header = (
    <>
      <ScrollToHash />
      <RestoreReadReloadFocus fallbackFocusId={USAGE_HEADING} />
      <PageHeader icon="usage" title={t.usage.title} subtitle={t.usage.subtitle} actions={<CreditsLink />} titleFocusId={USAGE_HEADING} />
    </>
  );
  const note = (text: React.ReactNode) => (
    <div className="rhythm ns-open g4">
      {header}
      <div className="panel flex flex-col items-start gap-3 p-4 text-sm text-[var(--color-muted)]">{text}</div>
    </div>
  );

  if (!supabase || !org.supported) return note(t.org.notMigrated);
  if (!org.current) return note(t.credits.noOrg);
  const orgId = org.current.id;
  const role = org.current.role;

  if (isCreditExempt(orgId)) {
    return (
      <div className="rhythm ns-open g4">
        {header}
        <div className="panel flex flex-col gap-1 p-5 sm:p-6">
          <h2 className="t-section">{t.credits.exemptTitle}</h2>
          <p className="text-sm text-[var(--color-muted)]">{t.credits.exempt}</p>
        </div>
      </div>
    );
  }

  const packAccess = siteBuyAccess(orgId, role);
  const [usageRead, catalogRead, billingRead, creditRead] = await Promise.all([
    readUsageSummary(supabase, orgId).catch(() => FAILED_READ),
    readPlanCatalog(supabase).catch(() => FAILED_READ),
    readBillingSummary(supabase, orgId).catch(() => FAILED_READ),
    packAccess === "allowed" ? readCreditAccount(supabase, orgId).catch(() => null) : null,
  ]);

  if (usageRead.state === "unsupported") return note(t.usage.notMigrated);
  if (usageRead.state === "failed") {
    return (
      <div className="rhythm ns-open g4">
        {header}
        <div className="panel p-4">
          <ErrorState compact message={t.usage.readFailed} retryFocusId={USAGE_HEADING} reloadIfStalled />
        </div>
      </div>
    );
  }

  const summary = usageRead.value;
  if (summary.exempt) {
    return (
      <div className="rhythm ns-open g4">
        {header}
        <div className="panel flex flex-col gap-1 p-5 sm:p-6">
          <h2 className="t-section">{t.credits.exemptTitle}</h2>
          <p className="text-sm text-[var(--color-muted)]">{t.credits.exempt}</p>
        </div>
      </div>
    );
  }

  const matrix = sitePlanMatrix(planValue(catalogRead), locale, orgId);
  // Credits needs a readable balance to offer packs and a billing summary to render the plans panel.
  const canBuy = Boolean(creditRead?.account);
  // A balance that could not be read (an error, or a read that threw) is a failure to show, not a quiet "no packs".
  const creditsReadFailed = packAccess === "allowed" && (creditRead === null || creditRead.failed);
  const planAccess = billingRead.state === "ok" ? subscribeAccess(orgId, role, matrix, billingRead.value) : "hidden";
  const canUpgrade = (planAccess === "allowed" || planAccess === "manage") && offerUpgrade(summary, matrix);

  return (
    <div className="rhythm ns-open g4">
      {header}
      <UsageView
        summary={summary}
        nowMs={Date.now()}
        orgId={orgId}
        canChange={atLeast(role, "admin")}
        canBuy={canBuy}
        creditsReadFailed={creditsReadFailed}
        canUpgrade={canUpgrade}
        gaps={freeGaps(matrix)}
      />
    </div>
  );
}
