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
import { readRunway, type RunwayPreRead } from "@/lib/server/owner-runway";
import { readAllPages } from "@/lib/paged-read";
import type { ProbeRunRow } from "@/lib/billing";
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
 *   model_probe_runs                  the probe log, paged (and handed to the runway: read once)
 *   credit_prices                     the base price list (0084: a platform admin only)
 *   model_terms_acceptance_admin()    who accepted which vendor terms
 *   owner_model_switches()            only while NIGHTSHIFT_MODEL_SWITCH is on
 *   owner_analytics_balances()        the newest API and owner-entered balance per provider (0184)
 *   readRunway()                      the provider runway, the same reads the Billing page and the runway tab make, given
 *                                     the registry and probe rows above so it does not ask for them again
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
/** The price history rows asked for; a read that returns exactly this many may have more behind it. */
export const HISTORY_LIMIT = 200;
type PgError = { code?: string; message?: string } | null;
const notThere = (e: PgError) => isMissingFunction(e) || ["42P01", "PGRST205"].includes(e?.code ?? "");
const readOf = (failed: boolean, error: PgError): SectionRead =>
  !failed ? "ok" : notThere(error) ? "missing" : error?.code === "NS401" ? "second_factor" : "failed";

/**
 * A swallowed read failure leaves a trace in the server log: the section and the database's error CODE only. Never the
 * message, the details, a header or a token (a PostgREST message can quote a value).
 */
function logFail(section: string, error: unknown): void {
  const raw = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  const code = typeof raw === "string" && /^[A-Za-z0-9_.-]{1,32}$/.test(raw) ? raw : error instanceof Error ? "thrown" : "unknown";
  console.error("[models-hub]", section, code);
}

/** A read that throws (a dropped connection, a client that cannot be built) is that section's failure, never the page's. */
async function guarded<T>(section: string, read: () => PromiseLike<T>, failed: T): Promise<T> {
  try {
    return await read();
  } catch (e) {
    logFail(section, e);
    return failed;
  }
}

type ProbeRead = { rows: (ProbeRunRow & { id?: number; capability?: string | null })[]; error: unknown; truncated: boolean };

/**
 * The probe log, newest first, page by page (lib/paged-read.ts): a read that stopped at its ceiling or its time budget says so
 * (`truncated`) instead of passing the newest N rows off as every probe. The same rows feed the provider runway (readRunway's
 * `pre`), so the log is read once per page.
 */
async function probesRead(supabase: SupabaseClient): Promise<ProbeRead> {
  const cols = "id,model_id,ok,error_code,capability,created_at";
  const read = (c: string) =>
    readAllPages<ProbeRunRow & { id?: number; capability?: string | null }>(
      (from, to) =>
        timed(
          supabase
            .from("model_probe_runs")
            .select(c, from === 0 ? { count: "exact" } : undefined)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
        ) as unknown as PromiseLike<{ data: (ProbeRunRow & { id?: number })[] | null; error: unknown; count: number | null }>,
      { keyOf: (r) => r.id },
    );
  let r = await read(`${cols},vendor_credits`);
  // vendor_credits is a later column (0190): a database without it still has a probe log.
  if ((r.error as PgError)?.code === "42703") r = await read(cols);
  if (r.error) logFail("probes", r.error);
  return { rows: r.rows, error: r.error, truncated: r.truncated };
}

function probeRows(read: ProbeRead): ProbeRow[] {
  return read.rows
    .filter((x) => typeof x.model_id === "string" && MODEL_ID_RE.test(x.model_id) && typeof x.ok === "boolean" && typeof x.created_at === "string")
    .map((x) => ({
      model_id: x.model_id,
      ok: x.ok,
      error_code: typeof x.error_code === "string" ? x.error_code : null,
      capability: typeof x.capability === "string" ? x.capability : null,
      created_at: x.created_at,
    }));
}

async function pricesRead(supabase: SupabaseClient): Promise<{ prices: CreditPrice[] | null; read: SectionRead }> {
  try {
    const r = await timed(readCreditPriceList(supabase));
    // timed() answers a timeout with an object that is not a PriceRead: no `supported` key reads as a failed read.
    if (!r || typeof r !== "object" || !("supported" in r)) {
      logFail("prices", r && typeof r === "object" ? (r as { error?: unknown }).error : null);
      return { prices: null, read: "failed" };
    }
    if (!r.supported) return { prices: null, read: "missing" };
    if (r.failed) {
      logFail("prices", null);
      return { prices: null, read: "failed" };
    }
    return { prices: Object.values(r.prices), read: "ok" };
  } catch (e) {
    logFail("prices", e);
    return { prices: null, read: "failed" };
  }
}

async function termsRead(supabase: SupabaseClient): Promise<HubInput["terms"]> {
  const r = await timed(supabase.rpc("model_terms_acceptance_admin"));
  if (isMissingFunction(r.error as PgError)) return "not_enabled";
  if (r.error || !Array.isArray(r.data)) {
    logFail("terms", r.error);
    return "failed";
  }
  return coerceModelTermsAcceptances(r.data);
}

async function switchesRead(supabase: SupabaseClient): Promise<HubInput["switches"]> {
  // Off: nothing is read, exactly as the Models page's switch view (dark by default).
  if (!modelSwitchOn()) return { state: "off" };
  const r = await timed(readModelSwitches(supabase));
  if (!r || typeof r !== "object" || !("status" in r)) {
    logFail("switches", (r as { error?: unknown } | null)?.error);
    return { state: "failed" };
  }
  if (r.status === "failed") logFail("switches", null);
  return r.status === "ok" ? { state: "ok", doc: r.doc } : { state: r.status };
}

async function balancesRead(): Promise<{ rows: BalanceRow[] | null; read: SectionRead }> {
  try {
    const r = await timed(readBalances(), 15_000);
    if (!r || typeof r !== "object" || !("ok" in r)) {
      logFail("balances", (r as { error?: unknown } | null)?.error);
      return { rows: null, read: "failed" };
    }
    if (!r.ok) {
      if (r.reason === "second_factor") return { rows: null, read: "second_factor" };
      if (r.reason !== "missing") logFail("balances", { code: r.reason });
      return { rows: null, read: r.reason === "missing" ? "missing" : "failed" };
    }
    return { rows: r.data, read: "ok" };
  } catch (e) {
    logFail("balances", e);
    return { rows: null, read: "failed" };
  }
}

async function runwayRead(nowMs: number, pre: RunwayPreRead): Promise<{ lines: ProviderRunway[] | null; read: SectionRead }> {
  try {
    const data = await timed(readRunway(nowMs, pre), 20_000);
    if (!data || typeof data !== "object" || !("balances" in data)) {
      logFail("runway", (data as { error?: unknown } | null)?.error);
      return { lines: null, read: "failed" };
    }
    // 0286: its job counts refused for the code. Not a fault to log: the page asks for the code.
    if (data.activitySecondFactor) return { lines: null, read: "second_factor" };
    // The runway rests on the balance snapshots and the top-ups: when either is unread its verdicts are not the measurement.
    if (data.balancesUnread || data.topupsUnread) {
      logFail("runway", { code: data.balancesUnread ? "balances_unread" : "topups_unread" });
      return { lines: null, read: "failed" };
    }
    return { lines: providerRunways(data), read: "ok" };
  } catch (e) {
    logFail("runway", e);
    return { lines: null, read: "failed" };
  }
}

async function activityRead(supabase: SupabaseClient, nowMs: number): Promise<{ rows: ModelActivity[] | null; read: SectionRead }> {
  const r = await timed(
    supabase.rpc("owner_analytics_model_activity", { p_from: new Date(nowMs - 30 * DAY).toISOString(), p_to: new Date(nowMs).toISOString() }),
  );
  if (r.error || !Array.isArray(r.data)) {
    const read = readOf(true, r.error as PgError);
    if (read === "failed") logFail("activity", r.error);
    return { rows: null, read };
  }
  return { rows: coerceModelActivity(r.data), read: "ok" };
}

type EditRead = Pick<HubDoc, "priceEdit" | "history">;
const EDIT_FAILED: EditRead = { priceEdit: { state: "failed" }, history: null };

/**
 * Whether this page may edit a price. NIGHTSHIFT_OWNER_RPC off: no editing at all (the Credits page's direct table write is
 * never this page's path). On: owner_security_get() says whether migration 0107 is there, and the history is read beside it;
 * both are timed, so a hung database leaves the price read-only with "could not be read", never the page waiting. A security
 * read that failed is `failed` (read-only, Retry), never "unsupported": the two need different words and different fixes.
 */
async function priceEditRead(supabase: SupabaseClient): Promise<EditRead> {
  if (!ownerRpcOn()) return { priceEdit: { state: "flag_off" }, history: null };
  // guarded() inside timed(): a throw is logged with its own code (timed would turn it into "timeout"), a hang times out.
  const [sec, hist] = await Promise.all([
    timed(guarded("price_edit", () => readOwnerSecurity(supabase), null)),
    timed(guarded("price_history", () => readPriceHistory(supabase, HISTORY_LIMIT), null)),
  ]);
  if (!sec || typeof sec !== "object" || !("state" in sec)) {
    // null: guarded() already logged the throw. Anything else here is timed()'s timeout answer.
    if (sec) logFail("price_edit", (sec as { error?: unknown }).error);
    return EDIT_FAILED;
  }
  if (sec.state === "unsupported") return { priceEdit: { state: "unsupported" }, history: null };
  if (sec.state !== "ok") {
    logFail("price_edit", null);
    return EDIT_FAILED;
  }
  const history: EditRead["history"] =
    hist && typeof hist === "object" && "state" in hist
      ? hist.state === "ok"
        ? { state: "ok", entries: hist.value, truncated: hist.value.length >= HISTORY_LIMIT, limit: HISTORY_LIMIT }
        : { state: hist.state }
      : { state: "failed" };
  if (history?.state === "failed" && hist !== null) logFail("price_history", hist && typeof hist === "object" && "error" in hist ? (hist as { error?: unknown }).error : null);
  return { priceEdit: { state: "on", maxRatio: sec.value.priceMaxRatio }, history };
}

export async function loadModelsHub(nowMs: number = Date.now()): Promise<HubLoad> {
  const supabase = await createClient();
  if (!supabase) return { state: "not_configured" };
  const failedRead = { rows: null, read: "failed" as const };
  // The registry and the probe log are read once and handed to the runway too (readRunway's `pre`).
  const registryP = guarded(
    "registry",
    async () => {
      const r = await timed(supabase.rpc("model_registry_admin"));
      if (r.error) logFail("registry", r.error);
      return { data: r.data as unknown, error: r.error as PgError };
    },
    { data: null, error: { code: "thrown" } as PgError },
  );
  const probesP = guarded<ProbeRead>("probes", () => probesRead(supabase), { rows: [], error: { code: "thrown" }, truncated: false });
  const runwayP = Promise.all([registryP, probesP]).then(([reg, pr]) =>
    guarded("runway", () => runwayRead(nowMs, { ...(reg.error || !Array.isArray(reg.data) ? {} : { registry: reg.data as unknown[] }), probes: pr }), {
      lines: null,
      read: "failed" as const,
    }),
  );
  const [registry, probes, prices, terms, switches, balances, runway, activity, edit] = await Promise.all([
    registryP,
    probesP,
    guarded("prices", () => pricesRead(supabase), { prices: null, read: "failed" as const }),
    guarded("terms", () => termsRead(supabase), "failed" as const),
    guarded("switches", () => switchesRead(supabase), { state: "failed" as const }),
    guarded("balances", () => balancesRead(), failedRead),
    runwayP,
    guarded("activity", () => activityRead(supabase, nowMs), failedRead),
    guarded("price_edit", () => priceEditRead(supabase), EDIT_FAILED),
  ]);
  if (registry.error) {
    const e = registry.error;
    if (isMissingFunction(e)) return { state: "missing" };
    if (e?.code === "42501") return { state: "forbidden" };
    return { state: "failed" };
  }
  const rows = Array.isArray(registry.data) ? (registry.data as unknown[]) : [];
  const slugs = rows.map((r) => (r && typeof r === "object" ? String((r as Record<string, unknown>).provider ?? "") : "")).filter(Boolean);
  const probesOk = !probes.error;
  const models = buildHubModels({
    nowMs,
    registry: rows,
    probes: probesOk ? probeRows(probes) : null,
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
        probes: probesOk ? "ok" : readOf(true, probes.error as PgError),
        prices: prices.read,
        terms: terms === "failed" ? "failed" : terms === "not_enabled" ? "missing" : "ok",
        balances: balances.read,
        runway: runway.read,
        activity: activity.read,
      },
      // A probe read that stopped at its ceiling holds only the newest N runs: a model absent from it is "unknown", not "never".
      limits: { probes: probesOk && probes.truncated ? probes.rows.length : null },
      ...edit,
      // Only while editing is on does the editor need the list itself (rate, margin); it is the owner's, never a customer's.
      priceList: edit.priceEdit.state === "on" ? prices.prices : null,
      switchFlag: switches.state !== "off",
      asOf: new Date(nowMs).toISOString(),
    },
  };
}
