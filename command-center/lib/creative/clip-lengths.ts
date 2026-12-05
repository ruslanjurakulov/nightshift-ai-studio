/**
 * The clip lengths a model makes, read ONE way everywhere (0272, docs/studio/S9_PARAM_PARITY.md G4 and G7).
 *
 * A spec lists durations_s and may narrow it per tool (limits.durations_s_by_capability: Luma animates a picture into 5 s clips
 * only) and per resolution (limits.durations_s_by_resolution: LTX Fast makes 12-20 s only at 720p and 1080p). The quote
 * (creative_price, film_price) and the worker (ModelEntry.durations_for) refuse any other length, so a screen or a plan that reads
 * the flat list offers lengths that are then refused. Every reader goes through durationsFor; lib/creative/durations-parity.test.ts
 * fails on a flat read.
 */

/** What a model states about its lengths. sellable_models() projects limits whole, so a browser reads all of it. */
export interface ModelLengths {
  /** spec.durations_s. */
  durations?: number[] | null;
  /** spec.limits.durations_s_by_capability. */
  durationsByCapability?: Partial<Record<string, number[]>>;
  /** spec.limits.durations_s_by_resolution. */
  durationsByResolution?: Partial<Record<string, number[]>>;
  /** spec.default_resolution: the resolution a job runs at when it names none (the database stores it on the job). */
  defaultResolution?: string | null;
}

/** The spec was read and states a list (possibly empty); false = not read, and nothing is known. */
export function statesLengths(m: ModelLengths | null | undefined): m is ModelLengths & { durations: number[] } {
  return Array.isArray(m?.durations);
}

const whole = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

/** {key: [seconds]} as a spec states it; anything that is not a list of whole seconds is dropped. */
export function secondsByKey(v: unknown): Partial<Record<string, number[]>> {
  const out: Partial<Record<string, number[]>> = {};
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, list] of Object.entries(v as Record<string, unknown>)) if (Array.isArray(list)) out[k] = list.filter(whole);
  }
  return out;
}

/** The lengths a raw public spec states: durations_s, limits.durations_s_by_capability / _by_resolution, default_resolution. */
export function lengthsOfSpec(spec: unknown): ModelLengths {
  const s = spec && typeof spec === "object" && !Array.isArray(spec) ? (spec as Record<string, unknown>) : {};
  const limits = s.limits && typeof s.limits === "object" && !Array.isArray(s.limits) ? (s.limits as Record<string, unknown>) : {};
  const byCap = secondsByKey(limits.durations_s_by_capability);
  const byRes = secondsByKey(limits.durations_s_by_resolution);
  return {
    durations: Array.isArray(s.durations_s) ? s.durations_s.filter(whole) : null,
    ...(Object.keys(byCap).length ? { durationsByCapability: byCap } : {}),
    ...(Object.keys(byRes).length ? { durationsByResolution: byRes } : {}),
    defaultResolution: typeof s.default_resolution === "string" && s.default_resolution ? s.default_resolution : null,
  };
}

/**
 * The lengths this model makes for `cap` at `resolution` (none named = its default_resolution), shortest first: durations_s,
 * narrowed by the tool's list and by the resolution's. [] = none known (no model, or a spec that lists none).
 */
export function durationsFor(m: ModelLengths | null | undefined, cap?: string, resolution?: string | null): number[] {
  const all = (m?.durations ?? []).filter(whole);
  if (!all.length) return [];
  const forCap = (cap ? m?.durationsByCapability?.[cap] : undefined) ?? all;
  const at = resolution || m?.defaultResolution || null;
  const forRes = at ? m?.durationsByResolution?.[at] : undefined;
  return [...new Set(forCap.filter((d) => all.includes(d) && (!forRes || forRes.includes(d))))].sort((a, b) => a - b);
}
