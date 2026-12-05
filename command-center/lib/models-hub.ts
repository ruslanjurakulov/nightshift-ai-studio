/**
 * The Models hub's join (/owner/models): the reads the loader made, turned into one row per registry model. Pure, so every
 * rule below is pinned by tests/models-hub.test.ts; lib/server/models-hub.ts does the reading.
 *
 * Nothing here invents a figure (CLAUDE.md #5). A read that failed leaves its fields null (or `unread`), and a read that
 * answered with nothing for this model is a measured nothing (0 jobs in 30 days, no probe yet). The state words come from the
 * same functions the catalog and the budget view use (fromAdminRow, budgetModelOf), so the hub cannot call a model "on sale"
 * when the Models page says it is not.
 *
 * Server side only in practice: it reads lib/billing.ts's vendor table to map a model to its billing row, and the browser gets
 * the rows, not the table.
 */
import { coerceAdminModels, type ModelTermsAcceptance } from "@/lib/models-admin";
import { discoverySpec, fromAdminRow, priceVariants, publicSpecOf, rateOf } from "@/lib/models-discovery";
import { budgetModelOf } from "@/lib/owner/budget";
import { chargePerUnit, type CreditPrice } from "@/lib/credits";
import { BILLED_PROVIDERS, registryPrices } from "@/lib/billing";
import type { SwitchDoc } from "@/lib/model-switch";
import type { BalanceRow } from "@/lib/owner-analytics/costs";
import type { ModelActivity, ProviderRunway } from "@/lib/owner-analytics/runway";
import { balanceKnown, type HubReason, type HubSaleState } from "@/lib/models-hub-view";
import type {
  AttentionFlag,
  HubAccount,
  HubBalanceReading,
  HubFailures,
  HubModel,
  HubPrice,
  HubPriceRow,
  HubProbe,
  HubSharedUnit,
  HubSwitch,
  HubVendorCost,
} from "@/lib/models-hub-view";

const DAY = 86_400_000;
/** A vendor shutdown this close (or already past) is flagged. */
export const SHUTDOWN_SOON_DAYS = 30;
/** Probes kept per model in the detail. */
export const PROBES_SHOWN = 5;

/**
 * The providers whose balance is read automatically (modules/provider_balance.py: fetch_elevenlabs, fetch_leonardo,
 * fetch_runway). Every other provider's balance is known only when the owner types one in.
 */
export const AUTO_BALANCE_PROVIDERS: readonly string[] = ["elevenlabs", "leonardo", "runway"];

export interface ProbeRow {
  model_id: string;
  ok: boolean;
  error_code: string | null;
  capability: string | null;
  created_at: string;
}

export interface HubInput {
  nowMs: number;
  /** model_registry_admin() rows as returned (spec included). */
  registry: unknown[];
  /** model_probe_runs rows, newest first; null = not read. */
  probes: readonly ProbeRow[] | null;
  /** The base price list (rate and margin per unit, as the loader read it); null = not read. */
  prices: readonly CreditPrice[] | null;
  terms: Record<string, ModelTermsAcceptance> | "not_enabled" | "failed";
  switches: { state: "ok"; doc: SwitchDoc } | { state: "off" | "not_enabled" | "forbidden" | "failed" };
  /** owner_analytics_balances(): the newest API and manual readings per provider; null = not read. */
  balances: readonly BalanceRow[] | null;
  /** providerRunways() over readRunway(); null = not read. */
  runway: readonly ProviderRunway[] | null;
  /** owner_analytics_model_activity over the last 30 days; null = not read or not installed. */
  activity: readonly ModelActivity[] | null;
  /** Provider slug -> display name (lib/server/provider-names). */
  providerNames: Readonly<Record<string, string>>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const codes = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && /^[A-Z]{2}$/.test(x)) : []);
const later = (a: string | null, b: string | null): string | null => (a === null ? b : b === null ? a : Date.parse(b) > Date.parse(a) ? b : a);

/**
 * Every price-list key a model is quoted from: its unit, then its variant rows (the shape creative_price reads, 0060/0070).
 * A variant-priced model still needs its base row: the database sells a model only with a positive base price (sellable_models,
 * and the catalog's "unpriced" reason), so the owner must see that row too, marked `base`.
 */
export function unitsOf(creditUnit: string | null, spec: unknown): { unit: string; parts: string[]; base: boolean }[] {
  if (!creditUnit) return [];
  const variants = priceVariants(creditUnit, discoverySpec(publicSpecOf(spec)));
  return variants
    ? [{ unit: creditUnit, parts: [], base: true }, ...variants.map((v) => ({ unit: v.key, parts: v.parts, base: false }))]
    : [{ unit: creditUnit, parts: [], base: false }];
}

export function hubPrice(units: { unit: string; parts: string[]; base?: boolean }[], creditUnit: string | null, prices: readonly CreditPrice[] | null): HubPrice {
  if (!creditUnit) return { kind: "no_unit" };
  if (prices === null) return { kind: "unread" };
  const byUnit = new Map(prices.map((p) => [p.unit, p]));
  const rows: HubPriceRow[] = units.map(({ unit, parts, base = false }) => {
    const p = byUnit.get(unit);
    // A row with a zero or broken rate is no price: the quote refuses it (rateOf), so it is never "0 credits".
    const rate = p ? rateOf({ [unit]: p.creditsPerUnit }, unit) : null;
    return {
      unit,
      parts,
      base,
      rate,
      margin: p && rate !== null ? p.margin : null,
      charged: p && rate !== null ? chargePerUnit(p) : null,
      updatedAt: p?.updatedAt ?? null,
    };
  });
  // What a customer pays: a variant-priced job is charged its variant row, never the base row.
  const charged = rows.some((r) => !r.base) ? rows.filter((r) => !r.base) : rows;
  const known = charged.map((r) => r.charged).filter((c): c is number => c !== null && c > 0);
  return { kind: "priced", rows, from: known.length ? Math.min(...known) : null };
}

/** For each model, the other models that read any of the same price-list rows. */
export function sharedUnits(models: readonly { id: string; name: string; units: string[] }[]): Map<string, HubSharedUnit[]> {
  const byUnit = new Map<string, { id: string; name: string }[]>();
  for (const m of models) for (const u of m.units) byUnit.set(u, [...(byUnit.get(u) ?? []), { id: m.id, name: m.name }]);
  const out = new Map<string, HubSharedUnit[]>();
  for (const m of models) {
    const shared: HubSharedUnit[] = [];
    for (const u of m.units) {
      const others = (byUnit.get(u) ?? []).filter((x) => x.id !== m.id);
      if (others.length) shared.push({ unit: u, models: others });
    }
    out.set(m.id, shared);
  }
  return out;
}

/** The newest probes per model (rows are newest first, but sorted again rather than trusted). */
export function probesByModel(rows: readonly ProbeRow[], keep = PROBES_SHOWN): Map<string, HubProbe[]> {
  const out = new Map<string, HubProbe[]>();
  for (const r of rows) {
    if (!r || typeof r.model_id !== "string" || typeof r.ok !== "boolean" || typeof r.created_at !== "string") continue;
    const list = out.get(r.model_id) ?? [];
    list.push({ ok: r.ok, errorCode: r.error_code ?? null, capability: r.capability ?? "", at: r.created_at });
    out.set(r.model_id, list);
  }
  for (const [id, list] of out) out.set(id, list.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, keep));
  return out;
}

/** The 30-day activity rows (one per model and unit) folded per model. A model the read did not name had no job: zeros. */
export function failuresByModel(rows: readonly ModelActivity[]): Map<string, HubFailures> {
  const out = new Map<string, HubFailures>();
  for (const a of rows) {
    const f = out.get(a.model) ?? {
      jobs: 0, completed: 0, failed: 0, quotaFailed: 0, lastAt: null, lastStatus: null, lastErrorCode: null, lastOkAt: null, lastQuotaAt: null,
    };
    f.jobs += a.jobs;
    f.completed += a.completed;
    f.failed += a.failed;
    f.quotaFailed += a.quotaFailed;
    // The newest job's own status and error travel together, from whichever unit row holds that newest job.
    if (a.lastAt && (f.lastAt === null || Date.parse(a.lastAt) > Date.parse(f.lastAt))) {
      f.lastAt = a.lastAt;
      f.lastStatus = a.lastStatus;
      f.lastErrorCode = a.lastErrorCode;
    }
    f.lastOkAt = later(f.lastOkAt, a.lastOkAt);
    f.lastQuotaAt = later(f.lastQuotaAt, a.lastQuotaAt);
    out.set(a.model, f);
  }
  return out;
}

function newestReading(rows: readonly BalanceRow[], provider: string, source: "api" | "manual"): HubBalanceReading | null {
  let best: BalanceRow | null = null;
  for (const r of rows) {
    if (r.provider.toLowerCase() !== provider || r.source !== source) continue;
    if (!best || Date.parse(r.checkedAt) > Date.parse(best.checkedAt)) best = r;
  }
  return best ? { remaining: best.remaining, total: best.total, unit: best.unit, metric: best.metric, checkedAt: best.checkedAt } : null;
}

export function accountOf(
  billingId: string | null,
  registryProvider: string,
  runway: readonly ProviderRunway[] | null,
  balances: readonly BalanceRow[] | null,
): HubAccount {
  const billed = billingId ? BILLED_PROVIDERS.find((p) => p.id === billingId) ?? null : null;
  const line = billingId && runway ? runway.find((r) => r.id === billingId) ?? null : null;
  // Readings are keyed by the provider's own slug, which is the billing id for the three read automatically and whatever the
  // owner typed for the rest: both are looked for.
  const keys = [...new Set([billingId, registryProvider.toLowerCase()].filter((k): k is string => !!k))];
  const reading = (source: "api" | "manual") =>
    balances ? keys.map((k) => newestReading(balances, k, source)).reduce<HubBalanceReading | null>((a, b) => (a && (!b || Date.parse(a.checkedAt) >= Date.parse(b.checkedAt)) ? a : b), null) : null;
  const leftEstimate = line ? line.leftNative === null && line.leftUsd !== null : false;
  const hasLeft = !!line && (line.leftNative !== null || line.leftUsd !== null);
  return {
    billingId,
    name: line?.name ?? billed?.name ?? null,
    automatic: keys.some((k) => AUTO_BALANCE_PROVIDERS.includes(k)),
    // A provider the runway read but did not list was touched by nothing it can measure: unknown, not fine.
    status: runway === null ? null : line ? line.status : "unknown",
    runwayRead: runway !== null,
    left: line
      ? line.leftNative
        ? { amount: line.leftNative.amount, unit: line.leftNative.unit }
        : line.leftUsd !== null
          ? { amount: line.leftUsd, unit: "usd" }
          : null
      : null,
    leftEstimate,
    // A USD figure with no native reading is the ledger's estimate even where the runway did not name its source.
    leftSource: hasLeft ? line.leftSource ?? (leftEstimate ? "ledger" : null) : null,
    runsOut: line ? line.runsOut : null,
    autoRecharge: line?.autoRecharge ?? false,
    quotaAt: line?.quotaAt ?? null,
    topUpUrl: billed?.billingUrl ?? null,
    api: reading("api"),
    manual: reading("manual"),
    balancesRead: balances !== null,
  };
}

function switchFor(input: HubInput["switches"], provider: string, id: string): HubSwitch {
  if (input.state !== "ok") return input.state === "off" ? { state: "off" } : input.state === "not_enabled" ? { state: "not_enabled" } : input.state === "forbidden" ? { state: "forbidden" } : { state: "failed" };
  const p = input.doc.providers.find((x) => x.provider === provider) ?? null;
  return { state: "ok", enforced: input.doc.enforced, provider: p, model: p?.models.find((m) => m.id === id) ?? null };
}

/**
 * The flags that put a model in "needs attention". A disabled or removed model is off sale on purpose: its open questions are
 * not the owner's to-do, so it carries none.
 */
export function attentionOf(m: Pick<HubModel, "admin" | "probes" | "price" | "account" | "failures" | "shutdown" | "reasons">): AttentionFlag[] {
  if (m.admin.availability === "disabled" || m.admin.removedFromFile) return [];
  const flags: AttentionFlag[] = [];
  if (!m.admin.verifiedAt) flags.push("not_verified");
  if (m.probes && m.probes[0] && !m.probes[0].ok) flags.push("probe_failed");
  if (m.admin.termsGate) flags.push("terms_open");
  // The catalog's own verdict (fromAdminRow): no unit, or a price list that was read and lacks the base row or every variant.
  if (m.reasons.some((r) => r.kind === "no_unit" || r.kind === "unpriced")) flags.push("unpriced");
  // A price list that did not answer cannot say the model is priced: that is the owner's to-do as much as a missing price, and
  // dropping the flag would let an unpriced model look settled while the list is down.
  else if (m.price.kind === "unread") flags.push("price_unknown");
  // 0184 also records a refusal for want of balance met while ROUTING (a failover that never ran a job here): jobs and
  // quota_failed can both be 0 with last_quota_at set. That refusal is the vendor's empty balance all the same.
  if (m.failures && (m.failures.quotaFailed > 0 || m.failures.lastQuotaAt !== null)) flags.push("quota_failures");
  const status = m.account.status;
  if (status === "low" || status === "empty") flags.push("balance_low");
  // `unknown` is the runway's verdict, not the balance's: with an amount on hand it is the runway that is unknown.
  else if (status === "unknown") flags.push(balanceKnown(m.account) ? "runway_unknown" : "balance_unknown");
  if (m.shutdown && (m.shutdown.past || m.shutdown.soon)) flags.push("shutdown_soon");
  return flags;
}

export function buildHubModels(input: HubInput): HubModel[] {
  const rows = input.registry.filter(isObj);
  const specs = new Map(rows.map((r) => [String(r.id), isObj(r.spec) ? r.spec : {}]));
  const admins = coerceAdminModels(rows);
  const billing = new Map(registryPrices(rows).map((r) => [r.id, r.billingId]));
  const probes = input.probes ? probesByModel(input.probes) : null;
  const failures = input.activity ? failuresByModel(input.activity) : null;
  const baseList = input.prices ? Object.fromEntries(input.prices.map((p) => [p.unit, p.creditsPerUnit])) : null;
  const today = new Date(input.nowMs).toISOString().slice(0, 10);
  const soonDay = new Date(input.nowMs + SHUTDOWN_SOON_DAYS * DAY).toISOString().slice(0, 10);
  const unitList = new Map(admins.map((m) => [m.id, unitsOf(m.creditUnit, specs.get(m.id))]));
  const shared = sharedUnits(admins.map((m) => ({ id: m.id, name: m.displayName, units: (unitList.get(m.id) ?? []).map((u) => u.unit) })));

  return admins.map((admin): HubModel => {
    const spec = specs.get(admin.id) ?? {};
    const latest = probes?.get(admin.id)?.[0] ?? null;
    // The same verdict the catalog gives (lib/models-discovery fromAdminRow), on the base list the owner edits.
    const discovery = fromAdminRow(
      {
        id: admin.id,
        displayName: admin.displayName,
        provider: admin.provider,
        capabilities: admin.capabilities,
        availability: admin.availability,
        verifiedAt: admin.verifiedAt,
        creditUnit: admin.creditUnit,
        entitlement: admin.entitlement,
        termsGate: admin.termsGate,
        removedFromFile: admin.removedFromFile,
        publicSpec: publicSpecOf(spec),
      },
      latest ? { ok: latest.ok, errorCode: latest.errorCode, at: latest.at } : null,
      baseList,
    );
    const budget = budgetModelOf({ id: admin.id, provider: admin.provider, display_name: admin.displayName, credit_unit: admin.creditUnit, availability: admin.availability, spec }, null, today);
    const vendor: HubVendorCost = {
      unit: budget?.unit ?? null,
      estimate: budget?.estimate ?? true,
      asOf: budget?.asOf ?? null,
      variantsBy: budget?.variantsBy ?? null,
      options: (budget?.options ?? []).map((o) => ({ key: o.key, usd: o.usd })),
      unpricedVariants: budget?.unpricedVariants ?? [],
    };
    const shutdownOn = budget?.shutdownOn ?? null;
    const units = unitList.get(admin.id) ?? [];
    // fromAdminRow says "unpriced" only from a list it read; with no list a priced-or-not model passes as on sale. The hub keeps
    // the catalog's verdict where price does not decide it (needs a probe, unavailable) and says "unknown" where it would.
    const priceUnread = input.prices === null && admin.creditUnit !== null;
    const reasons: HubReason[] = priceUnread ? [...discovery.reasons, { kind: "price_unread" }] : discovery.reasons;
    const state: HubSaleState = priceUnread && (discovery.state === "available" || discovery.state === "plan_gated") ? "price_unknown" : discovery.state;
    const partial = {
      admin,
      probes: probes ? probes.get(admin.id) ?? [] : null,
      price: hubPrice(units, admin.creditUnit, input.prices),
      account: accountOf(billing.get(admin.id) ?? null, admin.provider, input.runway, input.balances),
      failures: failures ? failures.get(admin.id) ?? emptyFailures() : null,
      shutdown: shutdownOn ? { on: shutdownOn, past: shutdownOn <= today, soon: shutdownOn > today && shutdownOn <= soonDay } : null,
      reasons,
    };
    return {
      ...partial,
      id: admin.id,
      displayName: admin.displayName,
      provider: admin.provider,
      providerName: input.providerNames[admin.provider] ?? admin.provider,
      capabilities: discovery.capabilities,
      state,
      units: units.map((u) => u.unit),
      shared: shared.get(admin.id) ?? [],
      vendor,
      blockedCountries: codes(spec.blocked_countries),
      availableCountries: codes(spec.available_countries),
      requiresAdult: spec.requires_adult === true,
      acceptance: typeof input.terms === "string" ? null : input.terms[admin.id] ?? null,
      switch: switchFor(input.switches, admin.provider, admin.id),
      attention: attentionOf(partial),
    };
  });
}

function emptyFailures(): HubFailures {
  return { jobs: 0, completed: 0, failed: 0, quotaFailed: 0, lastAt: null, lastStatus: null, lastErrorCode: null, lastOkAt: null, lastQuotaAt: null };
}

/** Models needing attention first, then by name: the owner's to-do list reads top down. */
export function sortHubModels(models: readonly HubModel[]): HubModel[] {
  return [...models].sort((a, b) => Number(b.attention.length > 0) - Number(a.attention.length > 0) || a.displayName.localeCompare(b.displayName));
}
