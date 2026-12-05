import "server-only";
import { secondsByKey, type ModelLengths } from "@/lib/creative/clip-lengths";
import { createClient } from "@/lib/supabase/server";
import { isMissingFunction } from "@/lib/orgs";
import {
  EXPAND_ASPECTS,
  RELIGHT_LOOKS,
  UPSCALE_TARGETS,
  isImageQuality,
  type ExpandAspect,
  type ImageQuality,
  type RelightLook,
  type UpscaleTarget,
} from "@/lib/creative/operations";

/**
 * The models a signed-in user may be offered, read under their own session
 * through the security-definer sellable_models() (migration 0035). No service
 * key, no provider key: the database decides what is sellable — beta/ga, a
 * recorded successful probe (verified_at), a positive credit_prices row, and
 * no open vendor-terms gate — and returns only the public half of each spec.
 *
 * Honest degradation: without 0035 the answer is "not_enabled", never an empty
 * list that reads as "no models exist"; a malformed row is dropped, never
 * shown with a guessed price (CLAUDE.md #5).
 */

export const CAPABILITIES = [
  "t2i",
  "edit",
  "t2v",
  "i2v",
  "tts",
  "sfx",
  "upscale",
  "remove_bg",
  "voice_change",
  "dub",
  "video_upscale",
  "describe",
  "captions",
  "expand",
  "relight",
  "erase",
  "video_edit",
  "video_reframe",
  "video_remove_bg",
] as const;
export type Capability = (typeof CAPABILITIES)[number];
export type Surface = "web" | "api" | "mcp";

export type RegistryStatus =
  /** Rows read (possibly none sellable yet). */
  | "ok"
  /** Migration 0035 is not applied on this deployment. */
  | "not_enabled"
  /** Supabase is not configured for this build. */
  | "not_configured"
  /** No signed-in session: sellable_models is not granted to anon. */
  | "signed_out"
  /** Any other failure; say so rather than show "no models". */
  | "error";

export interface Attribution {
  text: string;
  url: string;
}

export interface PublicSpec {
  /** "text" for a model that reads a picture and writes about it (describe, 0055). */
  output: "image" | "video" | "audio" | "text";
  imageRefsMax: number;
  aspectRatios: string[];
  aspectRatiosByCapability: Partial<Record<Capability, string[]>>;
  imageSizes: string[];
  /** Render qualities the model is sold by (0060); empty = it has no tiers. */
  qualities: ImageQuality[];
  resolutions: string[];
  durationsS: number[];
  /** 0272: the lengths per tool and per resolution (limits.durations_s_by_*), narrowing durationsS. Read with durationsFor. */
  durationsByCapability: Partial<Record<string, number[]>>;
  durationsByResolution: Partial<Record<string, number[]>>;
  /** Upscale factors the model is sold for (0046); empty unless it can upscale. */
  upscaleFactors: number[];
  /** Shapes the model extends a picture to (0099); empty unless it can expand. */
  expandAspects: ExpandAspect[];
  /** Lights the model relights with by name (0099); empty unless it can relight. */
  relightLooks: RelightLook[];
  /** Shapes the model reframes a video to (0100); empty unless it can. */
  reframeAspects: ExpandAspect[];
  /** Languages the model dubs into (0050), transcribes (0072), or, for a voice model, speaks of the three checked (uz, ru, en;
   *  modules/tts_languages, read by 0214): that list is not everything it speaks. Empty for every other model. */
  languages: string[];
  /** Sizes the model upscales a video to (0052); empty unless it can. */
  upscaleTargets: UpscaleTarget[];
  /** The model can end an animated picture on a chosen one (0052). */
  endFrame: boolean;
  /** The longest source a file tool takes, in seconds (0052); null = not stated. */
  maxSourceSeconds: number | null;
  audioOut: boolean;
  /** 0070: the resolution a clip is made at when none is named (priced and sent); null = the model has none pinned. */
  defaultResolution: string | null;
  /** 0070: how the model's price varies (resolution, audio, resolution_audio, quality ...); null = one flat price. */
  priceVariantsBy: string | null;
  isAsync: boolean;
  /** What credits_per_unit counts: an image, a second, a character, a request. */
  unit: "image" | "second" | "character" | "request";
  /** Vendor-required credit line (Runway, Ideogram) — the UI must show it. */
  attribution: Attribution | null;
  /** 0188: web_mcp = the web and our own MCP connector, never the public API. An unknown value reads as web_only (fail closed). */
  apiExposure: "any" | "web_only" | "web_mcp";
  maxPromptChars: number;
  maxConcurrentPerOrg: number;
  qualityTier: number;
  speedTier: number;
}

export interface SellableModel {
  id: string;
  displayName: string;
  provider: string;
  capabilities: Capability[];
  availability: "beta" | "ga";
  verifiedAt: string;
  creditUnit: string;
  /** The plan entitlement a model needs (0034 key, e.g. models_video:premium); null = none. */
  entitlement: string | null;
  /**
   * Credits per unit AS CHARGED (the platform's margin folded in, 0084). The
   * margin itself is never sent to a member.
   */
  creditsPerUnit: number;
  spec: PublicSpec;
}

export interface SellableModels {
  status: RegistryStatus;
  models: SellableModel[];
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const posInt = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null);
const isCapability = (v: string): v is Capability => (CAPABILITIES as readonly string[]).includes(v);

function coerceSpec(v: unknown): PublicSpec | null {
  if (!isObj(v)) return null;
  const output = v.output;
  const unit = v.unit;
  if (output !== "image" && output !== "video" && output !== "audio" && output !== "text") return null;
  if (unit !== "image" && unit !== "second" && unit !== "character" && unit !== "request") return null;
  const limits = isObj(v.limits) ? v.limits : {};
  const maxPromptChars = posInt(limits.max_prompt_chars);
  const maxConcurrentPerOrg = posInt(limits.max_concurrent_per_org);
  if (maxPromptChars === null || maxConcurrentPerOrg === null) return null;
  const inputs = isObj(v.inputs) ? v.inputs : {};
  const refs = typeof inputs.image_refs_max === "number" && inputs.image_refs_max >= 0 ? inputs.image_refs_max : 0;
  const byCap: Partial<Record<Capability, string[]>> = {};
  if (isObj(v.aspect_ratios_by_capability)) {
    for (const [k, list] of Object.entries(v.aspect_ratios_by_capability)) {
      if (isCapability(k)) byCap[k] = strings(list);
    }
  }
  const attr = v.attribution;
  const attribution =
    isObj(attr) && typeof attr.text === "string" && typeof attr.url === "string" && attr.url.startsWith("https://")
      ? { text: attr.text, url: attr.url }
      : null;
  return {
    output,
    imageRefsMax: refs,
    aspectRatios: strings(v.aspect_ratios),
    aspectRatiosByCapability: byCap,
    imageSizes: strings(v.image_sizes),
    qualities: strings(v.qualities).filter(isImageQuality),
    resolutions: strings(v.resolutions),
    durationsS: Array.isArray(v.durations_s) ? v.durations_s.filter((d): d is number => posInt(d) !== null) : [],
    durationsByCapability: secondsByKey(limits.durations_s_by_capability),
    durationsByResolution: secondsByKey(limits.durations_s_by_resolution),
    upscaleFactors: Array.isArray(v.upscale_factors)
      ? v.upscale_factors.filter((f): f is number => f === 2 || f === 4)
      : [],
    expandAspects: EXPAND_ASPECTS.filter((a) => byCap.expand?.includes(a)),
    reframeAspects: EXPAND_ASPECTS.filter((a) => byCap.video_reframe?.includes(a)),
    relightLooks: RELIGHT_LOOKS.filter((l) => strings(v.relight_looks).includes(l)),
    languages: strings(v.languages).filter((l) => /^[a-z]{2,3}$/.test(l)),
    upscaleTargets: strings(v.upscale_targets).filter((x): x is UpscaleTarget => (UPSCALE_TARGETS as readonly string[]).includes(x)),
    endFrame: v.end_frame === true,
    maxSourceSeconds: posInt(limits.max_source_seconds),
    audioOut: v.audio_out === true,
    defaultResolution: typeof v.default_resolution === "string" && v.default_resolution ? v.default_resolution : null,
    priceVariantsBy: typeof v.price_variants_by === "string" && v.price_variants_by ? v.price_variants_by : null,
    isAsync: v.async === true,
    unit,
    attribution,
    apiExposure:
      v.api_exposure === undefined || v.api_exposure === null || v.api_exposure === "any"
        ? "any"
        : v.api_exposure === "web_mcp"
          ? "web_mcp"
          : "web_only",
    maxPromptChars,
    maxConcurrentPerOrg,
    qualityTier: posInt(v.quality_tier) ?? 1,
    speedTier: posInt(v.speed_tier) ?? 1,
  };
}

/**
 * Rows from sellable_models() as typed models. Defence in depth: a row that is
 * not beta/ga, has no verified_at, or has no positive price is dropped even
 * though the SQL already filters it — an unverified or unpriced model must
 * never reach a screen because a function was edited.
 */
export function coerceSellableModels(rows: unknown): SellableModel[] {
  if (!Array.isArray(rows)) return [];
  const out: SellableModel[] = [];
  for (const r of rows) {
    if (!isObj(r)) continue;
    const { id, display_name, provider, availability, verified_at, credit_unit, entitlement } = r;
    if (typeof id !== "string" || typeof display_name !== "string" || typeof provider !== "string") continue;
    if (availability !== "beta" && availability !== "ga") continue;
    if (typeof verified_at !== "string" || verified_at === "") continue;
    if (typeof credit_unit !== "string" || credit_unit === "") continue;
    // 0084 returns the rate as charged and a NULL margin. A database still on
    // 0072 returns the base rate and its margin: folded here, so the number is
    // the same either way and no margin leaves this function.
    const base = Number(r.credits_per_unit);
    const margin = Number(r.margin ?? 0);
    if (!Number.isFinite(base) || base <= 0 || !Number.isFinite(margin) || margin < 0) continue;
    const credits = base * (1 + margin);
    const capabilities = strings(r.capabilities).filter(isCapability);
    if (capabilities.length === 0) continue;
    const spec = coerceSpec(r.spec);
    if (!spec) continue;
    out.push({
      id,
      displayName: display_name,
      provider,
      capabilities,
      availability,
      verifiedAt: verified_at,
      creditUnit: credit_unit,
      entitlement: typeof entitlement === "string" && entitlement !== "" ? entitlement : null,
      creditsPerUnit: credits,
      spec,
    });
  }
  return out;
}

/** The one call this module makes; a session client satisfies it. */
export interface RpcClient {
  rpc(
    fn: "sellable_models",
    args: { p_capability: Capability | null; p_surface: Surface },
  ): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
}

/** Read with an existing session client (routes, server components, tests). */
export async function readSellableModels(
  supabase: RpcClient,
  capability?: Capability,
  surface: Surface = "web",
): Promise<SellableModels> {
  try {
    const { data, error } = await supabase.rpc("sellable_models", {
      p_capability: capability ?? null,
      p_surface: surface,
    });
    if (error) {
      // 22023: "unknown capability" — a database that has not applied the
      // migration that adds this capability (captions, 0072) is "not enabled
      // here", not "could not be read".
      if (isMissingFunction(error) || (capability && error.code === "22023")) return { status: "not_enabled", models: [] };
      // 42501: the role may not execute it — only anon lacks the grant.
      if (error.code === "42501") return { status: "signed_out", models: [] };
      return { status: "error", models: [] };
    }
    return { status: "ok", models: coerceSellableModels(data) };
  } catch {
    return { status: "error", models: [] };
  }
}

/** The signed-in user's sellable models for this request. */
export async function loadSellableModels(capability?: Capability, surface: Surface = "web"): Promise<SellableModels> {
  const supabase = await createClient();
  if (!supabase) return { status: "not_configured", models: [] };
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { status: "signed_out", models: [] };
  return readSellableModels(supabase, capability, surface);
}

/** A public spec's clip lengths, for durationsFor (lib/creative/clip-lengths): never read durationsS flat (0272). */
export function lengthsOfPublicSpec(spec: PublicSpec): ModelLengths & { durations: number[] } {
  return {
    durations: spec.durationsS,
    durationsByCapability: spec.durationsByCapability,
    durationsByResolution: spec.durationsByResolution,
    defaultResolution: spec.defaultResolution,
  };
}
