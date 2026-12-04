import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { isMissingFunction } from "@/lib/orgs";
import { coerceModelTermsAcceptances, MODEL_ID_RE } from "@/lib/models-admin";
import { readCreditPriceList } from "@/lib/server/credits";
import { modelSwitchOn, readModelSwitches } from "@/lib/server/model-switch";
import { ownerRpcOn } from "@/lib/server/owner-rpc";
import { readOwnerSecurity, readPriceHistory } from "@/lib/server/owner-reads";
import { readBalances } from "@/lib/server/owner-analytics";
import { readRunway } from "@/lib/server/owner-runway";
import { providerLabels } from "@/lib/server/provider-names";
import { timed } from "@/lib/server/read-timeout";
import { coerceModelActivity, providerRunways, type ModelActivity, type ProviderRunway } from "@/lib/owner-analytics/runway";
import type { CreditPrice } from "@/lib/credits";
import type { BalanceRow } from "@/lib/owner-analytics/costs";
import { buildHubModels, sortHubModels, type HubInput, type ProbeRow } from "@/lib/models-hub";
import type { HubDoc, SectionRead } from "@/lib/models-hub-view";

/**
 * The Models hub's reads (/owner/models), every one an EXISTING read made as the signed-in owner (the anon key and their
 * session; never a service key), all at once:
 *
 *   model_registry_admin()            the registry (refused to anyone but a platform admin)
 *   model_probe_runs                  the probe log
 *   credit_prices                     the base price list (0084: a platform admin only)
 *   model_terms_acceptance_admin()    who accepted which vendor terms
 *   owner_model_switches()            only while NIGHTSHIFT_MODEL_SWITCH is on
 *   owner_analytics_balances()        the newest API and owner-entered balance per provider (0184)
 *   readRunway()                      the provider runway, the same reads the Billing page and the runway tab make
 *   owner_analytics_model_activity()  the last 30 days of jobs per model (0184)
 *   owner_security_get() + credit_price_history   only while NIGHTSHIFT_OWNER_RPC is on
 *
 * Each read stands alone: one that fails or times out leaves its own section saying "could not be read", never the page
 * blank and never a zero in its place. Only the registry is load-bearing: without it there is no list, and the page says so.
 * Nothing here writes.
 */

export type HubLoad =
  | { state: "ok"; doc: HubDoc }
  | { state: "not_configured" }
  /** model_registry_admin() is not on this database. */
  | { state: "missing" }
  /** The database refused the registry to this person (not a platform admin). */
  | { state: "forbidden" }
  | { state: "failed" };

const DAY = 86_400_000;
type PgError = { code?: string; message?: string } | null;
const notThere = (e: PgError) => isMissingFunction(e) || ["42P01", "PGRST205"].includes(e?.code ?? "");
const readOf = (failed: boolean, error: PgError): SectionRead => (!failed ? "ok" : notThere(error) ? "missing" : "failed");

/** A read that throws (a dropped connection, a client that cannot be built) is that section's failure, never the page's. */
async function guarded<T>(read: () => PromiseLike<T>, failed: T): Promise<T> {
  try {
    return await read();
  } catch {
    return failed;
  }
}

async function probesRead(supabase: SupabaseClient): Promise<{ rows: ProbeRow[] | null; read: SectionRead }> {
  const r = await timed(
    supabase.from("model_probe_runs").select("model_id,ok,error_code,capability,created_at").order("created_at", { ascending: false }).limit(2000),
  );
  if (r.error || !Array.isArray(r.data)) return { rows: null, read: readOf(true, r.error as PgError) };
  const rows = (r.data as Record<string, unknown>[])
    .filter((x) => typeof x.model_id === "string" && MODEL_ID_RE.test(x.model_id) && typeof x.ok === "boolean" && typeof x.created_at === "string")
    .map((x) => ({
      model_id: x.model_id as string,
      ok: x.ok as boolean,
      error_code: typeof x.error_code === "string" ? x.error_code : null,
      capability: typeof x.capability === "string" ? x.capability : null,
      created_at: x.created_at as string,
    }));
  return { rows, read: "ok" };
}

async function pricesRead(supabase: SupabaseClient): Promise<{ prices: CreditPrice[] | null; read: SectionRead }> {
  try {
    const r = await timed(readCreditPriceList(supabase));
    // timed() answers a timeout with an object that is not a PriceRead: no `supported` key reads as a failed read.
    if (!r || typeof r !== "object" || !("supported" in r)) return { prices: null, read: "failed" };
    if (!r.supported) return { prices: null, read: "missing" };
    if (r.failed) return { prices: null, read: "failed" };
    return { prices: Object.values(r.prices), read: "ok" };
  } catch {
    return { prices: null, read: "failed" };
  }
}

async function termsRead(supabase: SupabaseClient): Promise<HubInput["terms"]> {
  const r = await timed(supabase.rpc("model_terms_acceptance_admin"));
  if (isMissingFunction(r.error as PgError)) return "not_enabled";
  if (r.error || !Array.isArray(r.data)) return "failed";
  return coerceModelTermsAcceptances(r.data);
}

async function switchesRead(supabase: SupabaseClient): Promise<HubInput["switches"]> {
  // Off: nothing is read, exactly as the Models page's switch view (dark by default).
  if (!modelSwitchOn()) return { state: "off" };
  const r = await timed(readModelSwitches(supabase));
  if (!r || typeof r !== "object" || !("status" in r)) return { state: "failed" };
  return r.status === "ok" ? { state: "ok", doc: r.doc } : { state: r.status };
}

async function balancesRead(): Promise<{ rows: BalanceRow[] | null; read: SectionRead }> {
  try {
    const r = await timed(readBalances(), 15_000);
    if (!r || typeof r !== "object" || !("ok" in r)) return { rows: null, read: "failed" };
    if (!r.ok) return { rows: null, read: r.reason === "missing" ? "missing" : "failed" };
    return { rows: r.data, read: "ok" };
  } catch {
    return { rows: null, read: "failed" };
  }
}

async function runwayRead(nowMs: number): Promise<{ lines: ProviderRunway[] | null; read: SectionRead }> {
  try {
    const data = await timed(readRunway(nowMs), 20_000);
    if (!data || typeof data !== "object" || !("balances" in data)) return { lines: null, read: "failed" };
    // The runway rests on the balance snapshots and the top-ups: when either is unread its verdicts are not the measurement.
    if (data.balancesUnread || data.topupsUnread) return { lines: null, read: "failed" };
    return { lines: providerRunways(data), read: "ok" };
  } catch {
    return { lines: null, read: "failed" };
  }
}

async function activityRead(supabase: SupabaseClient, nowMs: number): Promise<{ rows: ModelActivity[] | null; read: SectionRead }> {
  const r = await timed(
    supabase.rpc("owner_analytics_model_activity", { p_from: new Date(nowMs - 30 * DAY).toISOString(), p_to: new Date(nowMs).toISOString() }),
  );
  if (r.error || !Array.isArray(r.data)) return { rows: null, read: readOf(true, r.error as PgError) };
  return { rows: coerceModelActivity(r.data), read: "ok" };
}

async function priceEditRead(supabase: SupabaseClient): Promise<Pick<HubDoc, "priceEdit" | "history">> {
  // NIGHTSHIFT_OWNER_RPC off: the hub edits no price at all. The Credits page's direct table write is never this page's path.
  if (!ownerRpcOn()) return { priceEdit: { state: "flag_off" }, history: null };
  const sec = await readOwnerSecurity(supabase);
  if (sec.state === "unsupported") return { priceEdit: { state: "unsupported" }, history: null };
  const hist = await readPriceHistory(supabase, 200);
  return {
    priceEdit: { state: "on", maxRatio: sec.state === "ok" ? sec.value.priceMaxRatio : null },
    history: hist.state === "ok" ? { state: "ok", entries: hist.value } : { state: hist.state },
  };
}

export async function loadModelsHub(nowMs: number = Date.now()): Promise<HubLoad> {
  const supabase = await createClient();
  if (!supabase) return { state: "not_configured" };
  const failedRead = { rows: null, read: "failed" as const };
  const [registry, probes, prices, terms, switches, balances, runway, activity, edit] = await Promise.all([
    guarded(
      async () => {
        const r = await timed(supabase.rpc("model_registry_admin"));
        return { data: r.data as unknown, error: r.error as PgError };
      },
      { data: null, error: { code: "thrown" } as PgError },
    ),
    guarded(() => probesRead(supabase), failedRead),
    guarded(() => pricesRead(supabase), { prices: null, read: "failed" as const }),
    guarded(() => termsRead(supabase), "failed" as const),
    guarded(() => switchesRead(supabase), { state: "failed" as const }),
    guarded(() => balancesRead(), failedRead),
    guarded(() => runwayRead(nowMs), { lines: null, read: "failed" as const }),
    guarded(() => activityRead(supabase, nowMs), failedRead),
    // A failed security read leaves editing off (read-only), never on by default.
    guarded(() => priceEditRead(supabase), { priceEdit: { state: "unsupported" }, history: { state: "failed" } } as Pick<HubDoc, "priceEdit" | "history">),
  ]);
  if (registry.error) {
    const e = registry.error;
    if (isMissingFunction(e)) return { state: "missing" };
    if (e?.code === "42501") return { state: "forbidden" };
    return { state: "failed" };
  }
  const rows = Array.isArray(registry.data) ? (registry.data as unknown[]) : [];
  const slugs = rows.map((r) => (r && typeof r === "object" ? String((r as Record<string, unknown>).provider ?? "") : "")).filter(Boolean);
  const models = buildHubModels({
    nowMs,
    registry: rows,
    probes: probes.rows,
    prices: prices.prices,
    terms,
    switches,
    balances: balances.rows,
    runway: runway.lines,
    activity: activity.rows,
    providerNames: providerLabels(slugs),
  });
  return {
    state: "ok",
    doc: {
      models: sortHubModels(models),
      reads: {
        probes: probes.read,
        prices: prices.read,
        terms: terms === "failed" ? "failed" : terms === "not_enabled" ? "missing" : "ok",
        balances: balances.read,
        runway: runway.read,
        activity: activity.read,
      },
      ...edit,
      // Only while editing is on does the editor need the list itself (rate, margin); it is the owner's, never a customer's.
      priceList: edit.priceEdit.state === "on" ? prices.prices : null,
      switchFlag: switches.state !== "off",
      asOf: new Date(nowMs).toISOString(),
    },
  };
}
