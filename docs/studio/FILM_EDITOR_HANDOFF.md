# Opening a finished film as an editable timeline

A workspace editor can open a finished Film from the Studio master row. The first click creates an Editor project. Later clicks reopen that same project, including its saved revisions. The Studio master, its download and its credit settlement remain available independently. [Studio action](../../command-center/components/studio-live/FilmEditorHandoff.tsx)

## Assembly and import

1. Assembly captures the actual `Cut.doc`, sound plan, captions, source IDs, selected take IDs, source dialogue windows, frame dimensions and duration. It recalculates the canonical Film hash before handing over the snapshot. The final MP4 and optional WebVTT have their own identities. [Snapshot builder](../../modules/film_editor_snapshot.py)
2. Migration 0257 verifies the active worker lease, exact segment, chosen takes, media ownership and master provenance. The database records assembly completion and the immutable cut in the same transaction. The worker verifies an existing caption file when recovering a previously registered master. On an older database assembly can still deliver the original Film without an Editor snapshot. When the database refuses the snapshot (`snapshot_invalid`) or the worker cannot build one, the Film still completes and is charged once: the charge is for the master file, which was rendered, probed and registered before the snapshot was offered. The assembly names the reason on its outcome (`editor`: `recorded`, `snapshot_invalid`, `not_built` or `unsupported`), the film worker carries it onto the segment's outcome and logs every completed film without a cut as an error naming the segment and the state. That error log is the only signal today: the segment still settles as `completed`, and no durable record exists until a service-role `film_events` writer does. Studio then shows the download and the note for `editor_snapshot_missing`, and does not offer Open in editor. [Migration](../../supabase/migrations/0257_film_editor_handoff.sql) · [Worker](../../modules/film_assembly.py)
3. Studio checks the current workspace, selected channel and editor role. The import route validates the stored timeline and sends identifiers to the database. One transaction rechecks the source assets and either creates or opens the project. Each retry is tied to its request key and cut. Historical films without a snapshot and films missing original media offer the master download. [Route](../../command-center/app/api/films/%5Bid%5D/editor/route.ts)
4. The editable project contains picture, speech, music, clip ambience or dialogue, and caption cues. Source-relative dialogue windows and separate ducking envelopes keep voices audible after trims and moves. The inspector can change a shot’s sound role, mute it or change its level. Dialogue with source timing evidence requires forward playback at original speed. Recording a revision and starting an export are separate operations. [Editor mix](../../command-center/lib/editorFilmMix.ts) · [Export](../../modules/editor_export.py)
5. The Editor plays the approved master’s original audio for the untouched timeline when its signed file is available. After an edit it auditions the individual sources. The original film is also available in a comparison player. The picture preview shows the Film’s standard dissolve and dip to black. Separate subtitle cues can be switched on for preview. The worker applies final mastering on export and preserves the distinction between separate and burned captions. [Preview](../../command-center/components/editor/TimelineEditor.tsx) · [Film mix](../../modules/film_mix.py)

Apply 0257, update the Film and Editor export workers, then deploy the Studio action. The rollback removes the handoff functions and preserves the private snapshots, request keys and independent Editor projects. The existing Studio feature gates, media storage requirements and explicit export pricing continue to apply. [Rollback](../sql/rollback_0257_film_editor_handoff.sql)

## Acceptance example

The checked-in fixture comes from two six-second portrait scenes, each containing two generated shots. Scene two carries shot ambience. The film also contains speech, music, burned captions and a sidecar. The editor model round-trips these picture decisions. [Fixture](../../command-center/tests/fixtures/film-editor-cut.json) · [Executable Editor example](../../command-center/tests/film-editor-cut.test.ts)

| Shot | Timeline start | Source in | Source out | Incoming transition |
|---|---:|---:|---:|---|
| 1.1 | 0.000 s | 0.000 s | 4.500 s | Cut |
| 1.2 | 4.500 s | 0.042 s | 1.542 s | Cut |
| 2.1 | 5.500 s | 0.000 s | 4.500 s | 0.500 s crossfade |
| 2.2 | 10.000 s | 0.042 s | 2.042 s | Cut |

The frame is 720 × 1280 at 30 fps, and the cut lasts 12 seconds. Speech starts at 0.25 seconds and music at zero. Four caption cues appear in the burn and the sidecar. The fixture's two ambience entries live in `sound.stem`. The imported Editor revision binds those entries to their picture clips. Run `npm test -- --run tests/film-editor-cut.test.ts` from `command-center`.

The upstream fixture is `bought(Film(scenes=2, seconds=6, shots=2, shot_s=4.5, aspect="9:16", resolution="720p", captions="both", clock="film"), scenes=[1]).build()`. The JSON stores its `sha256` as `cut_sha256`, plus `doc`, `sound` and `srt`.

The acceptance run imports the cut, saves, reloads, trims the last shot and undoes the trim. A no-edit export should reproduce the original frame count and preserve the crossfade, four caption cues, speech, music and shot ambience. Use the existing isolated-tone fixtures to measure the three sound sources through the overlap and compare master loudness and true peak with the assembly. Repeating the import request should return the original editor project. [Source timeline fixture](../../tests/test_film_timeline.py) · [Sound fixture and measurements](../../tests/test_film_clip_sound.py)
