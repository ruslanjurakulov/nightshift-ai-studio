import type { StudioModel } from "@/lib/creative/studio";

export type FilmModelChoice = Pick<StudioModel, "id" | "displayName" | "preview" | "lock" | "attribution" | "voiceLanguages"> & {
  capabilities: string[];
};

/** ByteDance's registry vendor id. Its models are never sold (the owner's decision), whatever they are called. */
const BYTEDANCE = "bytedance";
/** Its model families by name: a second check, for a row whose vendor field was mis-entered. Seedream is ByteDance's
 *  picture model, so a name check for Seedance alone let it into the key frame picker. */
const BYTEDANCE_NAMES = /seedance|seedream|bytedance|byteplus/i;

/** Whether a model may be offered for a film at all. By the vendor first: a renamed ByteDance model still carries
 *  provider "bytedance". A row with no vendor cannot be shown not to be ByteDance's, so it is not offered either. */
export function filmVendorAllowed(model: Pick<StudioModel, "id" | "displayName" | "provider">): boolean {
  const provider = model.provider?.trim().toLowerCase();
  if (!provider || provider === BYTEDANCE) return false;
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
