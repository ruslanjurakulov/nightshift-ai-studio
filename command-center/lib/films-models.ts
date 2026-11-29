import type { StudioModel } from "@/lib/creative/studio";

export type FilmModelChoice = Pick<StudioModel, "id" | "displayName" | "preview" | "lock" | "attribution" | "voiceLanguages"> & {
  capabilities: string[];
};

/** Film key frames run as t2i (0239), motion as i2v, and the voice picker provides ElevenLabs speakers. */
export function filmModelChoices(models: readonly StudioModel[]): FilmModelChoice[] {
  return models.flatMap(({ id, displayName, capabilities, voiceProvider, voiceLanguages, preview, lock, attribution }) => {
    if (/seedance/i.test(id) || /seedance/i.test(displayName)) return [];
    const offered = capabilities.filter((c) => c === "t2i" || c === "i2v" || (c === "tts" && voiceProvider === "elevenlabs"));
    return offered.length ? [{ id, displayName, capabilities: offered, voiceLanguages, preview, lock, attribution }] : [];
  }).sort((a, b) => a.displayName.localeCompare(b.displayName));
}
