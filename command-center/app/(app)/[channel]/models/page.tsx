import Link from "next/link";
import { notFound } from "next/navigation";
import { isSupabaseConfigured } from "@/lib/config";
import { NotConfigured } from "@/components/NotConfigured";
import { PageHeader } from "@/components/PageHeader";
import { ErrorState } from "@/components/ReadError";
import { ModelAvailabilityBoard } from "@/components/models/ModelAvailabilityBoard";
import { ModelDiscovery } from "@/components/models/ModelDiscovery";
import { ModelSwitchBoard } from "@/components/models/ModelSwitchBoard";
import { ModelBudgetBoard } from "@/components/models/ModelBudgetBoard";
import { isOperator } from "@/lib/auth/org-roles";
import { configHints } from "@/lib/server/config-hints";
import { viewingAsOperator } from "@/lib/server/owner-view";
import { resolvePlatformRole } from "@/lib/auth/roles";
import { modelSwitchOn, readModelSwitches } from "@/lib/server/model-switch";
import { createClient } from "@/lib/supabase/server";
import { getDictionary } from "@/lib/i18n/server";
import { isMissingFunction } from "@/lib/orgs";
import { readCreditPriceList } from "@/lib/server/credits";
import { chargedPrices } from "@/lib/credits";
import { budgetModelsFrom } from "@/lib/owner/budget";
import { readCustomerModels, readOperatorModels } from "@/lib/server/model-discovery";
import { coerceAdminModels, coerceModelTermsAcceptances, latestProbes } from "@/lib/models-admin";
import { filtersFromQuery, showsProvider } from "@/lib/models-discovery";
import { providerLabels } from "@/lib/server/provider-names";
import { getChannelPath } from "@/lib/channels-path-server";
import { ownerToolAt } from "@/lib/owner-console/tool-routes";
import { getOrgContext } from "@/lib/orgs-server";
import { ownerAccess } from "@/lib/server/owner-analytics";
import { HubLink } from "@/components/models-hub/HubLink";
import styles from "@/components/models/ModelDiscovery.module.css";
import "../../app-pages-g2.css";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Models — the catalog of generative models, by task, for whoever opens it:
 *
 *  - a customer sees only what they may use: sellable_models() (0035 and its
 *    successors: beta/ga, a successful real probe, a positive price, no open
 *    vendor terms), read under their own session;
 *  - the platform operator sees the whole registry (model_registry_admin(),
 *    which the database refuses to anyone else), each model with what keeps
 *    it off sale, and keeps the availability switches (?view=manage);
 *  - the platform OWNER, with NIGHTSHIFT_MODEL_SWITCH on, also has the model
 *    switches (?view=switch, migration 0124): a provider or a model turned OFF
 *    for now (a vendor balance is empty). That is a different thing from the
 *    availability above, which is the sale lifecycle;
 *  - the platform OWNER also has "Prices & budget" (?view=budget): every
 *    registry model with the vendor's own price and a dollar calculator
 *    (lib/owner/budget.ts). Vendor costs are the platform's, so anybody else
 *    who opens the address gets a 404 and nothing is read for them.
 *
 * Read as the signed-in person; no service key. Prices come from the live
 * price list (credit_prices) and are only shown, never edited here (the price
 * list has one editor, on the Credits page). Nothing on this page spends:
 * "Use in Studio" only fills the Studio's form.
 */
export default async function ModelsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isSupabaseConfigured) return <NotConfigured />;
  const { t, locale } = await getDictionary();
  const c = t.modelDiscovery;
  const operator = await isOperator();
  // What the default (browse) view DRAWS: the whole registry, provider names and the views bar only in the Owner account. The
  // owner's User account browses exactly what a customer does (lib/server/owner-view). The ?view= tools below keep the real
  // role: they are the owner's tools, opened from the Owner Console, and each is checked again on the server.
  const path = await getChannelPath();
  const modelsHref = path("/models");
  const asOperator = operator && (ownerToolAt(modelsHref) === "/models" || await viewingAsOperator());
  const q = await searchParams;
  const manage = operator && q.view === "manage";
  const switchView = operator && q.view === "switch";
  const budgetView = q.view === "budget";
  // The platform owner (an admin who is not the owner is not), fail closed (null is no). Asked only of an operator: a
  // customer, or anybody opening ?view=budget who is not an operator, costs no lookup. An operator is asked on every view
  // because the views' navigation, drawn on each of them, carries the owner's "Prices & budget" link.
  const platformOwner = operator && (await resolvePlatformRole()) === "owner";
  // Vendor costs are the platform owner's alone: anybody else opening the address learns nothing, not even that it exists.
  if (budgetView && !platformOwner) notFound();
  // The owner's switches (0124): the view exists only for the platform owner and only while the server variable is on (dark otherwise).
  const switchOn = modelSwitchOn();
  const isOwner = switchOn && platformOwner;
  // The Owner Console's Models hub answers the 404 to anyone but the platform owner (owner_analytics_is_owner), so only the
  // owner is shown the way there; an admin who is not the owner, or a customer, never sees the line. Asked of an operator only.
  const hubOwner = operator && (await ownerAccess()) === "owner";

  const header = (
    <PageHeader
      icon="models"
      title={budgetView ? t.modelBudget.title : c.title}
      subtitle={budgetView ? undefined : switchView ? t.modelSwitch.subtitle : manage ? t.models.subtitle : asOperator ? c.subtitleOperator : c.subtitle}
    />
  );
  // The operator's two views: the catalog, and the availability switches.
  const viewsNav = asOperator || manage || switchView || budgetView ? (
    <nav aria-label={c.viewsLabel} className={styles.views}>
      <Link href={modelsHref} aria-current={manage || switchView || budgetView ? undefined : "page"}>
        {c.viewBrowse}
      </Link>
      <Link href={`${modelsHref}?view=manage`} aria-current={manage ? "page" : undefined}>
        {c.viewManage}
      </Link>
      {isOwner && (
        <Link href={`${modelsHref}?view=switch`} aria-current={switchView ? "page" : undefined}>
          {t.modelSwitch.viewSwitch}
        </Link>
      )}
      {platformOwner && (
        <Link href={`${modelsHref}?view=budget`} aria-current={budgetView ? "page" : undefined}>
          {t.modelBudget.viewBudget}
        </Link>
      )}
    </nav>
  ) : null;
  const views = viewsNav && hubOwner ? (
    <>
      {viewsNav}
      <HubLink label={t.modelsHub.links.hub} model={typeof q.model === "string" ? q.model : null} />
    </>
  ) : viewsNav;
  const note = (text: string) => (
    <div className="rhythm ns-open">
      {header}
      {views}
      <p className="g2-none">{text}</p>
    </div>
  );
  const failed = (
    <div className="rhythm ns-open">
      {header}
      {views}
      <div>
        <ErrorState compact message={c.readFailed} />
      </div>
    </div>
  );

  const supabase = await createClient();
  if (!supabase) return <NotConfigured />;

  if (budgetView) {
    // The registry as synced from schemas/model_registry.json (model_registry_admin(): the database refuses anyone but a
    // platform admin) and the owner's price list, folded to what a customer is charged. Read only; nothing is written.
    const [registry, prices] = await Promise.all([supabase.rpc("model_registry_admin"), readCreditPriceList(supabase)]);
    if (registry.error) {
      if (isMissingFunction(registry.error)) return note(t.modelBudget.notEnabled);
      if (registry.error.code === "42501") notFound();
      return (
        <div className="rhythm ns-open">
          {header}
          {views}
          <div>
            <ErrorState compact message={t.modelBudget.failed} />
          </div>
        </div>
      );
    }
    const charged =
      prices.supported && !prices.failed
        ? Object.fromEntries(Object.values(chargedPrices(prices.prices)).map((p) => [p.unit, p.creditsPerUnit]))
        : null;
    const groups = budgetModelsFrom(registry.data, charged, new Date().toISOString().slice(0, 10));
    if (Object.values(groups).every((g) => g.length === 0)) return note(t.modelBudget.empty);
    return (
      <div className="rhythm ns-open">
        {header}
        {views}
        <ModelBudgetBoard groups={groups} pricesUnread={charged === null} />
      </div>
    );
  }

  if (switchView) {
    // The owner's switches (0124). Off by default: with the server variable off nothing is read.
    // switchView is the operator's alone (above), so the server variable's name may be said here, from server-only copy.
    if (!switchOn) return note(configHints(locale)?.modelSwitchOff ?? t.modelSwitch.off.body);
    if (!isOwner) return note(t.modelSwitch.ownerOnly);
    const read = await readModelSwitches(supabase);
    if (read.status === "not_enabled") return note(t.modelSwitch.unsupported);
    if (read.status === "forbidden") return note(t.modelSwitch.ownerOnly);
    if (read.status !== "ok") {
      return (
        <div className="rhythm ns-open">
          {header}
          {views}
          <div>
            <ErrorState compact message={t.modelSwitch.failed} />
          </div>
        </div>
      );
    }
    return (
      <div className="rhythm ns-open">
        {header}
        {views}
        <ModelSwitchBoard doc={read.doc} />
      </div>
    );
  }

  if (manage) {
    const [registry, probes, prices, terms] = await Promise.all([
      supabase.rpc("model_registry_admin"),
      supabase
        .from("model_probe_runs")
        .select("model_id,ok,error_code,capability,created_at")
        .order("created_at", { ascending: false })
        .limit(2000),
      // The operator's own list (base rates); 0084 shows it to no one else.
      readCreditPriceList(supabase),
      supabase.rpc("model_terms_acceptance_admin"),
    ]);
    if (registry.error) {
      if (isMissingFunction(registry.error)) return note(t.models.notEnabled);
      if (registry.error.code === "42501") return note(t.models.forbidden);
      return failed;
    }
    const adminModels = coerceAdminModels(registry.data);
    const priceList =
      prices.supported && !prices.failed
        ? Object.fromEntries(Object.values(prices.prices).map((p) => [p.unit, p.creditsPerUnit]))
        : null;
    const termsState = isMissingFunction(terms.error)
      ? "not_enabled"
      : terms.error || !Array.isArray(terms.data)
        ? "failed"
        : coerceModelTermsAcceptances(terms.data);
    if (adminModels.length === 0) return note(t.models.empty);
    return (
      <div className="rhythm ns-open">
        {header}
        {views}
        <ModelAvailabilityBoard
          models={adminModels}
          probes={probes.error ? null : latestProbes(probes.data)}
          prices={priceList}
          terms={termsState}
          platformOwner={platformOwner}
          hubLinks={hubOwner}
        />
      </div>
    );
  }

  // The open organization, for the one gate that depends on it (`paid`: a first purchase).
  const org = asOperator ? null : await getOrgContext().catch(() => null);
  const read = asOperator ? await readOperatorModels(supabase) : await readCustomerModels(supabase, org?.current?.id ?? null);
  if (read.status === "not_enabled") return note(c.notEnabled);
  if (read.status === "forbidden") return note(c.forbidden);
  if (read.status !== "ok") return failed;
  if (read.models.length === 0) return note(asOperator ? c.emptyOperator : c.emptyCustomer);

  return (
    <div className="rhythm ns-open">
      {header}
      {views}
      <ModelDiscovery
        models={read.models}
        operator={asOperator}
        pricesRead={read.pricesRead}
        probesRead={read.probesRead}
        initialFilters={filtersFromQuery(q)}
        initialModel={typeof q.model === "string" ? q.model : null}
        // Who makes each model, for the operator's view only, and only these models' names (never the vendor map).
        providerNames={showsProvider(asOperator) ? providerLabels(read.models.map((m) => m.provider)) : undefined}
      />
    </div>
  );
}
