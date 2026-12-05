/**
 * Where each film pause word sends a person whose film is paused, by what 0215/0236's film_assembly_retryable decides (docs/studio/
 * NIGHTSHIFT_AI.md, "Film pause reasons and their remedies (S4)"). This is the one list: tests/film-reasons-doc.test.ts reads the
 * doc's assembly table and fails when the two disagree, so the screen and the doc cannot drift apart.
 *
 *   rerun        the recovery panel may make it again (film_assembly_retryable lists it, or the word was lost: an unknown cause)
 *   new_project  no resume or re-run changes it (the same takes or narration give the same refusal): a new project
 *   support      not the person's to change and not retryable: contact support
 *
 * A word not listed here falls back to the recovery offer (the panel's quote decides), never to a guessed route.
 */
export type ReasonRoute = "rerun" | "new_project" | "support";

/** modules/film_timeline.REASONS: the cut cannot be built from what was made. Only asset_unprobed is retryable (0236). */
export const TIMELINE_REFUSALS = [
  "no_scenes", "too_many_scenes", "invalid_film", "invalid_scene", "scene_not_shot", "missing_take", "take_failed",
  "take_without_result", "asset_unavailable", "asset_not_video", "asset_unprobed", "aspect_mismatch", "scene_too_short",
  "continuity_broken", "continuity_trim", "narration_missing", "narration_segment_missing", "narration_too_long",
  "narration_outside_take", "narration_loudness", "music_unavailable", "captions_missing", "invalid_captions",
  "caption_outside_narration", "caption_too_long", "too_many_audio_clips", "film_too_long", "invalid_timeline", "clip_without_sound",
] as const;

const timeline = Object.fromEntries(TIMELINE_REFUSALS.map((w) => [w, "new_project" as ReasonRoute]));

export const FILM_REASON_ROUTE: Readonly<Record<string, ReasonRoute>> = {
  ...timeline,
  asset_unprobed: "rerun",
  // modules/film_assembly.REASONS
  assembly_not_enabled: "support",
  film_unavailable: "support",
  narration_missing: "new_project",
  captions_unavailable: "rerun",
  captions_failed: "rerun",
  captions_no_speech: "new_project",
  disk_low: "rerun",
  asset_unavailable: "new_project",
  render_timed_out: "rerun",
  render_failed: "rerun",
  render_degraded: "rerun",
  output_mismatch: "rerun",
  sound_mix_failed: "rerun",
  mix_silent: "support",
  store_failed: "rerun",
  review_copy_missing: "support",
  review_copy_too_large: "support",
  assembly_crashed: "rerun",
  // settle words of the orchestrator for the assembly
  assembly_unavailable: "support",
  assembly_failed: "rerun",
};

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export function reasonRoute(word: string | null): ReasonRoute | null {
  return word !== null && has(FILM_REASON_ROUTE, word) ? FILM_REASON_ROUTE[word] : null;
}

export function isTimelineRefusal(word: string | null): boolean {
  return word !== null && (TIMELINE_REFUSALS as readonly string[]).includes(word);
}
