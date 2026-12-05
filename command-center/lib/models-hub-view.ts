/**
 * The Owner Console's Models hub (/owner/models): the row shape the page hands its browser, and the list's search and filters.
 *
 * Pure and client-safe (no vendor table, no server import): the join that builds these rows lives in lib/models-hub.ts and runs
 * on the server. Every value that was not read is null or a named state, never 0 and never "fine" (CLAUDE.md #5): the list and
 * the detail print those as words.
 *
 * Owner only. A row carries vendor costs and provider names, which is why the page that builds it answers the 404 to anyone
 * but the platform owner; no customer route imports it (tests/models-hub-boundary.test.ts).
 */
import type { AdminModel, ModelTermsAcceptance } from "@/lib/models-admin";
import { DISCOVERY_STATES, type DiscoveryState, type Reason, type RegistryCapability } from "@/lib/models-discovery";
import type { SwitchInfo, SwitchModel, SwitchProvider } from "@/lib/model-switch";
import type { RunwayStatus } from "@/lib/owner-analytics/runway";
import type { PriceHistoryEntry } from "@/lib/owner-reads";
import type { CreditPrice } from "@/lib/credits";

/**
 * One read behind a section. `failed` = it was asked and did not answer; `missing` = its migration is not on this database;
 * `second_factor` = the database refused this session for its second factor (0286: balances and model activity), so the page
 * asks for the code rather than calling it a fault.
 */
export type SectionRead = "ok" | "failed" | "missing" | "second_factor";

/**
 * The hub's sale state: the catalog's (fromAdminRow), plus `price_unknown`. The database sells only a model with a price, so
 * when the price list could not be read, a model that passes every other check is neither "on sale" nor "not priced": the
 * catalog's verdict would read "on sale" only because no list was there to say a rate is missing (CLAUDE.md #5).
 */
export type HubSaleState = DiscoveryState | "price_unknown";
export const HUB_STATES: readonly HubSaleState[] = [...DISCOVERY_STATES, "price_unknown"];

/** The catalog's reasons, plus the hub's own: the price list was not read, so whether this model has a price is unknown. */
export type HubReason = Reason | { kind: "price_unread" };

export type AttentionFlag =
  | "not_verified"
  | "probe_failed"
  | "unpriced"
  | "price_unknown"
  | "balance_low"
  | "balance_unknown"
  | "runway_unknown"
  | "quota_failures"
  | "terms_open"
  | "shutdown_soon";

/** The order the detail lists them in: what keeps a model off sale first, then money, then the vendor's notice. */
export const ATTENTION_FLAGS: readonly AttentionFlag[] = [
  "not_verified",
  "probe_failed",
  "terms_open",
  "unpriced",
  "price_unknown",
  "quota_failures",
  "balance_low",
  "balance_unknown",
  "runway_unknown",
  "shutdown_soon",
];

/** A price-list row behind one of the model's credit units (the flat unit, or a variant row the quote reads). */
export interface HubPriceRow {
  unit: string;
  /** The variant this row prices ("1080p", "audio"…); empty for the flat unit. */
  parts: string[];
  /** The base row of a variant-priced model: needed for the model to be sold, never what a job is charged. */
  base: boolean;
  /** Base credits per unit, its margin and what a customer is charged; all null when the list has no row for the unit. */
  rate: number | null;
  margin: number | null;
  charged: number | null;
  updatedAt: string | null;
}

export type HubPrice =
  /** The model has no credit unit: it cannot be priced (and cannot go on sale). */
  | { kind: "no_unit" }
  /** The price list could not be read: the price is unknown, not missing. */
  | { kind: "unread" }
  /** `from`: the lowest positive charged rate; null = none of the model's rows has a price. */
  | { kind: "priced"; rows: HubPriceRow[]; from: number | null };

/** Another model whose price comes from the same credit unit: an edit to that unit changes its price too. */
export interface HubSharedUnit {
  unit: string;
  models: { id: string; name: string }[];
}

export interface HubVendorOption {
  /** "base" or the registry's variant key. */
  key: string;
  usd: number;
}

/** The vendor's own price as the registry states it (spec.pricing). Owner only. */
export interface HubVendorCost {
  unit: string | null;
  estimate: boolean;
  asOf: string | null;
  variantsBy: string | null;
  /** Empty = the registry has no price for this model. */
  options: HubVendorOption[];
  unpricedVariants: string[];
}

export interface HubBalanceReading {
  remaining: number | null;
  total: number | null;
  unit: string;
  metric: string;
  checkedAt: string;
}

export interface HubAccount {
  /** The billing row this model's spend lands on (lib/billing.ts), or null when this build maps the provider to none. */
  billingId: string | null;
  name: string | null;
  /** The provider's balance API is read automatically (modules/provider_balance.py); every other one is known only when typed in. */
  automatic: boolean;
  /** The runway's verdict, or null when the runway could not be read; `unknown` is a verdict (nothing to measure it from). */
  status: RunwayStatus | null;
  runwayRead: boolean;
  /** Left in the provider's own unit, or in USD; null = unknown. */
  left: { amount: number; unit: string } | null;
  leftEstimate: boolean;
  /**
   * Whose figure "left" is: the vendor's API, the owner's typed reading, or our own ledger (top-ups minus spend, an estimate);
   * null when the figure is unknown or its reading recorded no source. Shown in words beside the figure (rule 5).
   */
  leftSource: "api" | "manual" | "ledger" | null;
  /** Days left at the 7-day pace; "never" when nothing is being spent; null = unknown. */
  runsOut: number | "never" | null;
  autoRecharge: boolean;
  quotaAt: string | null;
  topUpUrl: string | null;
  /** The newest API reading and the newest one the owner typed in; null each when there is none; `balancesRead` false = not read. */
  api: HubBalanceReading | null;
  manual: HubBalanceReading | null;
  balancesRead: boolean;
}

/**
 * Whether the vendor balance itself is known: the runway's amount, or a reading (the vendor's API or one the owner typed) with
 * a figure. The runway can still be `unknown` then, for want of a spend rate or of the job counts that show a refusal: that is
 * "how long it lasts is unknown", never "the balance is unknown" beside an amount on the same screen.
 */
export function balanceKnown(a: Pick<HubAccount, "left" | "api" | "manual">): boolean {
  return a.left !== null || (a.api !== null && a.api.remaining !== null) || (a.manual !== null && a.manual.remaining !== null);
}

export interface HubFailures {
  jobs: number;
  completed: number;
  failed: number;
  quotaFailed: number;
  lastAt: string | null;
  lastStatus: string | null;
  lastErrorCode: string | null;
  lastOkAt: string | null;
  lastQuotaAt: string | null;
}

export interface HubProbe {
  ok: boolean;
  errorCode: string | null;
  capability: string;
  at: string;
}

export type HubSwitch =
  /** NIGHTSHIFT_MODEL_SWITCH is not on: nothing was read, nothing can be switched. */
  | { state: "off" }
  | { state: "not_enabled" }
  | { state: "forbidden" }
  | { state: "failed" }
  | { state: "ok"; enforced: boolean; provider: SwitchProvider | null; model: SwitchModel | null };

export interface HubModel {
  /** The registry row as the availability control and the terms control read it. */
  admin: AdminModel;
  id: string;
  displayName: string;
  provider: string;
  providerName: string;
  capabilities: RegistryCapability[];
  /** The state the database would give it, in the catalog's words (lib/models-discovery fromAdminRow), or `price_unknown`. */
  state: HubSaleState;
  reasons: HubReason[];
  /** The newest probes, newest first; null when the probe log could not be read. */
  probes: HubProbe[] | null;
  price: HubPrice;
  /** Every price-list key this model is quoted from (its credit unit and its variant rows). */
  units: string[];
  shared: HubSharedUnit[];
  vendor: HubVendorCost;
  shutdown: { on: string; past: boolean; soon: boolean } | null;
  blockedCountries: string[];
  availableCountries: string[];
  /** spec.requires_adult; the schema reads an absent key as false. */
  requiresAdult: boolean;
  acceptance: ModelTermsAcceptance | null;
  account: HubAccount;
  /** The last 30 days of jobs; null when the read failed or its migration is missing (see HubDoc.reads.activity). */
  failures: HubFailures | null;
  switch: HubSwitch;
  attention: AttentionFlag[];
}

export interface HubDoc {
  models: HubModel[];
  /** Each independent read, so a section can say "could not be read" while the others render. */
  reads: {
    probes: SectionRead;
    prices: SectionRead;
    terms: SectionRead;
    balances: SectionRead;
    runway: SectionRead;
    activity: SectionRead;
  };
  /** NIGHTSHIFT_OWNER_RPC and migration 0107: the only path this page edits a price through. */
  /** `failed`: the switch is on but whether editing is allowed could not be read (read-only, with Retry). */
  priceEdit: { state: "on"; maxRatio: number | null } | { state: "flag_off" } | { state: "unsupported" } | { state: "failed" };
  /**
   * The price history (credit_price_history), read only while price editing is on; null when it was not asked. `truncated`: the
   * read returned its full `limit`, so it holds only the newest changes.
   */
  history: { state: "ok"; entries: PriceHistoryEntry[]; truncated?: boolean; limit?: number } | { state: "failed" | "unsupported" } | null;
  /** Reads that stopped at a ceiling: the number of rows they hold (the newest), or null when complete. Absent = complete. */
  limits?: { probes: number | null };
  /** The base price list as the price editor needs it; null when it could not be read. */
  priceList: CreditPrice[] | null;
  /** The switch: off (with the reason), or read. */
  switchFlag: boolean;
  /** When the reads were made (ISO). */
  asOf: string;
}

// ── search and filters ──────────────────────────────────────────────────────

export interface HubFilters {
  q: string;
  provider: string;
  capability: string;
  state: HubSaleState | "all";
  attention: boolean;
}

export const NO_HUB_FILTERS: HubFilters = { q: "", provider: "all", capability: "all", state: "all", attention: false };

/** Case and accent folding, so "Kling" finds "kling" and "Oʻzbek" finds "ozbek". */
function fold(s: string): string {
  return s.normalize("NFKD").replace(/[̀-ͯʻʼ'’]/g, "").toLowerCase();
}

export function matchesHubFilters(m: Pick<HubModel, "id" | "displayName" | "provider" | "providerName" | "capabilities" | "state" | "attention">, f: HubFilters): boolean {
  if (f.provider !== "all" && m.provider !== f.provider) return false;
  if (f.capability !== "all" && !(m.capabilities as string[]).includes(f.capability)) return false;
  if (f.state !== "all" && m.state !== f.state) return false;
  if (f.attention && m.attention.length === 0) return false;
  const q = fold(f.q.trim());
  if (!q) return true;
  const hay = fold(`${m.displayName} ${m.id} ${m.provider} ${m.providerName}`);
  return q.split(/\s+/).every((word) => hay.includes(word));
}

export function filterHubModels<T extends Parameters<typeof matchesHubFilters>[0]>(models: readonly T[], f: HubFilters): T[] {
  return models.filter((m) => matchesHubFilters(m, f));
}

/** The providers and capabilities the filters offer: only those some model has, sorted. */
export function hubFacets(models: readonly Pick<HubModel, "provider" | "providerName" | "capabilities">[]) {
  const providers = new Map<string, string>();
  const caps = new Set<string>();
  for (const m of models) {
    providers.set(m.provider, m.providerName);
    for (const c of m.capabilities) caps.add(c);
  }
  return {
    providers: [...providers].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    capabilities: [...caps].sort(),
  };
}

/** The switch row's own state for a model: OFF by its own row, by its provider's, or not switched off. */
export function switchOwnOff(info: SwitchInfo | null): boolean {
  return info !== null && !info.enabled;
}

/** The hub's address, at one model when one is named. The only way the older sections link here (all of them owner-gated). */
export const MODELS_HUB_PATH = "/owner/models";
export function modelsHubHref(modelId?: string | null): string {
  return modelId ? `${MODELS_HUB_PATH}?model=${encodeURIComponent(modelId)}` : MODELS_HUB_PATH;
}
