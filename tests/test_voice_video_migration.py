"""supabase/migrations/0284_voice_video.sql — "voice to video" taught to the database (our own engine, transcription by ElevenLabs
Scribe), and kept OFF sale: no price, terms-gated until the owner's written ElevenLabs OEM answer, never on the API or MCP.

SQL does not run in this suite (tests/security/test_sec_voice_video.py does that, against a real Postgres). These pin what
must not change by accident:

* every function 0284 replaces is the LIVE body on main (the newest migration that wrote it, with every later in-place hunk: 0259's
  and 0260's segment checks in creative_params_problem) plus exactly the hunks listed here: undo them and the rest is the live text
  byte for byte, so applying 0284 reverts nothing that 0188, 0192, 0208, 0218, 0224, 0228, 0259 or 0260 wrote;
* the drift guards accept only those live bodies or 0284's own, by 0230's fingerprint (comments cut, white space folded), and the
  end state and the rollback carry the hashes recomputed from the files;
* the rollback puts every live body back byte for byte and refuses to run over anything else;
* api_creative_models is NOT replaced: the developer API and the MCP Studio tools never learn the capability from this file;
* the closed lists the hunks extend are the same everywhere (SQL, Python, TypeScript, the engine).
"""

import hashlib
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MIG = ROOT / "supabase" / "migrations"
NEW_PATH = MIG / "0284_voice_video.sql"
ROLLBACK_PATH = ROOT / "docs" / "sql" / "rollback_0284_voice_video.sql"

#: Where each replaced function's live body was last written in full: the newest migration that defines it.
PREVIOUS = {
    "model_registry_guard": "0100_video_ai_ops.sql",
    "sellable_models": "0192_adult_attestation.sql",
    "creative_capability_supported": "0100_video_ai_ops.sql",
    "creative_params_problem": "0228_music_per_request_price.sql",
    "creative_source_problem": "0100_video_ai_ops.sql",
    "creative_price": "0265_preview_price_by_image_size.sql",
}
#: Migrations that edit a replaced body IN PLACE (pg_get_functiondef + replace at a marker) after the file above wrote it:
#: (function, file, marker the insert goes in front of). Their inserts are part of the live body 0284 is written on.
IN_PLACE = (
    ("creative_params_problem", "0259_video_edit_source_range.sql",
     "  if exists (select 1 from jsonb_object_keys(p_params) j(x) where j.x <> all (known)) then"),
    ("creative_params_problem", "0260_video_edit_origin.sql", "  if p_params ? 'source_range_ms' then"),
)
#: The two capability CHECKs, md5 of pg_get_constraintdef: (table, 0228's, 0284's). 0228's read from a database built from main.
CONSTRAINTS = {
    "model_registry_capabilities_check": ("model_registry", "54d91a2689e3189a4c9f7abb0d7787b4", "75e27267b9c0c2b59d6cf2c4990ceb57"),
    "model_probe_runs_capability_check": ("model_probe_runs", "ae30774b657273fc15fd16bd58431f33", "3478a7f59422e6ca58b4e312d05ad0fd"),
}
#: The body texts built with execute replace(...): their backslashes are written as a placeholder in the file.
BACKSLASH = {"0228_music_per_request_price.sql": "@@0228_BACKSLASH@@", "0265_preview_price_by_image_size.sql": "@@0265_BACKSLASH@@", "0284_voice_video.sql": "@@0284_BACKSLASH@@",
             "rollback_0284_voice_video.sql": "@@0284_BACKSLASH@@"}

LOOKS = ("dusk", "midnight", "golden", "neon", "paper")
LOOK_LIST = "'dusk', 'midnight', 'golden', 'neon', 'paper'"

_AUDIO_SOURCE = """  if p_capability = 'voice_explainer' then
    -- 0284: the person's own narration. An AUDIO file of THIS organization, live, a type the engine reads, of a measured
    -- length of at most ten minutes (one render holds the whole video; the model's own, possibly shorter, limit is
    -- creative_price's), small enough to copy to the worker. Another organization's file reads exactly like a missing one.
    select * into a from public.media_assets
     where id = (p_params ->> 'source_asset_id')::uuid
       and org_id = p_org
       and deleted_at is null and purged_at is null;
    if not found then
      return 'source_asset_id names no recording in this organization''s library';
    end if;
    if a.kind <> 'audio' then
      return 'a voice video starts from an audio recording: pick an audio file (MP3, M4A, WAV, OGG, FLAC, AAC or WebM)';
    end if;
    if a.mime not in ('audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/flac', 'audio/aac', 'audio/webm') then
      return 'this audio type cannot be used here; use MP3, M4A, WAV, OGG, FLAC, AAC or WebM';
    end if;
    if a.duration_s is null or a.duration_s <= 0 then
      return 'the length of this recording is not known, so it cannot be priced; upload it again';
    end if;
    if a.duration_s > 600 then
      return 'a voice video takes recordings of up to 10 minutes; trim this one first';
    end if;
    if a.bytes > 209715200 then
      return 'this recording is larger than 200 MB; use a smaller copy';
    end if;
    return null;
  end if;

"""

#: (old, new) per function: ``old`` occurs once in the live body, ``new`` once in 0284's, and nothing else differs.
HUNKS = {
    "model_registry_guard": [(
        "      or new.spec -> 'aspect_ratios_by_capability' -> 'video_reframe' is distinct from old.spec -> "
        "'aspect_ratios_by_capability' -> 'video_reframe') then\n",
        "      or new.spec -> 'aspect_ratios_by_capability' -> 'video_reframe' is distinct from old.spec -> "
        "'aspect_ratios_by_capability' -> 'video_reframe'\n"
        "      -- 0284: the looks a model draws a voice video in.\n"
        "      or new.spec -> 'explainer_looks' is distinct from old.spec -> 'explainer_looks') then\n",
    )],
    "sellable_models": [
        ("                              'expand', 'relight', 'erase', 'video_edit', 'video_reframe', 'video_remove_bg') then\n",
         "                              'expand', 'relight', 'erase', 'video_edit', 'video_reframe', 'video_remove_bg',\n"
         "                              'voice_explainer') then\n"),
        ("             'relight_looks', m.spec -> 'relight_looks',\n",
         "             'relight_looks', m.spec -> 'relight_looks',\n"
         "             -- 0284: the looks a voice video is drawn in, so the Studio offers only those.\n"
         "             'explainer_looks', m.spec -> 'explainer_looks',\n"),
    ],
    "creative_capability_supported": [(
        "                          'video_edit', 'video_reframe', 'video_remove_bg')\n",
        "                          'video_edit', 'video_reframe', 'video_remove_bg',\n"
        "                          'voice_explainer')\n",
    )],
    "creative_params_problem": [
        ("  told     boolean := p_capability = 'describe';\n",
         "  told     boolean := p_capability = 'describe';\n"
         "  -- 0284: a voice video. The person's own narration is the whole input and the look the only choice.\n"
         "  narrated boolean := p_capability = 'voice_explainer';\n"),
        ("                                       'video_edit', 'video_reframe', 'video_remove_bg');\n"
         "  -- The output keeps the source's shape",
         "                                       'video_edit', 'video_reframe', 'video_remove_bg',\n"
         "                                       'voice_explainer');\n"
         "  -- The output keeps the source's shape"),
        ("                                           'video_reframe', 'video_remove_bg');\n",
         "                                           'video_reframe', 'video_remove_bg', 'voice_explainer');\n"),
        ("  if (p_capability = 'remove_bg' or voiced or filmed or told or unworded) and p_params ? 'prompt' then\n",
         "  if (p_capability = 'remove_bg' or voiced or filmed or told or unworded or narrated) and p_params ? 'prompt' then\n"),
        ("    if reshaped or grown or reframed or voiced or told then\n      return format('negative_prompt",
         "    if reshaped or grown or reframed or voiced or told or narrated then\n      return format('negative_prompt"),
        ("    if voiced or told then\n      return format('aspect_ratio does not apply to %s', p_capability);",
         "    if voiced or told or narrated then\n      return format('aspect_ratio does not apply to %s', p_capability);"),
        ("    if reshaped or grown or reframed or voiced or told then\n      return format('resolution",
         "    if reshaped or grown or reframed or voiced or told or narrated then\n      return format('resolution"),
        ("    if reshaped or grown or reframed or voiced or told then\n      return format('seed",
         "    if reshaped or grown or reframed or voiced or told or narrated then\n      return format('seed"),
        ("       or (p_params ->> 'source_asset_id') !~ uuid_re then\n      if voiced then\n",
         "       or (p_params ->> 'source_asset_id') !~ uuid_re then\n"
         "      if narrated then\n"
         "        return 'source_asset_id (the id of an audio recording in the media library) is required for voice_explainer';\n"
         "      end if;\n"
         "      if voiced then\n"),
        ("  if p_params ? 'look' then\n    -- relight (0099)",
         "  if narrated then\n"
         "    -- 0284: a voice video is drawn in one look of the closed list: required, and never filled in here. The Studio\n"
         "    -- sends the chip the person sees pressed. The model must list it too (creative_price).\n"
         "    if jsonb_typeof(p_params -> 'look') is distinct from 'string'\n"
         f"       or (p_params ->> 'look') not in ({LOOK_LIST}) then\n"
         "      return 'look (one of dusk, midnight, golden, neon, paper) is required for voice_explainer';\n"
         "    end if;\n"
         "  elsif p_params ? 'look' then\n    -- relight (0099)"),
    ],
    "creative_source_problem": [(
        "  if p_capability in ('voice_change', 'dub', 'captions') then\n    -- 0050's recording check, unchanged.\n",
        _AUDIO_SOURCE + "  if p_capability in ('voice_change', 'dub', 'captions') then\n    -- 0050's recording check, unchanged.\n",
    )],
    "creative_price": [
        ("      format('%s does not reframe a video to %s', mdl, p_params ->> 'aspect_ratio'));\n  end if;\n",
         "      format('%s does not reframe a video to %s', mdl, p_params ->> 'aspect_ratio'));\n  end if;\n"
         "  -- 0284: nor a look of a voice video that the model was not proven (and listed) for.\n"
         "  if cap = 'voice_explainer'\n"
         "     and not coalesce(jsonb_typeof(m_spec -> 'explainer_looks') = 'array'\n"
         "                      and (m_spec -> 'explainer_looks') @> jsonb_build_array(p_params ->> 'look'), false) then\n"
         "    perform public.creative_refuse('invalid_params',\n"
         "      format('%s does not draw the %s look', mdl, p_params ->> 'look'));\n"
         "  end if;\n"),
        ("  if cap in ('voice_change', 'dub', 'video_upscale', 'captions', 'video_edit', 'video_reframe', 'video_remove_bg') then\n",
         "  if cap in ('voice_change', 'dub', 'video_upscale', 'captions', 'video_edit', 'video_reframe', 'video_remove_bg',\n"
         "             'voice_explainer') then\n"),
        ("        format('this model takes videos of up to %s seconds; trim this one first', longest));\n    end if;\n  end if;\n",
         "        format('this model takes videos of up to %s seconds; trim this one first', longest));\n    end if;\n  end if;\n"
         "  if cap = 'voice_explainer' then\n"
         "    -- 0284: the model's own longest recording (limits.max_source_seconds), the video ops' rule: a model that states\n"
         "    -- none is not sold a length its render may refuse after the hold.\n"
         "    longest := case when jsonb_typeof(m_spec -> 'limits' -> 'max_source_seconds') = 'number'\n"
         "                    then (m_spec -> 'limits' ->> 'max_source_seconds')::numeric end;\n"
         "    if longest is null or longest <= 0 then\n"
         "      perform public.creative_refuse('model_not_sellable',\n"
         "        format('%s does not state the longest recording it takes', mdl));\n"
         "    end if;\n"
         "    if qty > longest then\n"
         "      perform public.creative_refuse('source_unavailable',\n"
         "        format('this model makes videos from recordings of up to %s seconds; trim this one first', longest));\n"
         "    end if;\n"
         "  end if;\n"),
    ],
}


def _unplaceholder(text, name):
    ph = BACKSLASH.get(name)
    return text.replace(ph, chr(92)) if ph else text


def bodies(text, filename=""):
    """Every `create or replace function public.<name>(... $$;` block, the ones built as text by execute replace(...) included, with
    their backslash placeholders put back."""
    text = _unplaceholder(text, filename)
    return {m.group(1): m.group(0) for m in re.finditer(r"(?m)^(?:  execute replace\(\$cp\d+\$)?create or replace function "
                                                         r"public\.(\w+)\(.*?^\$\$", text, re.S)}


def body(fn):
    return fn[fn.index("as $$") + 5: fn.rindex("$$")]


def folded(src):
    """The fingerprint of 0208 / 0228: every run of white space read as one space."""
    return hashlib.md5(re.sub(r"[ \t\n\r\v\f]+", " ", src).encode()).hexdigest()


def fingerprint(src):
    """0230's fingerprint, the one 0284's guards, end state and rollback use: every `--` comment cut to the end of its line, then
    every run of white space folded (Postgres: regexp_replace(regexp_replace(prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '',
    'g'), '[[:space:]]+', ' ', 'g'))."""
    return folded(re.sub(r"--[^\n\r]*", "", src))


def previous_blocks():
    return {name: bodies((MIG / src).read_text(encoding="utf-8"), src)[name] for name, src in PREVIOUS.items()}


def previous_bodies():
    """The live body of each function on main: the file in PREVIOUS, then every IN_PLACE insert in order."""
    out = {name: body(blk) for name, blk in previous_blocks().items()}
    for name, src, marker in IN_PLACE:
        insert = (MIG / src).read_text(encoding="utf-8").split("$insert$")[1]
        assert out[name].count(marker) == 1, (name, src)
        out[name] = out[name].replace(marker, insert + marker)
    return out


def previous(name):
    return previous_bodies()[name]


def apply_hunks(name, text):
    for old, new in HUNKS[name]:
        assert text.count(old) == 1, (name, old)
        text = text.replace(old, new)
    return text


def code_of(text):
    return "\n".join(line.split("--", 1)[0] for line in text.splitlines())


if NEW_PATH.exists():
    NEW_TEXT = NEW_PATH.read_text(encoding="utf-8")
    NEW = {n: body(b) for n, b in bodies(NEW_TEXT, NEW_PATH.name).items()}
    CODE = code_of(NEW_TEXT)
    ROLLBACK_TEXT = ROLLBACK_PATH.read_text(encoding="utf-8")
    LAB = (ROOT / "tests" / "security" / "sec_db.py").read_text(encoding="utf-8")


class BuiltOnTheLiveBodies(unittest.TestCase):
    def test_each_previous_body_is_the_newest_one_on_main(self):
        # A migration that replaces one of these after the file PREVIOUS names would make 0284 undo it. Every migration below 0284
        # counts: they are all applied before it.
        for name, src in PREVIOUS.items():
            newest = None
            for path in sorted(MIG.glob("*.sql")):
                if path.name < "0284" and name in bodies(path.read_text(encoding="utf-8"), path.name):
                    newest = path.name
            self.assertEqual(newest, src, name)

    def test_every_in_place_edit_of_a_replaced_body_is_counted(self):
        # 0259 and 0260 edit creative_params_problem through pg_get_functiondef: no `create or replace` names it there. Any other
        # migration below 0284 that reads one of these bodies to rewrite it must be listed in IN_PLACE, or 0284 would revert it.
        listed = {src for _, src, _ in IN_PLACE}
        for path in sorted(MIG.glob("*.sql")):
            if not "0228" < path.name < "0284":
                continue
            text = code_of(path.read_text(encoding="utf-8"))  # a Verify comment that reads a body edits nothing
            for name in PREVIOUS:
                if re.search(r"pg_get_functiondef\(\s*'public\.%s\(" % name, text):
                    self.assertIn(path.name, listed, (path.name, name))

    def test_it_replaces_exactly_these_functions_and_not_the_api_list(self):
        self.assertEqual(set(NEW), set(PREVIOUS))
        # api_creative_models (0162) is what the developer API and the MCP Studio tools list: 0284 leaves it alone, so neither
        # can ever offer the voice video (ElevenLabs stays off them under OEM Terms §2.B(a), and off sale until the OEM answer).
        self.assertNotIn("api_creative_models", NEW)
        self.assertNotIn("function public.api_creative_models", CODE)
        api = bodies((MIG / "0162_api_creative_models.sql").read_text(encoding="utf-8"))["api_creative_models"]
        self.assertNotIn("voice_explainer", api)

    def test_every_body_is_the_live_one_plus_exactly_the_listed_hunks(self):
        for name in PREVIOUS:
            new, old = NEW[name], previous(name)
            for o, n in HUNKS[name]:
                self.assertEqual(old.count(o), 1, (name, o))
                self.assertEqual(new.count(n), 1, (name, n))
            undone = new
            for o, n in HUNKS[name]:
                undone = undone.replace(n, o)
            self.assertEqual(undone, old, f"{name} differs from the live body beyond the listed hunks")
            self.assertEqual(apply_hunks(name, old), new, name)

    def test_the_headers_are_the_live_ones(self):
        # Signature, language, volatility, definer rights and search_path: what the live function was declared with.
        new_blocks = bodies(NEW_TEXT, NEW_PATH.name)
        for name, blk in previous_blocks().items():
            head = lambda b: b[b.index("create or replace function"):b.index("as $$")]
            self.assertEqual(head(new_blocks[name]), head(blk), name)

    def test_the_guards_every_later_body_keeps_are_still_there(self):
        price = NEW["creative_price"]
        for guard in ("model_is_available(mdl)", "not public.model_past_shutdown(r.spec)", "creative_operator_preview(p_org",
                      "does not offer the %s shape for %s", "is not sold at %s yet", "does not offer a %s-second clip for %s",
                      "public.credits_per_unit_now(rate.unit)",       # 0224: the dated price
                      "if cap = 'music' and m_spec -> 'pricing' ->> 'unit' = 'request' then"):  # 0228
            self.assertIn(guard, price)
        self.assertIn("public.model_is_available(m.id)", NEW["sellable_models"])
        self.assertIn("not public.model_past_shutdown(m.spec)", NEW["sellable_models"])
        self.assertIn("public.model_requires_adult(m.spec)", NEW["sellable_models"])           # 0192
        self.assertIn("m.spec ->> 'api_exposure' = 'web_mcp'", NEW["sellable_models"])          # 0188
        self.assertIn("if p_capability = 'captions' and p_surface <> 'web' then\n    return;", NEW["sellable_models"])
        self.assertIn("join public.credit_prices cp on cp.unit = m.credit_unit", NEW["sellable_models"])
        self.assertIn("and coalesce(m.spec ->> 'terms_gate', '') = ''", NEW["sellable_models"])
        params = NEW["creative_params_problem"]
        self.assertIn("'regions', 'region_feather', 'image_size'];", params)                    # 0208
        self.assertIn("^([0-9]{3,4}p|[24]k)$", params)
        self.assertIn("public.video_edit_valid_range(p_params->'source_range_ms')", params)     # 0259
        self.assertIn("editor_cut requires a saved project and clip for a segment edit", params)  # 0260
        self.assertIn("p_capability = 'music' and not p_params ? 'duration_s'", params)          # 0228


class TheRules(unittest.TestCase):
    def test_the_price_is_the_recordings_seconds_from_the_database(self):
        price = NEW["creative_price"]
        self.assertRegex(price, r"'video_remove_bg',\s+'voice_explainer'\) then\s+-- The file's measured length[^\n]*\n\s+qty := "
                                r"public\.creative_source_seconds\(p_org, p_params\)")
        # The look and the model's longest input are checked before the rate is read and before anything is held.
        look = price.index("does not draw the %s look")
        self.assertLess(price.index("into m_found, m_unit, m_ent, m_spec, m_avail"), look)
        self.assertLess(look, price.index("select * into rate from public.credit_prices where unit = m_unit;"))
        # And at the rate in force now (0224), never a cached figure.
        self.assertLess(price.index("select * into rate from public.credit_prices where unit = m_unit;"),
                        price.index("rate.credits_per_unit := public.credits_per_unit_now(rate.unit);"))
        self.assertIn("%s does not state the longest recording it takes", price)

    def test_the_params_take_a_recording_and_a_look_and_nothing_else(self):
        p = NEW["creative_params_problem"]
        self.assertIn("'look (one of dusk, midnight, golden, neon, paper) is required for voice_explainer'", p)
        self.assertIn("source_asset_id (the id of an audio recording in the media library) is required for voice_explainer", p)
        self.assertEqual(p.count("or told or narrated then"), 4)  # negative_prompt, aspect_ratio, resolution, seed
        # The voice video takes no new key: look and source_asset_id were already accepted (0099, 0046).
        self.assertIn("'target_resolution', 'end_asset_id', 'language', 'quality', 'audio', 'look',", p)

    def test_the_source_is_audio_of_this_organization_at_most_ten_minutes(self):
        s = NEW["creative_source_problem"]
        block = s[s.index("if p_capability = 'voice_explainer' then"):s.index("if p_capability in ('voice_change', 'dub', 'captions') then")]
        for needle in ("and org_id = p_org", "deleted_at is null and purged_at is null", "a.kind <> 'audio'",
                       "a.duration_s > 600", "a.bytes > 209715200", "a.duration_s is null or a.duration_s <= 0"):
            self.assertIn(needle, block)
        self.assertNotIn("'video/", block)

    def test_the_closed_look_list_is_the_same_everywhere(self):
        from modules import voice_explainer as ve
        from modules.capabilities.base import EXPLAINER_LOOKS

        self.assertEqual(ve.LOOKS, LOOKS)
        self.assertEqual(EXPLAINER_LOOKS, LOOKS)
        # The engine's own list (the LookId union; tests/test_voice_explainer.py pins it to ve.LOOKS) in the same order.
        types = (ROOT / "video-engine" / "src" / "explainer" / "types.ts").read_text(encoding="utf-8")
        union = re.search(r"export type LookId\s*=([^;]*);", types).group(1)
        self.assertEqual(tuple(re.findall(r'"([a-z]+)"', union)), LOOKS)
        ops = (ROOT / "command-center" / "lib" / "creative" / "operations.ts").read_text(encoding="utf-8")
        ts = re.search(r"EXPLAINER_LOOKS = \[([^\]]*)\]", ops).group(1)
        self.assertEqual(tuple(re.findall(r'"([a-z]+)"', ts)), LOOKS)
        self.assertIn(f"not in ({LOOK_LIST})", NEW["creative_params_problem"])

    def test_the_capability_is_in_every_closed_list_but_the_apis(self):
        for needle in ("'music',\n                                   'voice_explainer']::text[]",
                       "'music',\n                        'voice_explainer'));",
                       "between 1 and 20"):
            self.assertIn(needle, CODE)
        # The developer API's and the MCP Studio tools' list stays the database's (0162), without the capability: the voice video
        # is web Studio only, and not even that until the owner's written ElevenLabs OEM answer.
        ts = (ROOT / "command-center" / "lib" / "api" / "operations.ts").read_text(encoding="utf-8")
        api = re.search(r"API_CREATIVE_CAPABILITIES\s*=\s*\[([^\]]*)\]", ts).group(1)
        old = bodies((MIG / "0162_api_creative_models.sql").read_text(encoding="utf-8"))["api_creative_models"]
        sql = re.search(r"s\.capabilities && array\[([^\]]*)\]::text\[\]", old).group(1)
        self.assertEqual(sorted(re.findall(r'"([a-z_0-9]+)"', api)), sorted(re.findall(r"'([a-z_0-9]+)'", sql)))
        self.assertNotIn("voice_explainer", re.findall(r'"([a-z_0-9]+)"', api))

    def test_the_guard_reopens_the_proof_when_the_looks_change(self):
        g = NEW["model_registry_guard"]
        self.assertIn("new.spec -> 'explainer_looks' is distinct from old.spec -> 'explainer_looks'", g)
        self.assertIn("'explainer_looks', m.spec -> 'explainer_looks'", NEW["sellable_models"])


class AppliedSafely(unittest.TestCase):
    def test_the_drift_guards_name_the_live_and_own_hashes(self):
        first = NEW_TEXT.index("\ncreate or replace function")
        end_state = NEW_TEXT.index("The end state, asserted inside the transaction")
        for name in PREVIOUS:
            old_md5, new_md5 = fingerprint(previous(name)), fingerprint(NEW[name])
            # accepted before any body is replaced: the live body or this file's (a replay)
            self.assertIn(f"'{old_md5}', '{new_md5}'", NEW_TEXT[:first], name)
            # the header's read-only check names the live one, and the end state insists on this file's
            self.assertIn(f"= '{old_md5}' as", NEW_TEXT[:first], name)
            self.assertIn(f"if h is distinct from '{new_md5}' then", NEW_TEXT[end_state:], name)
            self.assertIn(f"'{new_md5}', '{old_md5}'", ROLLBACK_TEXT, name)
        # 0230's fingerprint: comments cut first, then white space folded.
        fp_sql = "md5(regexp_replace(regexp_replace(x.prosrc, '[-][-][^' || chr(10) || chr(13) || ']*', '', 'g'), '[[:space:]]+', ' ', 'g'))"
        self.assertEqual(NEW_TEXT.count(fp_sql), 2 * len(PREVIOUS))
        self.assertEqual(ROLLBACK_TEXT.count(fp_sql), len(PREVIOUS))
        self.assertIn("set local lock_timeout = '5s';", NEW_TEXT)
        for needle in ("APPLY AS ONE TRANSACTION", "WHAT TO VERIFY BEFORE YOU APPLY", "-- Verify", "LIVE ON APPLY",
                       "The end state, asserted inside the transaction"):
            self.assertIn(needle, NEW_TEXT)
        self.assertLess(NEW_TEXT.rindex("create or replace function"), end_state)

    def test_the_fingerprint_reads_a_commented_out_line_as_a_change(self):
        # Folding alone reads `x -- note\n y` and `x -- note y` (a line swallowed by the comment above it) as one body.
        self.assertNotEqual(fingerprint("a := 1; -- note\n  b := 2;\n"), fingerprint("a := 1; -- note  b := 2;\n"))
        self.assertEqual(folded("a := 1; -- note\n  b := 2;\n"), folded("a := 1; -- note  b := 2;\n"))
        # None of the bodies holds `--` inside a string literal, where the cut would also apply.
        for name in PREVIOUS:
            for text in (previous(name), NEW[name]):
                for line in text.splitlines():
                    if "--" in line:
                        self.assertEqual(line[:line.index("--")].count("'") % 2, 0, (name, line))

    def test_the_constraints_are_guarded_too(self):
        first = NEW_TEXT.index("alter table")
        self.assertIn("pg_get_constraintdef", NEW_TEXT[:first])
        for name, (_table, before, after) in CONSTRAINTS.items():
            self.assertIn(f"'{before}', '{after}'", NEW_TEXT[:first], name)
            self.assertIn(f"if h is distinct from '{after}' then", NEW_TEXT, name)
            self.assertIn(f"'{after}', '{before}'", ROLLBACK_TEXT, name)
        # 0228's lists, plus voice_explainer: music stays.
        self.assertIn("'music',\n                                   'voice_explainer']::text[]);", CODE)
        self.assertIn("'music',\n                        'voice_explainer'));", CODE)

    def test_additive_and_scoped(self):
        low = CODE.lower()
        for word in ("drop table", "drop column", "drop function", "delete from", "truncate", "create policy", "create table"):
            self.assertNotIn(word, low)
        self.assertNotRegex(low, r"\b(insert\s+into|update\s+public\.|upsert)")
        # Nothing goes on sale by applying the file: no model, no price, no availability.
        self.assertNotIn("credit_prices (", low)
        self.assertNotIn("availability =", low)
        for name, blk in bodies(NEW_TEXT, NEW_PATH.name).items():
            if "security definer" in blk[:blk.index("as $$")]:
                self.assertIn("set search_path = public, pg_temp", blk, name)

    def test_grants(self):
        for sig in ("public.creative_capability_supported(text)", "public.creative_params_problem(text, jsonb)",
                    "public.creative_source_problem(uuid, text, jsonb)", "public.creative_price(uuid, text, text, jsonb)"):
            self.assertIn(f"revoke all on function {sig} from public, anon, authenticated, service_role;", CODE)
            self.assertNotIn(f"grant execute on function {sig}", CODE)
        self.assertIn("revoke all on function public.sellable_models(text, text) from public, anon;\n"
                      "grant execute on function public.sellable_models(text, text) to authenticated, service_role;", CODE)
        self.assertIn("revoke all on function public.model_registry_guard() from public, anon, authenticated;", CODE)

    def test_the_rollback_restores_every_live_body_byte_for_byte(self):
        rb = {n: body(b) for n, b in bodies(ROLLBACK_TEXT, ROLLBACK_PATH.name).items()}
        self.assertEqual(set(rb), set(PREVIOUS))
        for name in PREVIOUS:
            self.assertEqual(rb[name], previous(name), name)
        self.assertIn("rollback 0284 found", ROLLBACK_TEXT)
        self.assertNotIn("drop function", ROLLBACK_TEXT.lower())
        self.assertEqual(len(re.findall(r"(?m)^begin;$", ROLLBACK_TEXT)), 1)
        self.assertEqual(len(re.findall(r"(?m)^commit;$", ROLLBACK_TEXT)), 1)
        # A row that lists the capability would break the narrowed CHECK: the rollback refuses while one exists.
        self.assertIn("'voice_explainer' = any (capabilities)", ROLLBACK_TEXT)
        # A job on its way would fail after its hold: the rollback also refuses while one has not finished, by every live status
        # of 0036's CHECK (a list that named only 'queued' and 'running' would let a rendering job through).
        self.assertIn("status in ('queued', 'planning', 'running', 'provider_pending', 'processing', 'rendering')", ROLLBACK_TEXT)

    def test_the_number_is_unique_and_the_lab_knows_the_chain(self):
        numbers = [p.name[:4] for p in MIG.glob("*.sql")]
        self.assertEqual(numbers.count("0284"), 1)
        for needle in ("def take_off_0284(", "def put_back_0284(", "def has_0284(", "MIGRATION_0284 =", "ROLLBACK_0284 =",
                       "def rollback_0284_if_on("):
            self.assertIn(needle, LAB)
        # 0228's rollback, 0192's and 0259's peel refuse (or would mangle) 0284's bodies: 0284 comes off first in each.
        for fn, nxt in (("take_off_0265", "def put_back_0265("), ("take_off_0192", "def put_back_0192("),
                        ("take_off_0259_params", "def take_off_0228(")):
            seg = LAB[LAB.index(f"def {fn}("):LAB.index(nxt)]
            self.assertIn("take_off_0284(conn)", seg, fn)
        rb = LAB[LAB.index("def rollback_0265_body("):LAB.index("def has_0265(")]
        self.assertIn("rollback_0284_if_on()", rb)

    def test_the_docs_describe_it(self):
        docs = (ROOT / "docs" / "MIGRATIONS.md").read_text(encoding="utf-8")
        self.assertIn("(0284)", docs)
        self.assertIn("rollback_0284_voice_video.sql", docs)
        explainer = (ROOT / "docs" / "VOICE_EXPLAINER.md").read_text(encoding="utf-8")
        self.assertIn("0284", explainer)
        self.assertNotIn("render_jobs` kind", explainer)
        # Not sold until the owner's written ElevenLabs OEM answer: the checklist starts there, and no price file ships.
        steps = explainer[explainer.index("### Opening it"):explainer.index("### Capacity")]
        order = ["written answer from ElevenLabs", "Build and deploy the worker image", "Measure one 600 s render's peak memory as uid 1000",
                 "Remotion licence", "Probe it on the worker", "credit price", "Set its availability"]
        self.assertEqual(sorted(order, key=steps.index), order)
        self.assertIn("CREATIVE_WORKER_CONCURRENCY", steps)
        self.assertFalse(list((ROOT / "docs" / "sql").glob("price_*voice_explainer*.sql")),
                         "no price file ships until the OEM answer: pricing is its own reviewed change")

if __name__ == "__main__":
    unittest.main()
