import type { StudioModel } from "@/lib/creative/studio";

export type FilmModelChoice = Pick<StudioModel, "id" | "displayName" | "preview" | "lock" | "attribution" | "voiceLanguages"> & {
  capabilities: string[];
};

/** ByteDance's registry vendor ids, the same set as modules/model_registry.is_bytedance and 0219's
 *  oauth_creative_bytedance. ByteDance models stay hidden on every surface until a terms review says otherwise (0219,
 *  BytePlus service terms 4.2.3; 0227 refuses to lift their terms gate), and 0263 refuses them in every Film check. */
const BYTEDANCE_VENDORS = new Set(["bytedance", "byteplus"]);
/** Its model families by name: a second check, for a row whose vendor field was mis-entered. */
const BYTEDANCE_NAMES = /seedance|seedream|bytedance|byteplus/i;

/** Whether a model may be offered for a film at all. This is the picker's layer; the database refuses the same models
 *  (0263), and today none of them is on sale anyway (the terms gate). By the vendor first: a renamed ByteDance model
 *  still carries its provider. A row with no vendor cannot be shown not to be ByteDance's, so it is not offered either. */
export function filmVendorAllowed(model: Pick<StudioModel, "id" | "displayName" | "provider">): boolean {
  const provider = model.provider?.trim().toLowerCase();
  if (!provider || BYTEDANCE_VENDORS.has(provider)) return false;
  return !BYTEDANCE_NAMES.test(model.id) && !BYTEDANCE_NAMES.test(model.displayName);
}

/** Film key frames run as t2i (0239), motion as i2v, and the voice picker provides ElevenLabs speakers. */
export function filmModelChoices(models: readonly StudioModel[]): FilmModelChoice[] {
  return models.flatMap((model) => {
    if (!filmVendorAllowed(model)) return [];
    const { id, displayName, capabilities, voiceProvider, voiceLanguages, preview, lock, attribution } = model;
    const offered = capabilities.filter((c) => c === "t2i" || c === "i2v" || (c === "tts" && voiceProvider === "elevenlabs"));
    return offered.length ? [{ id, displayName, capabilities: offered, voiceLanguages, preview, lock, attribution }] : [];
  }).sort((a, b) => a.displayName.localeCompare(b.displayName));
}
