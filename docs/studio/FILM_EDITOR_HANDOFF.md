# Opening a finished film as an editable timeline

A customer who opens a finished Film in the Editor should see the shots and tracks used in that specific cut. Editing a shot should create a revision of an independent editor project. The approved Film and its master stay available for comparison.

## What assembly knows

`build_cut` selects each take version and determines source trims, clip starts, overlaps, frame dimensions, narration placement, music and captions. Its `Cut` contains the editor document, a separate clip-sound plan, a scene/shot plan, an optional caption sidecar and a SHA-256. The digest covers the format version, the document and, when present, the sound plan. [Film timeline](../../modules/film_timeline.py)

During assembly, `film_mix.master` renders the clip-sound stem, applies ducking and masters the combined sound. The picture renderer receives that mastered audio. The worker registers the final MP4 and optional VTT. The master's provenance includes the cut hash, segment, film version, mix format and a compact sound report. Its work directory is temporary. Recovering the editable cut from historical masters would require the original timeline and clip-sound instructions. [Assembly](../../modules/film_assembly.py) · [Film mix](../../modules/film_mix.py) · [Segment completion](../../supabase/migrations/0171_films_money.sql)

The current Library action opens one asset as a clip or appends it to an existing project. The Editor already supports an ordered multi-clip document and revisioned saves. The existing design for typed AI edits starts from one such saved revision. [Library action](../../command-center/app/api/editor/send/route.ts) · [Editor document and model](../../command-center/lib/editor.ts) · [Editor projects](../../supabase/migrations/0054_editor_projects.sql) · [AI editing proposal](https://github.com/ruslanjurakulov/nightshift-ai-studio/pull/863)

## Handoff requirements

| Owner | Required behavior |
|---|---|
| Film assembly | Capture the exact `Cut.doc`, `Cut.sound`, format versions, frame rate, duration and caption mode from a successful assembly. Keep the scene, shot and selected take IDs alongside their timeline clip IDs, the referenced original asset IDs, and the VTT asset ID when present. Bind the snapshot to its organization, film version, segment, master asset, cut hash and mix format. Store the full snapshot outside the master's 16 KiB provenance limit. |
| Film storage | Make the snapshot available only for the completed segment and recorded master under the existing worker lease. Retrying completion for the same master reuses the snapshot. A crash or lost lease cannot expose a partial draft. Recompute the canonical cut hash with the Film serializer and check the master and optional caption asset separately. The hash does not cover the caption sidecar or the mix format. |
| Editor import | Open the snapshot through a signed-in editor of its organization. Recheck each referenced original, including sidecar and sound sources, and validate the editor document. Create the independent project in one operation with a request key so a retried click returns the same project. Preserve the exact source frame, frame rate, chosen takes, trims, transition placement and caption modes. Retain the source snapshot identity for comparison after later edits. |
| Editor audio and export | Map the clip-sound roles, source spans and gain/duck envelopes to editable sound, and preserve the assembly's master treatment. The edit preview and a no-edit export must keep the source mix within measured tolerances. Enabling each shot's raw audio would duplicate or change the mix. A single mixed soundtrack cannot support independent shot, music and voice edits. |
| Owner experience | A current, complete, supported snapshot opens the new project. For a historical film, missing source or unsupported mix, explain which part prevents scene editing and show the existing master action. Opening or retrying the import requires no generation, hold or publish action. |

## Acceptance example

The checked-in fixture comes from two six-second portrait scenes, each containing two generated shots. Scene two carries shot ambience. The film also contains speech, music, burned captions and a sidecar. The editor model can round-trip the following picture decisions today. [Fixture](../../command-center/tests/fixtures/film-editor-cut.json) · [Executable Editor example](../../command-center/tests/film-editor-cut.test.ts)

| Shot | Timeline start | Source in | Source out | Incoming transition |
|---|---:|---:|---:|---|
| 1.1 | 0.000 s | 0.000 s | 4.500 s | Cut |
| 1.2 | 4.500 s | 0.042 s | 1.542 s | Cut |
| 2.1 | 5.500 s | 0.000 s | 4.500 s | 0.500 s crossfade |
| 2.2 | 10.000 s | 0.042 s | 2.042 s | Cut |

The frame is 720 × 1280 at 30 fps, and the cut lasts 12 seconds. Speech starts at 0.25 seconds and music at zero. Four caption cues appear in the burn and the sidecar. The fixture's two ambience entries live in `sound.stem`. A document-only import passes timeline validation while losing both. Run `npm test -- --run tests/film-editor-cut.test.ts` from `command-center`.

The upstream fixture is `bought(Film(scenes=2, seconds=6, shots=2, shot_s=4.5, aspect="9:16", resolution="720p", captions="both", clock="film"), scenes=[1]).build()`. The JSON stores its `sha256` as `cut_sha256`, plus `doc`, `sound` and `srt`.

Before enabling scene editing, import this full cut, save, reload, trim the last shot and undo the trim. A no-edit export should reproduce the original frame count and preserve the crossfade, four caption cues, speech, music and shot ambience. Use the existing isolated-tone fixtures to measure the three sound sources through the overlap and compare master loudness and true peak with the assembly. Repeating the import request should return the original editor project. [Source timeline fixture](../../tests/test_film_timeline.py) · [Sound fixture and measurements](../../tests/test_film_clip_sound.py)
