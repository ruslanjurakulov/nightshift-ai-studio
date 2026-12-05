/**
 * What the film assembly can render, the browser's copy of modules/film_timeline.py (MAX_FILM_S, FRAMES' resolutions) and of
 * migration 0269's quote check. The database still lets a draft hold up to 1200 s and 480p/2k/4k (0166's film_limits and
 * films_format_check keep older rows valid), but nothing longer or other than this can be quoted, so nothing longer or other is
 * offered. tests/test_film_output_preflight_migration.py fails when these drift from the Python.
 */
export const FILM_MAX_RENDER_SECONDS = 600;

export const FILM_OUTPUT_RESOLUTIONS = ["720p", "768p", "1080p"] as const;

/** A film with no saved resolution is rendered at this one (film_timeline.DEFAULT_RESOLUTION). */
export const FILM_DEFAULT_RESOLUTION = "1080p";
