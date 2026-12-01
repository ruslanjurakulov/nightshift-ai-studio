import "server-only";
import { timed } from "@/lib/server/read-timeout";
import { createClient } from "@/lib/supabase/server";

export type ProviderProbeLatency = { provider: string; milliseconds: number };
export const PROVIDER_PROBE_SAMPLE_LIMIT = 100;

/** Uses the owner session and the existing operator-only model probe read policy. */
export async function readProviderProbeLatencies(): Promise<ProviderProbeLatency[] | null> {
  const supabase = await createClient();
  if (!supabase) return null;

  const { data, error } = await timed(supabase.from("model_probe_runs")
    .select("adapter,latency_ms,model:model_registry!model_probe_runs_model_id_fkey(provider,adapter)")
    .eq("ok", true)
    .gte("latency_ms", 0)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(PROVIDER_PROBE_SAMPLE_LIMIT)
    .returns<{ adapter: string; latency_ms: number | null; model: { provider: string; adapter: string } | null }[]>());
  if (error || !Array.isArray(data)) return null;

  const providers = new Map<string, number>();
  for (const { adapter, latency_ms, model } of data) {
    const name = typeof model?.provider === "string" ? model.provider.trim() : "";
    if (name && model?.adapter === adapter && typeof latency_ms === "number" && Number.isFinite(latency_ms) && latency_ms >= 0 && !providers.has(name)) {
      providers.set(name, latency_ms);
    }
  }
  return Array.from(providers, ([provider, milliseconds]) => ({ provider, milliseconds })).slice(0, 6);
}
