# AI-content disclosure ("altered or synthetic content") and the pre-upload checks

One pure rule, `modules/ai_disclosure.py`, decides whether a video carries the platforms' "altered or synthetic
content" label. YouTube uploads, Instagram Reels, TikTok Direct Post and the YouTube cross-post all ask it, so the
same cut never gets two answers. This page says exactly what it decides, why, what each platform is sent, what is
recorded, and what is **not** verified.

Nothing here changes what is published or when (CLAUDE.md rules 2 and 3): every upload stays private, TikTok stays
`SELF_ONLY`, and no browser sends anything. The label is a declaration to the platform; it never widens privacy.

## Official sources (read 2026-10-19; re-read before relying on a quote, the pages change)

* YouTube Help, "Disclosing use of altered or synthetic content" - https://support.google.com/youtube/answer/14328491
  * "We require creators to disclose AI-generated or altered content that seems realistic."
  * "Creators must disclose GenAI content that: Makes a real person appear to say or do something they didn't do.
    Alters footage of a real event or place. Generates a realistic scene that didn't actually occur. Creates music
    that's the main focus of the video."
  * Not required: content that is "not realistic" (its example: "Using an AI-generated or altered animation of a
    missile in a fully animated video"; "Someone riding a unicorn through a fantastical world"); minor, primarily
    aesthetic edits ("Applying beauty filters", "Color adjustment or lighting filters", "Special effects filters");
    production help ("using generative AI tools to create or improve a video outline, script, thumbnail, title, or
    infographic", "Caption creation", "Idea generation"); "Cloning one's own voice to create voice overs or dubs";
    "Video sharpening, upscaling or repair and voice or audio repair".
  * "Keep in mind, the above list is not exhaustive." "Creators who consistently choose not to disclose this
    information may be subject to manual application of a label" (the page goes on to penalties, up to suspension
    from the YouTube Partner Program).
  * The page does **not** mention text-to-speech or narration by name, stock footage, or the API.
* YouTube Data API, `videos` resource - https://developers.google.com/youtube/v3/docs/videos : `status.containsSyntheticMedia`
  (boolean): "In a `videos.insert` or `videos.update` request, this property allows the channel owner to disclose that
  a video ... contains realistic Altered or Synthetic (A/S) content." It is listed among the settable properties of
  `videos.insert` (https://developers.google.com/youtube/v3/docs/videos/insert).
* Instagram, `POST /{ig-user-id}/media` - https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media :
  `is_ai_generated` (true / false): "An optional parameter to provide a self-disclosure of AI usage in the post. Not
  available for carousel children."
* Facebook Reels (DARK, no connect flow yet), `POST /{page-id}/video_reels` with `upload_phase=finish` - https://developers.facebook.com/docs/video-api/guides/reels-publishing :
  `is_ai_generated` (boolean, default `false`): "Set `true` to disclose AI creation or editing." (read 2026-10-25, through a
  page summariser; re-read before relying on the wording). Only the finish call carries it.
* X (DARK, no connect flow yet), `POST /2/tweets` - https://docs.x.com/x-api/posts/create-post :
  `made_with_ai` (boolean): "Discloses that the post contains AI-generated media." (read 2026-10-25, through a page
  summariser). **An earlier internal note said X has no such field**; the field is on the official
  page, so it is used, only when true. The standard line is also in the post text (280 weighted characters; the line stays
  and the creator's words give way).
* TikTok, Content Posting API Direct Post - https://developers.tiktok.com/doc/content-posting-api-reference-direct-post :
  `post_info.is_aigc` (bool, optional): "Set to true if the video is AI generated content." When set, "the video will
  be labelled with Creator labeled as AI-generated tag in video's description."

## What a channel sets

All in the channel's `agent_config` (no column; the Command Center's writers merge into the blob, so the keys survive).
A value that is not one of the allowed words reads as the conservative one, never as "never". The Channels page has a
card for the first two (see "Who can set what"); the other two are set in the database.

| Key | Values | Default | Meaning |
| :-- | :-- | :-- | :-- |
| `ai_disclosure` | `auto` / `always` / `never` | `auto` | `always` labels every video; `never` labels none; `auto` is the table below. Anything else = `auto`. |
| `ai_disclosure_voice` | `generic` / `own_clone` / `real_person` | `generic` | What the narrator's voice is; the pipeline cannot hear it. `real_person` = another real person's voice, cloned or sound-alike. Anything else = `real_person`. |
| `ai_disclosure_line` | `false` to stop the line | `true` | Only an explicit `false` drops the description / caption line; the platform flag is still sent. |
| `ai_disclosure_text` | up to 300 characters | empty | The line's wording. Empty = the standard wording in the channel's language. One line, no angle brackets (YouTube rejects them). |

`never` switches the label off (a compliance risk for the whole site) and `own_clone` declares the voice as the owner's own
(the same label as `generic`, but a recorded "a person chose this"). Only a **platform administrator** may set them
(migration 0114): see "Who can set what", which says what each lock does and does not buy.

## The `auto` decision table

`auto` labels the video when **any** row marked "label" holds, and lists every row that holds as the recorded reasons.

| Row (reason word) | What the pipeline knows | Decision | Why, against the official page |
| :-- | :-- | :-- | :-- |
| `generated_video` | at least one AI-generated b-roll clip (`broll.generated`; manifest asset `kind=video, source=generated`) | **label** | "Generates a realistic scene that didn't actually occur." The code cannot tell from pixels whether a clip looks realistic, so every generated clip counts as realistic (conservative). |
| `generated_images` | at least one AI-generated still (`gen_images`; manifest asset `kind=image, source=generated`) | **label** | Same reasoning for stills. |
| `ai_presenter` | an AI presenter clip was generated (`presenter_path`) | **label** | A realistic synthetic person on screen is a realistic scene that did not occur. |
| `real_person_voice` | channel setting `ai_disclosure_voice: real_person` (or an unreadable value) | **label** | "Makes a real person appear to say or do something they didn't do." |
| `provenance_unknown` | no recorded event for the video (nor, for a Short, for its parent video), so only a stored manifest or nothing: a manifest cannot show an AI presenter, so a manifest-only answer is never "known" (only a video uploaded before this change, or a failed read, gets here) | **label** | CLAUDE.md rule 5: an unknown is not a measured "no". The page says undisclosed realistic AI content can be labelled by YouTube itself; over-labelling costs a label. |
| `no_synthetic_media` | none of the above: stock footage and stock stills only, generic voice | no label | Nothing in the page's four categories. |
| (no row) | `ai_disclosure_voice: own_clone` | no label | The page lists "Cloning one's own voice to create voice overs or dubs" as not requiring disclosure. |
| (no row) | the script, title, thumbnail or outline was written with a model | no label | The page exempts "create or improve a video outline, script, thumbnail, title, or infographic". |
| (no row) | generic text-to-speech narration (ElevenLabs stock voice, Edge TTS) | no label | **The page is silent on text-to-speech.** It names no category for a synthetic narrator that is not a real person's voice; the brief for this change put "stock footage + generic TTS narration" under the exemptions. Choose `always` if you want it labelled (owner decision below). |
| (no row) | Remotion graphics, captions, music from the library | no label | Not AI-generated media. |
| (no row) | a Studio voice video (`voice_explainer`, migration 0284): our Remotion composition drawn over the person's OWN recording, the words read by speech recognition (ElevenLabs Scribe, which transcribes and generates nothing) and laid out by deterministic rules | no label | The same row as above: no picture, frame or voice is made by a generative model, and the voice is the person's own. The library asset is `source = generated` because the platform made the file (who, not how); its provenance names the capability, the model and the source recording, so this can be revisited from the record (docs/VOICE_EXPLAINER.md, "The AI label"). If a later slice adds a model planner, its words are a script written with a model, which the page exempts too. |

What `auto` cannot do: tell that generated pictures are clearly unrealistic (a fully animated or cartoon channel).
The page exempts that, but nothing in the pipeline records "style: cartoon", so `auto` labels it. Such a channel sets
`ai_disclosure: never` on purpose.

`always` / `never` override the table entirely (reasons `mode_always` / `mode_never`).

## What each platform is sent

Only when the label is true. When it is false **nothing** is added, so an unlabelled request is byte for byte the
request it always was (pinned by tests).

| Where | Label true | Label false |
| :-- | :-- | :-- |
| YouTube upload (`videos.insert`, long video and its Short) | `status.containsSyntheticMedia: true` next to `privacyStatus` and `selfDeclaredMadeForKids`; the line is appended to the description before the watch-next block | body unchanged |
| YouTube cross-post to another channel | the same flag via the same uploader; the line is in the recorded description | unchanged |
| Instagram Reels | `is_ai_generated=true` on the media container; the line in the caption | field absent |
| TikTok Direct Post | `post_info.is_aigc: true` (still `SELF_ONLY`); the line in the title/caption | field absent |
| Facebook Reels (dark) | `is_ai_generated: true` on the `finish` call (still `video_state=DRAFT`); the line in the description | field absent |
| X video post (dark) | `made_with_ai: true` on `POST /2/tweets`; the line in the text | field absent |

For a cross-post, the decision is made once, in `social_publish._decide_disclosure` (from this module's rule), and
handed to the platform as `PostSpec.ai_generated` (`modules/publishers.py`). Each platform's `Publisher.publish` maps
that one boolean to its field above and sends the field only when it is true; adding a platform adds a mapping, never
a second decision (`tests/test_publisher_registry.py`: "sends the flag only when labelled", one test per platform).

The line is appended after the creator's own text and **before** hashtags (captions) or the watch-next block
(YouTube). When a limit forces a choice the creator's words are trimmed, not the line (captions; the YouTube cross-post
description). On the pipeline's own YouTube upload the line is the one thing dropped when the description is already
at 5000 bytes (a warning is logged and the flag is still sent), because that description is written and measured
elsewhere. The limit is measured in bytes for YouTube (a Russian or Uzbek letter is two bytes), UTF-16 units for TikTok.

### Standard wording

| Language | Line |
| :-- | :-- |
| en (and any other language) | This video contains realistic AI-generated or AI-altered content. |
| ru | В этом видео есть реалистичный контент, созданный или изменённый с помощью ИИ. |
| uz | Ushbu videoda sun'iy intellekt yordamida yaratilgan yoki o'zgartirilgan realistik kontent mavjud. |

The Russian and Uzbek lines are machine drafts: have a native reader confirm them. The language is the channel's
`agent_config.language`.

## What is recorded, and where it is shown

No column and no migration were needed. After a successful upload `main.py` emits a `video.ai_disclosure` event
(`system_events`, with the video id) carrying `label`, `mode`, `reasons` (the closed words above), whether a line was
added, the language, and the facts the decision was made from (counts of generated clips and stills, presenter, voice
word). Counts and words only: no prompt, path or key. The video page reads it the way it reads the publish gate's
event, and shows it in its own "AI-content label" note right under the review panel. A video with no readable record shows as **unknown** (or
"decided at upload" while held), never as "not labelled". The event reaches Supabase with the other events (the
intelligence poll mirrors them), so the panel can say "unknown" for a few minutes after an upload.

Cross-posts resolve the facts in this order, first that exists: (1) the video's own event (newest wins); (2) for a
Short (`video_format = short` with a `parent_video_id`) the same event of its **parent** video, because a Short is cut
from the long video's own frames and the Shorts uploaded before this change have no record of their own; (3) the stored
`videos.manifest` (the video's, else the Short's parent's), which can show generated clips and stills but **not an AI
presenter**, so a manifest-only answer is never "known": it labels with `provenance_unknown` next to whatever generated
media it does show; (4) nothing, which labels. New Shorts get their own event at upload (same facts as the long video). The channel's *current* settings are applied to the recorded facts (a setting changed since the
upload applies to the next post). The video's **own** channel's settings are used for every cross-post, including a
YouTube target, because the label describes the content.

## Who can set what (migration 0114, owner decision of 2026-10-20)

`ai_disclosure = never` (which switches the label off, a compliance risk for the whole site) and
`ai_disclosure_voice = own_clone` (an audited declaration, see below) are writable only by a **platform administrator**:
`public.is_platform_admin()` (migration 0018), i.e. the site owner and the helpers on the platform roster. Not by an
editor, and not by an organization's admin either: on this site every customer is the admin of their own organization,
so an organization-admin lock would stop nobody.

| Who | `ai_disclosure` | `ai_disclosure_voice` | Anything else in `agent_config` |
| :-- | :-- | :-- | :-- |
| Platform administrator (site owner, helpers) | `auto`, `always`, `never` | `generic`, `own_clone`, `real_person` | as before |
| Anyone else who can edit the channel (an organization's editor, admin or owner) | `auto`, `always` | `generic`, `real_person` | as before |
| The service role (the pipeline, `supabase_sync`), the SQL editor | all | all | all (0086's convention: only the browser roles are held to the guard) |
| Someone who cannot edit the channel | nothing | nothing | nothing |

One more path writes `ai_disclosure_voice = own_clone` (migration 0117, `docs/CUSTOM_VOICE.md`): `attach_voice_to_channel()`, a database
function the **owner of an approved, verified custom voice** calls to put that voice on a channel they administer. It is audited
(`voice.attach`) and is the only way a non-platform administrator causes the value to be recorded; the direct write above stays locked.

What each lock buys, plainly. Only `ai_disclosure: never` lowers the label itself. In `decide()`, `own_clone` and `generic`
produce the same label: only `real_person` adds a label reason (`real_person_voice`). So locking `own_clone` does not stop a
channel from sending less; anyone can already leave the voice key unset or `generic`. What the voice lock protects is the
audit signal: `overrides_of` reports `voice_own_clone` ("a person chose this"), and the review note says so, so a person cannot
quietly record a declaration the platform did not vouch for. The voice lock is there because the owner asked for both keys.

What "set" means. A write is refused when it makes the stored value one the **reader** (`normalize_mode`,
`normalize_voice`) would read as `never` / `own_clone` and the stored text was not already exactly that. So:

* `Never`, ` never`, `NEVER`, `never\n`, a no-break space around it, and every other spelling Python's `str.strip().lower()`
  reads as `never` (or `own_clone`) are refused. The SQL helper `ai_disclosure_norm` lists the stripped characters
  explicitly, and `tests/test_ai_disclosure_lock_migration.py` and `tests/security/test_sec_ai_disclosure_lock.py` check
  it against the reader over every Unicode code point. A value the reader reads as a conservative word (a typo, a number,
  a list) is not lowering and is not refused.
* A write that leaves the stored value as it is passes: editing the language of a channel that already has `never`
  (the Voice, Cast and Schedule pages write the whole blob back) still works, and moving a key to a value that raises the
  label (`always`, `real_person`) or removing it always works. A page that was loaded before a platform administrator
  moved a key off `never` and then writes the old blob back is refused (it would set `never` again); reload and retry.
* The refusal is SQLSTATE `42501`, message prefix `ai_disclosure_lock:`, hint `ai_disclosure_lock`. The Channels page words
  it in the person's language.

Where it is enforced, and every writer of `agent_config`:

| Writer | How the lock covers it |
| :-- | :-- |
| `UPDATE channels` from the browser (PostgREST: the Channels, Voice, Cast, Schedule, Studio pages) | `channels_config_guard()` trigger (0086; 0114 replaces the function body the trigger calls and leaves the trigger itself alone): runs as the caller, refuses the write unless `is_platform_admin()` |
| `INSERT` into `channels` from the browser | INSERT is revoked from the browser roles (0086); the same trigger is the second wall |
| `create_channel(...)` (the wizard, the YouTube connect callback) | `SECURITY DEFINER`, so the trigger does not see the browser: 0114 repeats the check on `p_agent_config` (`trusted caller or is_platform_admin()`) |
| `set_channel_dna(...)` (0056) | `SECURITY DEFINER`, merges only `elevenlabs_voice_id` and `language`; it cannot set either key (pinned by a test) |
| `set_channel_credential`, `set_channel_status`, `channel_stamp_from_connection` (0086) | do not touch `agent_config` |
| `supabase_sync.mirror_channels` (the pipeline) | service role; writes only into an empty `channels` table, from the operator's own `channels.json`; passes the guard like every service write |
| `channels.json` (the operator's own file, read by the pipeline) | not a database write: only whoever holds the server can edit it, which is the platform side; the pipeline reads it, never writes it |
| 0001 / 0005 / 0018 backfills | run once as the database owner; touch no `agent_config` value of either key |
| The public API and MCP (`api_*`, `oauth_*`, 0031, 0042, 0093) | read `agent_config`; none writes it |

A test fails if a new migration writes `channels` or `agent_config` without being added to that list.

Nothing was rewritten: the live check before 0114 found no channel with either key set, so there is no backfill. A
channel that gets either value from the platform keeps it, and every use stays visible, as before: `main.py` logs a warning
("channel settings (...) are in effect for this video"), the recorded event carries `overrides: ["mode_never",
"voice_own_clone"]`, and the review note says that a person chose it (and, for `never`, that the content was not checked:
it does not say "nothing in this video needs the label").

The Channels page has an "AI-content label" card per channel with both settings. A platform administrator sees all three
words of each; everyone else sees `never` and `own_clone` locked, with the reason, and can move a setting away from them.
The ru and uz sentences of the card are machine drafts.

Rollback: `docs/sql/rollback_0114_ai_disclosure_admin_lock.sql` puts 0086's two function bodies back (the trigger is never dropped or
re-created, by 0114 or by the rollback) and drops the two helpers; it rewrites no row.

## The default voice is an assumption

`ai_disclosure_voice` defaults to `generic`, i.e. "the narrator is not a real person's voice". The pipeline cannot hear
or classify a voice: a cloned or celebrity-sounding ElevenLabs voice picked from the account's list is **not detected**
and is not labelled unless the channel sets `real_person`. This is an owner decision (below), not a measurement: the default
stays `generic` and all three values stay available, but `own_clone` is a platform administrator's to set.

## Interaction with the visibility worker (PR #543, not touched here)

`modules/visibility_publish.py` in #543 rebuilds `status` for `videos.update(part="status")` from a fresh
`videos.list(part=status)` read through `writable_status`, whose `WRITABLE_STATUS` already contains
`containsSyntheticMedia`. So a video uploaded with the flag keeps it when that worker flips privacy, **provided
`videos.list` returns the field for a video where it is true**. `part="status"` replaces the part: if the read ever
omitted a true flag, the update would reset it. This is not verified against the live API (see below); the worker's
own read-back could be extended to refuse when the flag the database recorded as sent is missing from the read.

## The pre-upload checks (Instagram and TikTok)

`modules/social_probe.py` reads the master (ffprobe when installed, else `ffmpeg -i`, plus a header-only walk of the
MP4 boxes for where `moov` sits) before anything is staged or sent. Duration, size and aspect stay in
`social_publish.check_format`.

| Reason word | Instagram Reels | TikTok | Source |
| :-- | :-- | :-- | :-- |
| `bad_codec` | picture H.264 or HEVC | H.264, HEVC, VP8 or VP9 | Instagram Reels `video_url` requirements; TikTok media transfer guide ("H.264 preferred ... H.265, VP8 and VP9 also supported") |
| `bad_audio` | AAC when there is audio (a silent Reel is allowed) | not checked | Instagram: "Audio: AAC"; TikTok's page names no audio codec |
| `bad_framerate` | 23 to 60 fps | 23 to 60 fps | both pages |
| `too_wide` | at most 1920 px wide | - | Instagram: "1920 pixels maximum width" |
| `bad_resolution` | - | both sides 360 to 4096 px | TikTok: "Minimum of 360 pixels for both height and width ... Maximum of 4096" |
| `not_faststart` | `moov` before the media data | not checked | Instagram: "moov atom at the front"; TikTok's page says nothing and sends the file in chunks |
| `unreadable_video` | facts could not be read | same | refused, never passed on a guess |

A refusal is `status = refused` with the word and a plain sentence in en / ru / uz; nothing is re-encoded or remuxed
(an approval binds to the exact cut's hash). Not checked, although the Instagram page lists them: edit lists, closed
GOP, 4:2:0 chroma, 25 Mbps bitrate, 48 kHz audio sample rate.

### Which masters have `moov` first

An earlier version of this page said the compositor did not write `moov` first and that every Instagram post would be
refused as `not_faststart`. That was out of date the day it was written: the same change (#555, 2026-10-20) added
`-movflags +faststart` to the compositor. Measured on the code, with the ffmpeg that ships with imageio-ffmpeg (box
order of the output file; `tests/test_master_faststart.py`, `tests/test_master_faststart_paths.py`):

| Writer of the master (`final_video.mp4`) | When it runs | `moov` first? |
| :-- | :-- | :-- |
| `modules/compositor.py`, moviepy `write_videofile` | the default (`CHRONOS_RENDER_BACKEND` empty) and the fallback when another backend fails | yes, since #555 (without `ffmpeg_params` moviepy writes `ftyp free mdat moov`; with it `ftyp moov free mdat`) |
| `render_dispatch._render_ffmpeg` -> `render_backend.render(spec, faststart=True)` | `CHRONOS_RENDER_BACKEND=ffmpeg` | yes, from this change (before: `ftyp free mdat moov`) |
| `scene_render.assemble` | `CHRONOS_SCENE_RENDER` on, and every scene repair or regeneration re-assembly | yes, from this change (before: `ftyp free mdat moov`) |
| `shorts.py` (the Short's two encodes) | Shorts on | yes, since #555 |

The flag is ffmpeg's standard `-movflags +faststart`, an output option: the video and audio packets are the ones the
encode wrote (the tests compare their checksums with and without it) and the file has the same size; the mov muxer
only moves the index to the front when it closes the file. Nothing is re-encoded or remuxed afterwards. An editor
export shares `render_backend.render` but does not ask for the flag, so its command is unchanged. The cut's sha256 is
taken after the render, so a new master is hashed as it ships.

Still refused as `not_faststart`: a master rendered before #555 (or, until this change, by the ffmpeg or scene
backend). Nothing remuxes an existing video in place, because an approval binds to the exact cut's hash. Re-render it,
or accept the refusal.

## TikTok: unaudited app

TikTok answers HTTP 403 `unaudited_client_can_only_post_to_private_accounts` on `/video/init/` when an app that has
not passed its audit posts for an account that is not private. It is now the closed reason word `tiktok_unaudited`
(a failure, never retried; the detail names the fix), with a sentence in en / ru / uz telling the person to make the
TikTok account private until the app is audited. The post is still requested as `SELF_ONLY`.

## Vendor watermarks and provenance (what we keep)

Our letters to the model makers (sent 2026-11-11) say: "We keep vendor attribution and watermarks/C2PA". The rule
(owner decision, 2026-11-12) is:

* **Required mark.** If a maker's terms or docs require its watermark, it stays on. None of the adapters below has
  such a clause. Vidu's and BytePlus's terms forbid removing an AI-content sign but do not require the visible mark.
* **Optional mark.** The vendor's default is used. A mark that is on by default is never sent off. A mark that is off
  by default stays off (it is not sent).
* **Invisible provenance** (C2PA, metadata labels, SynthID) is always kept. Nothing that replaces a maker's label or
  mark is ever sent (`meta_data`, `wm_url`), and every vendor file is stored byte for byte.

There is no setting, constant or argument that switches a vendor watermark. `tests/test_vendor_watermarks.py` checks
what every registry model's probe request sends against the table below. It also checks that no code strips
provenance and that storage keeps the bytes. Vendor pages were read 2026-11-11.

| Vendor (adapter) | Mark required? | Vendor default | What we send / store | Source |
| :-- | :-- | :-- | :-- | :-- |
| Alibaba HappyHorse (`video.happyhorse`) | No. Product Terms §4.48.1(h)(ii): label "if required under applicable laws" | on ("Happy Horse", lower right) | `watermark: true` (the default; was `false` before 2026-11-11) | [t2v](https://www.alibabacloud.com/help/en/model-studio/happyhorse-text-to-video-api-reference), [i2v](https://www.alibabacloud.com/help/en/model-studio/happyhorse-image-to-video-api-reference) |
| Alibaba Qwen-Image (`image.dashscope`) | No | off | not sent (was `false`) | [reference](https://www.alibabacloud.com/help/en/model-studio/qwen-image-generation-and-editing-api-reference) |
| Alibaba Z-Image (`image.dashscope`) | No | no such field | nothing | [reference](https://www.alibabacloud.com/help/en/model-studio/z-image-api-reference) |
| Alibaba Wan 2.7 / 3.0 (`video.wan`) | No | off ("AI Generated") | not sent | [t2v](https://www.alibabacloud.com/help/en/model-studio/text-to-video-api-reference), [i2v](https://www.alibabacloud.com/help/en/model-studio/image-to-video-general-api-reference), [3.0](https://www.alibabacloud.com/help/en/model-studio/wan3-video-generation-api-reference) |
| Vidu (`video.vidu`) | Visible mark: no. Terms of Use clause 4: "must not remove, falsify, cover the sign that can distinguish those output generated by using deep synthesis technology" | visible mark off ("no watermark is added by default"); Vidu's metadata label on | stores the default `url` with its metadata label; `meta_data` and `wm_url` are never sent | [task detail](https://platform.vidu.com/docs/api-reference/task-management/task-detail), [watermark fields](https://platform.vidu.com/docs/api-reference/video-models/vidu-q3/reference-to-video), [terms](https://platform.vidu.com/docs/terms-and-policies/terms-of-use) |
| Kling (`video.kling`) | No clause found | off (`watermark_info` adds a second, marked copy) | not sent; stores the default `url` | [t2v](https://kling.ai/document-api/api/video/3-0-omni/text-to-video/legacy), [i2v](https://kling.ai/document-api/api/video/3-0-omni/image-to-video/legacy) |
| BytePlus Seedance 1.x / 2.x (`video.seedance`, `video.seedance2`) | No. AUP: identifiers must not be removed | off ("AI Generated") | not sent | [video API](https://docs.byteplus.com/en/docs/ModelArk/1520757) |
| Kling 4.0 Omni edit (`video.kling_omni`, Character Studio, 0137) | No clause found | off (`options.watermark_info` would add a marked copy) | not sent; stores the default `url` byte for byte | [omni-video](https://kling.ai/document-api/api/video/4-0/omni-video) |
| BytePlus Seedance 2.5 edit (`video.seedance2_edit`, Character Studio, 0137) | No. AUP: identifiers must not be removed | off ("AI Generated") | not sent; the result is stored byte for byte (no re-mux of the source's sound) | [Seedance 2.5](https://docs.byteplus.com/en/docs/ModelArk/2607688) |
| BytePlus Seedream (`image.seedream`) | No. AUP as above | on ("AI-generated", lower right) | `watermark: true` (the default) | [image API](https://docs.byteplus.com/en/docs/ModelArk/image-generation-api) |
| Meta Muse Image (`image.meta`, registry `grounded-image-1.0`, dark; read 2026-11-12) | No visible-mark clause. AUP: never "remove, alter, obscure, or otherwise tamper with any watermark, label, metadata, or other provenance signal", never distribute outputs "without preserving" what Meta applied, never claim outputs are human-generated | not documented: the docs do not say whether a watermark or C2PA is applied | nothing to send (no watermark field exists on the call we use); the inline base64 picture is decoded and stored byte for byte, whatever Meta put in it | [AUP](https://dev.meta.ai/legal/acceptable-use-policy), [image generation](https://dev.meta.ai/docs/image-generation) |
| Google Gemini Omni, Nano Banana | No visible mark | invisible SynthID, always on | nothing to send; bytes stored as returned | registry `terms_notes` |
| Google Lyria 3.5 (`audio.google_lyria`, synced dark after 0228; read 2026-11-27) | No visible or audible mark. "All generated audio includes a SynthID audio watermark", no opt-out | inaudible SynthID, always on | nothing to send; the inline base64 MP3 is decoded and stored byte for byte; the library row records `synthid: true` (the adapter's `output_provenance`) | [music generation](https://aistudio.google.com/docs/music-generation), docs/research/lyria-3-5.md |
| MiniMax, Pika, LTX, xAI, Krea, Recraft, Runway, OpenAI, ElevenLabs (re-read 2026-11-11) | No | no watermark switch on the endpoints we call | nothing to send; bytes stored as returned | registry `api_documented` |
| BFL FLUX, Ideogram, Luma, Veo, Sonilo, AssemblyAI (not re-read) | none known (BFL: never strip Content Credentials; Recraft: never remove its watermarks or metadata; Sonilo: "an inaudible provenance watermark") | none known | nothing sent; bytes stored as returned | registry `api_documented` / `terms_notes` |

**Storage keeps the bytes.** Every adapter writes the vendor's file exactly as it arrived. A download is streamed to
disk, and an inline answer is base64-decoded, never re-encoded. `media_library.store_generated` then copies the file
to `media/<aa>/<uuid>/original` byte for byte. So a C2PA manifest, XMP, a `uuid` box, a metadata label or a visible
mark survives exactly as the vendor made it.

**Re-encodes we cannot avoid.** These make new files from a vendor file. A re-encode cannot keep a signed C2PA
manifest valid, so the new file carries none:

* the library's `thumb.jpg` and the 480p `proxy.mp4`, made next to the untouched original;
* an editor export (stored as `render`) and the pipeline's composite video. Both are new works, and the platforms'
  AI label (above) is what discloses them;
* the JPEG display copy of a HEIC upload: uploads only, never a vendor file;
* the public site's model samples (`tools/export_showcase.py`): each clip is re-encoded to four web copies
  (clip.mp4 / clip.webm at 1280 and 640 wide) and its first frame re-saved as two WebP posters. What survives is
  only the source's format-level container tags, copied as they are into every clip (MiniMax's signed TC260 `AIGC`
  label among them; `-movflags use_metadata_tags` so the MP4s keep it too). What does not: a C2PA manifest (a
  re-encode cannot keep it valid, so none is written), and anything in the posters (Pillow re-saves them with no
  EXIF, XMP or C2PA). The copied TC260 signature was made over the maker's file, so it cannot verify against the
  re-encoded picture: the label still says who made it, but it is no longer a signature over these bytes.

**Open owner decision (the site's samples).** (a) The posters carry no maker label at all. (b) Whether the Runway
and Ideogram sources of the other samples carry C2PA is not verified (no manifest was read); if they do, the
site's copies have lost it. (c) Whether a maker's signed label is acceptable on a re-encode whose signature no
longer verifies, or should be shown otherwise. Until the owner decides, the samples stay as they are and the label
is kept, never stripped (decision 2026-11-12 above).

## NOT verified (no real platform call was made)

* That YouTube accepts `status.containsSyntheticMedia: true` on `videos.insert` for this app, shows the label, and
  returns it on `videos.list(part=status)` (needed for #543's `writable_status`).
* That Instagram accepts `is_ai_generated` on a Reels container, and TikTok `is_aigc` on Direct Post, for these apps.
* That a master with `moov` at the end is actually rejected by Instagram (the page says it must be at the front), and
  that one with `moov` first is accepted: no Reel was posted. The tests read the box order of real files and the same
  `social_probe` check the worker runs; they do not call Instagram.
* The exact wording of the official pages beyond the quotes above (they were read through a page fetch on
  2026-10-19; the YouTube page is stated to be non-exhaustive).
* The Russian and Uzbek disclosure lines and the new panel sentences are machine drafts.
* That `videos.manifest` is populated for videos cross-posted today (it is written from migration 0013 on).

## Decisions for the owner

1. The default wording of the disclosure line (table above), and who reads the ru / uz lines.
2. Generic TTS narration: unlabelled by `auto` (the page is silent). Set `ai_disclosure: always` per channel, or tell
   me to make narration by a synthetic voice a label row.
3. ~~Should `ai_disclosure: never` be an admin-only key?~~ **Decided 2026-10-20: yes, a platform administrator's** (migration
   0114; an organization-admin lock was rejected because every customer is the admin of their own organization).
   A fully animated channel that wants `never` asks the platform team.
4. A fully animated / cartoon channel: set `never` per channel, or record a "non-photoreal style" setting that `auto`
   can honour (the page's "not realistic" exemption).
5. Instagram refusal for `not_faststart`: kept. It now only fires for a master that was rendered before the writers
   above put `moov` first (see "Which masters have `moov` first"). Instagram has no private mode, so the owner's tick
   remains the only safety there: a master that Instagram can take is a master that can go public once ticked.
6. ~~The default voice `generic` is an assumption.~~ **Decided 2026-10-20: the default stays `generic` and all three values
   stay available.** `own_clone` (which does not change the label, but is recorded as "a person chose this") is a platform administrator's to set; `real_person` is open to
   every editor of the channel. The pipeline still cannot hear a voice: a cloned or celebrity voice picked from the account's
   list is not detected unless the channel says `real_person`.
7. `AAC` on TikTok and `moov` first on TikTok are not enforced (the official page is silent). Say so if you want them
   enforced anyway.
