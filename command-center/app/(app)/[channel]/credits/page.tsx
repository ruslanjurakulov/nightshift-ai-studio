import { Suspense } from "react";
import { isSupabaseConfigured } from "@/lib/config";
import { NotConfigured } from "@/components/NotConfigured";
import { PageHeader } from "@/components/PageHeader";
import { CreditActivity } from "@/components/credits/CreditActivity";
import { BalanceHero } from "@/components/credits/BalanceHero";
import { GrantCreditsForm } from "@/components/credits/GrantCreditsForm";
import { CreditPricesEditor } from "@/components/credits/CreditPricesEditor";
import { BuyCredits, BuyCreditsAdminOnly } from "@/components/credits/BuyCredits";
import { DodoBuyCredits } from "@/components/credits/DodoBuyCredits";
import { DodoPurchaseHistory } from "@/components/credits/DodoPurchaseHistory";
import { readDodoPurchaseHistory } from "@/lib/server/dodo-history";
import { atLeast } from "@/lib/auth/roles-shared";
import { getOrgContext } from "@/lib/orgs-server";
import { createClient } from "@/lib/supabase/server";
import { getDictionary } from "@/lib/i18n/server";
import { configHints } from "@/lib/server/config-hints";
import { txnLabel } from "@/lib/account";
import { UNIT_USD, chargePerUnit, coerceTransactions, inviteCardShown, isCreditExempt } from "@/lib/credits";
import { creditsEnforced, readCreditAccount, readCreditPriceList, readCreditPrices } from "@/lib/server/credits";
import { buyAccess, paddleConfig } from "@/lib/paddle";
import { PLAN_ENV, balanceSplit, generationRates, planMatrix, subscribeAccess } from "@/lib/plans";
import { DODO_CATALOG_PLAN_PRICES, dodoBuyAccess, dodoViewFor } from "@/lib/dodo";
import { withDodoPlans } from "@/lib/payments";
import { paddleClientFor, paddleTestOrgs, paymentsProvider } from "@/lib/server/payments";
import { dodoServer } from "@/lib/server/dodo-api";
import { CREDIT_EXPIRY_MONTHS } from "@/lib/legal";
import { readSellableModels } from "@/lib/creative/registry";
import { planValue, readBillingSummary, readCreditLots, readPlanCatalog } from "@/lib/server/plans";
import { PlanPanel } from "@/components/credits/PlanPanel";
import { CreditLots } from "@/components/credits/CreditLots";
import { InviteAdminPanel } from "@/components/credits/InviteAdminPanel";
import { ReferralAdminPanel } from "@/components/credits/ReferralAdminPanel";
import { ReferralCardSkeleton } from "@/components/credits/ReferralCard";
import { ReferralSection } from "@/components/credits/ReferralSection";
import { UsageLinkCard } from "@/components/usage/UsageLinkCard";
import { readUsageSummary } from "@/lib/server/usage";
import { readInviteAdmin, readMyInvite } from "@/lib/server/friend-invites";
import { readReferralAdmin } from "@/lib/server/referrals";
import { ErrorState } from "@/components/ReadError";
import { readFailed } from "@/lib/readState";
import { ScrollToHash } from "@/components/navigation/ScrollToHash";
import { CREDITS_HEADING } from "@/lib/navigation";
import { OwnerGrantForm } from "@/components/credits/OwnerGrantForm";
import { OwnerRecentGrants } from "@/components/credits/OwnerRecentGrants";
import { OwnerPriceHistory } from "@/components/credits/OwnerPriceHistory";
import { ownerRpcOn } from "@/lib/server/owner-rpc";
import { readGrantWindow, readOwnerSecurity, readPriceHistory } from "@/lib/server/owner-reads";
import { LEDGER_UNITS } from "@/lib/server/ledger-units";
import { ledgerUnitMeanings } from "@/lib/server/ledger-unit-labels";
import "./credits-page.css";
import { ownerAccess } from "@/lib/server/owner-analytics";
import { HubLink } from "@/components/models-hub/HubLink";

const FAILED_READ = { state: "failed" as const };

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function generateMetadata() {
  const { t } = await getDictionary();
  return { title: `${t.credits.title} · ${t.brand.name}` };
}

/**
 * The current organization's credits, phone-first: the balance at the top
 * (available, on hold for jobs in progress, and by source with expiry), then
 * the plans and top-up packs with what each buys at today's prices and their
 * terms before the buttons, then the history in plain language. For a
 * platform owner/admin, the grant form and the price list editor at the end.
 *
 * Everything is read as the signed-in user; migration 0020's policies decide
 * what they see (their own organization's rows, the platform price list).
 * Writes go through the database too: grant_credits() refuses anyone but a
 * platform owner/admin, and credit_prices accepts writes only from them — the
 * forms are offered to the same people, so nobody sees a control that would
 * be refused.
 *
 * Buying credits (Paddle's overlay checkout) is offered to an owner/admin of
 * an organization that pays, when this deployment has Paddle configured. The
 * page never credits anything itself: the Paddle webhook does, with the
 * service role, outside this app (supabase/functions/paddle-webhook).
 */
export default async function CreditsPage() {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const { t, locale } = await getDictionary();
  const [org, supabase] = await Promise.all([getOrgContext(), createClient()]);
  const header = (
    <>
      <ScrollToHash />
      <PageHeader icon="credits" title={t.credits.title} subtitle={t.credits.subtitle} titleFocusId={CREDITS_HEADING} />
    </>
  );
  const note = (text: string) => (
    <div className="rhythm ns-open">
      {header}
      <div className="panel p-5 sm:p-6 text-sm text-[var(--color-muted)]">{text}</div>
    </div>
  );

  if (!supabase || !org.supported) return note(t.org.notMigrated);
  if (!org.current) return note(t.credits.noOrg);
  const orgId = org.current.id;

  const [acct, priceRes, txns, admin, userRes, catalogRead, summaryRead, lotsRead, modelsRead, inviteRead, usageRead] = await Promise.all([
    readCreditAccount(supabase, orgId),
    readCreditPrices(supabase),
    supabase
      .from("credit_transactions")
      .select("id,kind,amount,balance_after,reserved_after,job_id,note,created_at")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(200),
    supabase.rpc("is_platform_admin"),
    supabase.auth.getUser(),
    // Plans (0034). Each read is ok / unsupported (migration not applied: the
    // page shows what it showed before) / failed (unknown: never a plan name,
    // "Free", a 0 or an empty list in its place).
    readPlanCatalog(supabase).catch(() => FAILED_READ),
    readBillingSummary(supabase, orgId).catch(() => FAILED_READ),
    readCreditLots(supabase, orgId).catch(() => FAILED_READ),
    readSellableModels(supabase),
    // Invite friends (0092): the person's own link and progress. Unsupported
    // (not applied yet) leaves the card out; a failed read says so.
    readMyInvite(supabase),
    // Usage (0094): the extra-credits switch, so the packs and the balance can say it is off.
    readUsageSummary(supabase, orgId).catch(() => FAILED_READ),
  ]);
  if (!acct.supported || !priceRes.supported) return note(t.credits.notMigrated);

  const exempt = isCreditExempt(orgId);
  const showInvite = inviteCardShown(org.current, inviteRead.state);
  const platformAdmin = admin.data === true;
  // The operator tools below name the server's credit and payment variables, from server-only copy, for the platform admin only.
  const creditHints = platformAdmin ? (configHints(locale)?.credits ?? null) : null;
  // The editor needs the base rates, margins and notes: the raw list, which
  // the database (0084) shows a platform owner/admin only. Never read for
  // anyone else, so a member's page never carries a margin.
  const priceList = platformAdmin ? await readCreditPriceList(supabase) : null;
  // The Models hub (/owner/models) is the platform owner's alone: an admin who is not the owner, and every member, see no way there.
  const hubOwner = platformAdmin && (await ownerAccess()) === "owner";
  const [referralAdmin, inviteAdmin] = platformAdmin ? await Promise.all([readReferralAdmin(supabase), readInviteAdmin(supabase)]) : [null, null];
  // NIGHTSHIFT_OWNER_RPC=on: grants, prices and their history go through the server's audited, capped functions
  // (migration 0107). Off, or 0107 not applied yet (owner_security_get does not exist): the page is what it was.
  const ownerSecurity = platformAdmin && ownerRpcOn() ? await readOwnerSecurity(supabase) : null;
  const rpcActive = ownerSecurity !== null && ownerSecurity.state !== "unsupported";
  const sec = ownerSecurity?.state === "ok" ? ownerSecurity.value : null;
  const [grantWindow, priceHistory] = rpcActive
    ? await Promise.all([
        sec?.reverseWindowDays != null ? readGrantWindow(supabase, orgId, sec.reverseWindowDays) : null,
        readPriceHistory(supabase),
      ])
    : [null, null];
  // acct.account is null exactly when the read failed: the balance is unknown,
  // and no figure, purchase flow or "no prices" line may stand in for it.
  const account = acct.account;
  const balanceUnknown = acct.failed || account === null;
  const transactions = coerceTransactions(txns.data);
  const ledgerFailed = readFailed(txns) || !Array.isArray(txns.data) || transactions.length !== txns.data.length;
  const activity = ledgerFailed ? null : transactions.map((row) => ({
    id: row.id,
    kind: row.kind,
    amount: row.amount,
    balanceAfter: row.balanceAfter,
    reservedAfter: row.reservedAfter,
    createdAt: row.createdAt,
    label: txnLabel(row),
    supportRef: platformAdmin ? row.jobId : null,
  }));
  const user = userRes.data.user;
  // PAYMENTS_PROVIDER (lib/payments.ts): `paddle` (empty, the default) reads exactly what it always read; `dodo` sells
  // the same packs and plans through Dodo's checkout instead, and Paddle's checkout is not offered at all.
  const dodoMode = paymentsProvider() === "dodo";
  // Test mode sells only to the allow-listed test workspaces (DODO_TEST_ORG_IDS); every other one sees nothing on sale.
  const dodoCfg = dodoMode ? dodoServer() : null;
  const dodo = dodoMode ? dodoViewFor(dodoCfg, orgId) : null;
  const dodoTestOnly = dodoMode && dodoCfg !== null && dodo === null;
  // Paddle's sandbox, likewise, sells only to PADDLE_TEST_ORG_IDS: a test card must not buy real credits (the webhook agrees).
  const paddleSells = !dodoMode && paddleConfig !== null && paddleClientFor(orgId) !== null;
  const paddleTestOnly = !dodoMode && paddleConfig !== null && !paddleSells;
  const buy = dodoMode ? dodoBuyAccess(orgId, org.current.role, dodo) : buyAccess(orgId, org.current.role, paddleConfig, paddleTestOrgs());
  const catalog = planValue(catalogRead);
  const summary = planValue(summaryRead);
  const lots = planValue(lotsRead);
  const catalogFailed = catalogRead.state === "failed";
  const summaryFailed = summaryRead.state === "failed";
  const matrix = dodoMode
    ? withDodoPlans(planMatrix(catalog, PLAN_ENV, null), dodo, DODO_CATALOG_PLAN_PRICES, locale)
    : planMatrix(catalog, PLAN_ENV, paddleClientFor(orgId));
  // Whether the organization already has a live subscription is unknown when
  // its summary could not be read: offering a second checkout then could
  // double-charge, so nothing is offered until it reads.
  const planAccess = summaryFailed ? "hidden" : subscribeAccess(orgId, org.current.role, matrix, summary);

  // What credits buy, from today's prices: the registry's sellable models
  // (0035, priced from credit_prices) and the per-minute price. A failed or
  // missing read leaves the equivalents out — never a hand-typed figure.
  const rates = priceRes.failed ? null : generationRates(modelsRead.status === "ok" ? modelsRead.models : null, priceRes.prices);
  const split = balanceSplit(account, summary, lots);
  // How long pack credits last: the database's policy (0034) when it was read;
  // before 0034 the deployment's documented term; otherwise not stated.
  const packValidMonths =
    catalogRead.state === "ok"
      ? catalogRead.value.packValidMonths
      : catalogRead.state === "unsupported"
        ? CREDIT_EXPIRY_MONTHS
        : undefined;
  const offersPacks = buy === "allowed" && (dodoMode ? Boolean(dodo) : Boolean(paddleConfig)) && Boolean(account);
  const offersPlans = !exempt && Boolean(summary) && planAccess === "allowed";
  // Unknown (an unread summary, or 0094 not applied) is not "off": nothing is claimed then.
  const extraOff = usageRead.state === "ok" && !usageRead.value.extraEnabled;
  const spendableNow = account && usageRead.state === "ok" && extraOff ? usageRead.value.spendableNow : undefined;
  // The purchase history (0157): an owner/admin's, whenever Dodo sells here, even with nothing on sale today (past purchases
  // and their invoices stay theirs). The function refuses anyone else; it is not even asked for them.
  const canManageCredits = atLeast(org.current.role, "admin");
  const showHistory = dodoMode && dodoCfg !== null && !exempt && canManageCredits;
  const history = showHistory ? await readDodoPurchaseHistory(supabase, orgId) : null;

  return (
    <div className="credits-page rhythm ns-open">
      {header}

      {exempt ? (
        <div className="panel flex flex-col gap-1 p-5 sm:p-6">
          <h2 className="t-section">{t.credits.exemptTitle}</h2>
          <p className="text-sm text-[var(--color-muted)]">{t.credits.exempt}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <BalanceHero
            split={split}
            rates={rates}
            offers={{ plans: offersPlans, packs: offersPacks }}
            extraOff={extraOff}
            spendableNow={spendableNow}
          />
          {usageRead.state !== "unsupported" && <UsageLinkCard canChange={canManageCredits} />}
          {balanceUnknown && (
            <div className="panel p-5 sm:p-6">
              <ErrorState compact message={t.credits.readFailed} retryFocusId="balance-title" />
            </div>
          )}
        </div>
      )}

      {!exempt && summaryFailed && (
        <section id="plans" tabIndex={-1} className="panel flex scroll-mt-7 flex-col gap-2 p-5 sm:p-6" aria-labelledby="plan-title">
          <h2 id="plan-title" className="t-section">
            {t.plans.panelTitle}
          </h2>
          <ErrorState compact message={t.plans.billingReadFailed} retryFocusId="main" />
        </section>
      )}
      {!exempt && summary && (
        <PlanPanel
          summary={summary}
          matrix={matrix}
          access={planAccess}
          orgId={orgId}
          userId={user?.id ?? null}
          email={user?.email ?? null}
          plansUnread={catalogFailed}
          rates={rates}
          dodo={dodo}
        />
      )}

      {offersPacks && dodoMode && dodo && account && (
        <DodoBuyCredits view={dodo} balance={account.balance} rates={rates} packValidMonths={packValidMonths} extraOff={extraOff} />
      )}
      {offersPacks && !dodoMode && paddleConfig && account && (
        <BuyCredits
          config={paddleConfig}
          orgId={orgId}
          userId={user?.id ?? null}
          email={user?.email ?? null}
          balance={account.balance}
          rates={rates}
          packValidMonths={packValidMonths}
          extraOff={extraOff}
        />
      )}
      {buy === "admin_only" && <BuyCreditsAdminOnly />}
      {/* A customer of a test-mode deployment whose workspace is not a listed test one would otherwise see no button and no
          reason. Neutral words only: the variable and the list are the operator's, shown to a platform admin below. */}
      {!platformAdmin && !exempt && (paddleTestOnly || dodoTestOnly) && (
        <p role="status" className="panel p-5 text-sm text-[var(--color-muted)] sm:p-6">
          {t.credits.buy.testEnvironment}
        </p>
      )}
      {history && <DodoPurchaseHistory read={history} />}

      {/* Invite friends: for a workspace that pays (the reward is paid into it); the database refuses anyone who does not run
          the workspace. Left out before migration 0092. The referral card (0165) settles and reads the person's own referrals in
          the database; it streams in behind its own loading state, and before 0165 the section is 0092's card as it was. */}
      {showInvite && (
        <Suspense fallback={<ReferralCardSkeleton />}>
          <ReferralSection orgId={orgId} legacy={inviteRead} />
        </Suspense>
      )}

      <CreditActivity rows={activity} />

      {!exempt && lotsRead.state !== "unsupported" && <CreditLots read={lotsRead} />}

      {/* Operator tools: the deployment switch, granting, and the raw price list. */}
      {platformAdmin && (
        <>
          <p className="tnum text-xs text-[var(--color-muted)]">
            {creditsEnforced ? t.credits.enforcedOn : (creditHints?.enforcedOff ?? t.credits.enforcedOff)}
          </p>
          {!(dodoMode ? dodo : paddleSells) && !exempt && (
            <p className="tnum text-xs text-[var(--color-muted)]">
              {dodoTestOnly
                ? (creditHints?.testOnlyDodo ?? t.credits.buy.testOnlyDodo)
                : paddleTestOnly
                  ? (creditHints?.testOnlyPaddle ?? t.credits.buy.testOnlyPaddle)
                  : dodoMode
                    ? (creditHints?.notConfiguredDodo ?? t.credits.buy.notConfiguredDodo)
                    : (creditHints?.buyNotConfigured ?? t.credits.buy.notConfigured)}
            </p>
          )}
          {rpcActive ? (
            <>
              <OwnerGrantForm
                orgId={orgId}
                orgName={org.current.name}
                creditsPerUsd={priceList && !priceList.failed && priceList.prices[UNIT_USD] ? chargePerUnit(priceList.prices[UNIT_USD]) : null}
                limits={{
                  perCall: sec?.grantMaxPerCall ?? null,
                  per24h: sec?.grantMax24h ?? null,
                  granted24h: grantWindow?.state === "ok" ? grantWindow.value.granted24h : null,
                  windowDays: sec?.reverseWindowDays ?? null,
                }}
              />
              <OwnerRecentGrants
                orgName={org.current.name}
                grants={grantWindow?.state === "ok" ? grantWindow.value.grants : null}
                windowDays={sec?.reverseWindowDays ?? 14}
                failed={grantWindow?.state !== "ok"}
              />
            </>
          ) : (
            <GrantCreditsForm
              orgId={orgId}
              orgName={org.current.name}
              creditsPerUsd={priceList && !priceList.failed && priceList.prices[UNIT_USD] ? chargePerUnit(priceList.prices[UNIT_USD]) : null}
            />
          )}
          {referralAdmin?.state === "ok" && <ReferralAdminPanel admin={referralAdmin.value} />}
          {referralAdmin?.state === "failed" && (
            <div className="panel p-5 sm:p-6">
              <h2 className="t-section">{t.referral.adminTitle}</h2>
              <ErrorState compact message={t.referral.adminReadFailed} />
            </div>
          )}
          {/* Before 0165: 0092's settings panel, as it was. */}
          {referralAdmin?.state === "unsupported" && inviteAdmin?.state === "ok" && <InviteAdminPanel admin={inviteAdmin.value} />}
          {referralAdmin?.state === "unsupported" && inviteAdmin?.state === "failed" && (
            <div className="panel p-5 sm:p-6">
              <h2 className="t-section">{t.invite.adminTitle}</h2>
              <ErrorState compact message={t.invite.adminReadFailed} />
            </div>
          )}
          {!priceList || priceList.failed || !priceList.supported ? (
            <div className="panel p-5 sm:p-6">
              <h2 className="t-section">{t.credits.pricesTitle}</h2>
              <ErrorState compact />
            </div>
          ) : (
            <>
              <CreditPricesEditor
                prices={Object.values(priceList.prices)}
                canEdit
                ledgerUnits={LEDGER_UNITS}
                unitMeanings={ledgerUnitMeanings(t.credits.unitMeaning)}
                rpc={rpcActive ? { maxRatio: sec?.priceMaxRatio ?? null } : undefined}
              />
              {rpcActive && (
                <OwnerPriceHistory
                  history={priceHistory?.state === "ok" ? priceHistory.value : null}
                  prices={Object.values(priceList.prices)}
                  maxRatio={sec?.priceMaxRatio ?? null}
                  unitMeanings={ledgerUnitMeanings(t.credits.unitMeaning)}
                />
              )}
              {hubOwner && <HubLink label={t.modelsHub.links.hub} />}
            </>
          )}
        </>
      )}
    </div>
  );
}
