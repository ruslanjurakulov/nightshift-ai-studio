-- 0264_film_scene_dialogue.sql — a film scene's own sound and its spoken lines get a saved home: film_scenes.sound_role and
-- film_scenes.dialogue, written only through save_film (film_save_scenes), and quoted only where the film can keep them.
--
-- *** LIVE ON APPLY. *** It adds two nullable columns and one check constraint to film_scenes (every existing row reads null: the
-- default role), one nullable column (ref_snapshot) and one trigger (films_ref_snapshot) to films, seven internal helpers, and
-- replaces THREE functions that exist there: film_save_scenes (0239's body plus three marked hunks), film_price (0239's body plus three
-- marked hunks) and film_take_job (0198's body plus marked hunks). It writes no row and grants nothing.
--
-- ORDER: 0235 -> 0236 -> 0239 -> 0264. This file is written on 0239's film_price and film_save_scenes (PR #981, which carries 0235
-- (#970) and 0236 (#973); all three are live) and needs 0236's film_studio_settings.clip_sound_kept switch: it refuses to apply
-- without them. It was filed under the draft number 0241 (the Breach ids BR-0241-01/02 keep that number) and renumbered 0264 by the
-- coordinator; main's 0246-0261 touch neither body it replaces and apply before it.
--
-- EVIDENCE (the code, 2026-11-28).
--   * modules/film_timeline.py (0236's worker) gives every scene a sound role, dialogue / ambience / muted, and reads it from the
--     scene's sound_role; film_scenes had no such column, so every role was a default and no scene could be "dialogue" (the music
--     never ducked under in-clip speech, and a dialogue scene's clip was made without its lines).
--   * film_scenes has ONE visual_prompt (0166), which 0198's film_take_job sends to the key frame AND the clip. S1 (#969) therefore
--     refuses in-clip speech (command-center/lib/brain/logic.ts CLIP_PROMPT_SAVED = false): an image model told 'says: "..."' draws
--     the words.
--   * modules/film_orchestrator.without_unused_sound asks a single-price model that speaks for no sound outside a dialogue scene
--     (Atlas, 28 Nov), so with no dialogue scene possible a film could never carry in-clip speech at all.
-- DIAGNOSIS. The lines need a column of their own that reaches the clip prompt only, and the role a column the worker reads; the quote
--   must refuse what the film could not keep (BR-SG-01's rule, CLAUDE.md 4 and 6).
-- CHANGE.
--   film_scenes.sound_role   NEW text, null = the default (0236's rule: ambience when a take bought the priced sound, else muted).
--                            'dialogue' | 'ambience' | 'muted' (film_scenes_sound_check).
--   film_scenes.dialogue     NEW jsonb, null or a list of 1 to 6 lines {speaker, line, lang}, lang 'uz' | 'ru' | 'en'. Present exactly
--                            when sound_role = 'dialogue' (film_scenes_sound_check).
--                            lang is explicit per line, not the film's language: a film's language is its narration's and its
--                            captions' (0166 films.language), a character may speak another, and the line's language is what the
--                            clip prompt names and what S6's per-language probe (uz / ru / en) is measured against.
--   film_dialogue(jsonb, text)            NEW, the one parser (called by film_save_scenes): known keys only (an unknown key is never
--                                         echoed, 0218 F2); speaker and line are text, cleaned with 0166's film_clean_text (single
--                                         line) and REFUSED, not silently changed, when cleaning would change more than the outer
--                                         spaces (a line break, a control or invisible character, an unusual or repeated space); never
--                                         empty; no double quote (it would end the quoted line in the clip prompt: use « » or
--                                         single quotes); speaker at most 80 characters, line at most 300, at most 6 lines, and the
--                                         lines at most 1000 characters as the clip prompt writes them (film_dialogue_prompt).
--                                         Every check also reads the NFKC form (BR-0241-01: U+FF02 is a double quote after NFKC,
--                                         which tokenizers and vendor front ends apply); the text is stored as written. The speaker
--                                         is a name (BR-0241-02): letters, combining marks, digits, spaces, hyphens, the apostrophes
--                                         U+02BB U+02BC U+2019 and periods only, no colon and not the words "says in", so it can never
--                                         write the prompt's own '<speaker> says in <language>:' for a language no lang value says.
--                                         modules/film_orchestrator.line_problem applies the same rule before a take is sent.
--   film_dialogue_prompt(jsonb)           NEW, the lines as the clip prompt says them:  <speaker> says in <Uzbek|Russian|English>: "<line>"
--                                         joined by one space. modules/film_orchestrator.dialogue_prompt writes the same text (the lab
--                                         pins the two equal).
--   film_clip_prompt(text, jsonb)         NEW, a spoken scene's clip prompt: the visual prompt, a line break, then the lines.
--   film_sound_problem(text, jsonb, jsonb, text, text)  NEW, what film_price refuses about a scene's chosen role (below).
--   film_prompt_problem(films, text, text, jsonb, text, text, boolean, integer)  NEW, the prompt a take sends with its style guide
--                                         against the model's limit (film_price (3), below); null when it fits.
--   film_save_scenes         REPLACED on 0239's body (4115ba8800b1b1a702585267d27af17c; 0166's, then 0235's, then 0239's key-frame hunk) with three hunks, every line marked `-- 0264`:
--                            the two keys are known; sound_role and dialogue are parsed, and the merged scene is checked (lines only on a
--                            dialogue scene; a dialogue scene has lines; a dialogue scene is ONE shot, because its lines go into that
--                            shot's clip prompt and an extend would be made without them or speak them again); both columns are then
--                            written. Every refusal is creative_refuse('invalid_params', ...) with the fix in its sentence, as 0166's and 0239's are.
--   film_price               REPLACED on 0239's body (02016cc4a695a54c5693a5066247269b; 0218's, 0235's, 0236's, 0239's) with two hunks, every line marked `-- 0264`:
--                            (1) right after 0236's hunk, a scene whose sound_role is set gets film_sound_problem's refusal on each of its
--                            clip lines, carried exactly as a model problem is (priced false, total NULL), a model problem or 0236's
--                            refusal on the same scene named first:
--                              clip_sound_not_kept   a dialogue or ambience scene while film_studio_settings.clip_sound_kept is off
--                                                    (0236's word and switch: a worker that drops clip sound would drop the lines too)
--                              dialogue_needs_sound  a dialogue scene on a clip model that makes no sound (registry audio_out false),
--                                                    or on one that sells its sound apart (variants by audio / resolution_audio:
--                                                    kling-v3, seedance-1.5-pro) without the scene's sound option (clip_params.audio)
--                              ambience_not_kept     an ambience scene whose sound is not bought: a model that speaks is asked for no
--                                                    sound outside a spoken scene (Atlas, 28 Nov, S2 section 9.1 point 5), and a silent
--                                                    model has none, so the cut would refuse it as clip_without_sound after the spend
--                              sound_option_unused   a muted scene that buys the priced sound option (S2 section 9.1 point 2: never
--                                                    buy sound the film will not play)
--                              sound_option_not_offered  a scene with a sound role whose clip_params names audio (true or false) on a
--                                                    model whose sound is inside its one price: "remove the sound option; this
--                                                    model's sound is included in its price" (rule 6). A scene with no sound role
--                                                    gets creative_price's own "does not offer a choice of sound" (0224, not this file).
--                            A dialogue scene on a model that speaks inside one price (Veo, H3, LTX, Seedance 2.x ...) is priced
--                            exactly as today: nothing is added to its line, and the worker asks the vendor for the sound itself.
--                            (2) a dialogue scene's clip line asks creative_price about the prompt the worker will send (film_clip_prompt),
--                            so a prompt over the model's own limit (0218: spec.limits.max_prompt_chars, UTF-16 units) is
--                            prompt_too_long at the quote, before anything is held. The line's own params (what start_film copies into
--                            the take and the quote_id hashes) leave the prompt out exactly as before.
--                            (3) the review of live 0239, finding (a) (MEDIUM): the prompt the worker SENDS is the take's prompt plus
--                            the style guide CreativeWorker._style appends (creative_style.compose_prompt: the kit's look, each
--                            mentioned @character's description), and the worker refuses it over the model's limit ("longer than this
--                            model takes") after the film's hold; 0218 and 0239 named it as a residual. EVIDENCE: tests/security/
--                            test_sec_film_prompt_limit_0264.py, on 0239's film_price: a 3-picture kit described in 119 characters on a
--                            key-frame model with a 120-character limit was priced (49 credits) with the sent prompt 62 characters
--                            over; a described @character on a 160-character clip model priced with the clip 46 over; a spoken clip
--                            plus a character 27 over. DIAGNOSIS: the quote asked creative_price about the take's own prompt only.
--                            CHANGE: on a line creative_price priced, film_prompt_problem (NEW, below) composes the prompt the way the
--                            worker does, counts it in UTF-16 units against spec.limits.max_prompt_chars and refuses prompt_too_long
--                            with the characters to cut in the sentence ("shorten scene N's prompt or the style kit's description by
--                            K characters"). Key frame: the kit and the @characters, in the slots 0239 computes. Clip and extend: the
--                            @characters only (a clip's params carry no kit), in image_refs_max - 1 slots where i2v takes references.
--                            The worker's own check stays as the backstop (a kit edited after Start); nothing is ever truncated.
--                            BR-0264-C1 (Breach, MEDIUM): an @character with no description none of whose pictures the clip carries
--                            (no i2v model in the registry takes reference pictures) was priced and then refused by the worker
--                            ("has no description and this model cannot use its pictures") after the hold; 0239 refuses it at the
--                            key frame only. film_prompt_problem now refuses it style_needs_description on the clip and extend lines,
--                            on every model, whether or not the model states a prompt limit (tests/security/
--                            test_sec_breach_0264_style_clip.py).
--   Inherited, not replaced: save_film (0166: it passes the scenes to film_save_scenes), quote_film, start_film, quote_film_resume,
--   start_film_resume and film_resume_price (they re-price through film_price). film_take_job (0198) is replaced only for the
--   pictures and a spoken clip's recorded prompt (finding (b), below): it still sends the visual prompt alone, to the key frame and to the clip; the worker (modules/film_orchestrator.py, this pull request) adds the
--   lines to the CLIP prompt only, reading them through FilmRest.scenes, and asks a single-price model with a sound switch for sound
--   in a dialogue scene. The key frame never sees a line.
--   films.ref_snapshot, films_ref_snapshot, film_ref_snapshot and film_take_job (the review of live 0239, finding (b), MEDIUM).
--     EVIDENCE: tests/security/test_sec_film_ref_snapshot_0264.py, on 0198's film_take_job and 0239's worker: a character priced and
--     started with 1 picture and given a second after Start had both sent by the key-frame take (film_take_job read film_refs'
--     character pictures live); a style kit started with 3 pictures and given a fourth, and an @character started with 1 and given a
--     second, had the new picture sent by the worker (creative_job_style reads them live). save_character and save_style_kit are not
--     locked by a running film. DIAGNOSIS: the take read at take time what the quote counted at Start; 0239 only re-counted the film's
--     references against the model (its B5) and named the rest a residual. CHANGE: the pictures are snapshotted when the film moves
--     to 'queued' (start_film and start_film_resume, 0215, both take the hold and then queue the film in the same transaction, right
--     after film_price counted them): a BEFORE UPDATE OF status trigger writes films.ref_snapshot = film_ref_snapshot(film), so
--     neither start body is replaced. film_take_job (0198's body, marked hunks) sends a key frame the snapshot's references
--     (still asked to be live and at most 16, as before) and records them on the take, and hands the worker the style part as
--     'style_refs'; CreativeWorker._style keeps only those pictures (creative_style.restrict). A film queued before 0264 has no
--     snapshot and reads them live, as 0198 did: that fallback is the film's history, not a quality fallback. A snapshot that names
--     no list for the take's scene refuses the take input_missing (charged 0), never a key frame with fewer pictures.
--     A character is snapshotted with its name and description too (Lens M1, rule 4): the worker sends the description priced, not one
--     edited after Start, and a take whose @name no longer names the snapshotted character (renamed, or deleted and made again under
--     the same name: a new id) is refused by name with the remedy (the refused take stops the film; starting it again, or resuming it once it made something, re-prices and re-snapshots), never sent
--     without it. The style kit is snapshotted with its id and description too: a key frame sends the kit description that was priced,
--     never one lengthened after Start, and a kit deleted or replaced since is refused by name before the paid call (charged 0).
--     A spoken clip's take records the prompt with its lines (film_clip_prompt) as prompt_final (rule 5).
--     RESIDUAL (named, not closed): a picture or description saved in the instant between film_price and the queue UPDATE inside one
--     start_film (or start_film_resume) call lands in the snapshot unpriced. It fails closed: the worker's B5 count still refuses more
--     pictures than the model takes, and its prompt-limit check a guide over the limit, before the provider call. Closing it needs
--     row locks on the characters and the kit from film_price to the queue update (save_character and save_style_kit taking them too).
-- LIMITS, and where they come from (all counted in code points; the quote's prompt_too_long re-counts the composed prompt in UTF-16 units
--   against the chosen model). speaker 80 and line 300 are S1's own caps (command-center/lib/brain/logic.ts CAP.name, CAP.line), and 6
--   lines a scene is S1's (readScenario: dialogue.slice(0, 6)). 1000 for the lines as written into the prompt is half of 2000, the
--   smallest max_prompt_chars of any i2v model that makes sound (schemas/model_registry.json: Veo 3.1, Kling v3, Seedance, LTX, Grok
--   Imagine, Vidu, Gemini Omni at 2000; HappyHorse 2500; MiniMax H3 7000), so the lines alone never take more than half of the smallest
--   prompt a speaking model accepts; the scene's own visual prompt (0166: at most 2000) and the lines are then asked together.
-- WHAT A PERSON SEES. Nothing changes for a scene that sets neither key (both null). No browser writes either column directly: no API
--   role has a column privilege on them (members do not read them yet either: 0166 grants members a fixed column list, and no screen
--   shows the lines; a later pull request that adds the editor grants them on purpose).
-- OWNER STEP. None beyond 0236's: turn film_studio_settings.clip_sound_kept on only once a worker with modules/film_orchestrator.py and
--   modules/film_timeline.py from THIS pull request is deployed (0236's worker does not read the lines: a dialogue scene sold to it
--   would be made without them). Until then a dialogue or ambience scene is refused clip_sound_not_kept.
--   Deploy the worker (modules/film_orchestrator.py, creative_worker.py, creative_style.py) with this file: a worker without them
--   ignores film_take_job's style_refs and still sends the style pictures live (the key frame's own references come from the
--   snapshot either way).
-- OVERLAP. 0235, 0236 and 0239 each replace film_price in that order, and 0235 and 0239 film_save_scenes; this file is last. A file
--   that changes either body before this one merges means rebasing these hunks onto it: the drift guard, end state and rollback name
--   the base md5, and the lab's take_off_0239 takes 0264 off first. film_take_job is 0198's (no later file on main replaces it; an
--   earlier draft of 0239 did and dropped it): a pull request that replaces it too must be rebased onto this one, or this onto it.
-- NO BACKSLASH anywhere in this file (0219's header: the live apply path once rewrote backslash escapes in SQL text). White space is
--   folded with [[:space:]]+; film_price's one backslash (0218's clip-length pattern) is written @@0264_BACKSLASH@@ and put back with
--   chr(92) before the body is executed, so the body that reaches the database is byte for byte the one hashed below; a line break is
--   chr(10).
-- REPLACES (md5 of prosrc with every run of white space read as one space):
--   film_save_scenes   0239 4115ba8800b1b1a702585267d27af17c -> 0264 420d937da2cb58700bfafb4e76394a12
--   film_price         0239 02016cc4a695a54c5693a5066247269b -> 0264 0a290ff6a655cbd2a930257027926892
--   film_take_job      0198 8a28484a7992a4aa2195d78878f3b399 -> 0264 0ed3dd0349a56bb0cd585e53c3e3953a
--
-- WHAT TO VERIFY BEFORE YOU APPLY (read-only; the SQL editor on the live project). Expected: one row, all true.
--   select (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--            where oid = 'public.film_save_scenes(public.films, jsonb)'::regprocedure) = '4115ba8800b1b1a702585267d27af17c' as save_scenes_is_0239s,
--          (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--            where oid = 'public.film_price(public.films)'::regprocedure) = '02016cc4a695a54c5693a5066247269b' as film_price_is_0239s,
--          (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--            where oid = 'public.film_take_job(uuid, text)'::regprocedure) = '8a28484a7992a4aa2195d78878f3b399' as film_take_job_is_0198s,
--          (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'film_studio_settings'
--            and column_name = 'clip_sound_kept') = 1 as switch_exists,
--          (select datctype from pg_database where datname = current_database()) ~* '[.]utf-?8$' as ctype_reads_letters;
--   (live reads en_US.UTF-8. Under LC_CTYPE C the speaker class reads no letter outside ASCII as a letter, and the end-state block
--   refuses the apply; 0117's and 0202's [[:alpha:]] name checks share that class and refuse such names there too, fail closed.)
--
-- APPLY AS ONE TRANSACTION (SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1): `set local lock_timeout`
-- assumes it, and the last block asserts the end state. Idempotent: a replay finds this file's bodies and columns, and writes the same.
-- Rollback: docs/sql/rollback_0264_film_scene_dialogue.sql (owner-applied; refuses while any scene holds a sound role or lines unless
-- told to discard them; puts 0239's two bodies back byte for byte, drops the helpers, the constraint and the columns). Check that no
-- film segment is open (queued, running or paused) before using the discard flag: a running worker reads the lines it would delete.
--   select (select count(*) from public.film_segments where status in ('queued', 'running', 'draining'))
--        + (select count(*) from public.films where status in ('queued', 'running', 'draining', 'paused', 'assembling'));  -- expected 0
--   (a segment is queued, running or draining; a paused film keeps its lines for its resume).
-- Docs: docs/MIGRATIONS.md, "A film scene's own sound and its spoken lines (0264)".

set local lock_timeout = '5s';

do $$
declare
  h text;
begin
  if to_regclass('public.film_scenes') is null or to_regprocedure('public.film_clean_text(text, boolean)') is null
     or to_regprocedure('public.creative_refuse(text, text, text)') is null then
    raise exception '0264 needs 0166_films_core.sql: apply it first';
  end if;
  if not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'film_studio_settings'
                    and c.column_name = 'clip_sound_kept') then
    raise exception '0264 needs 0236_film_clip_sound_gate.sql (PR #973, the clip sound switch): apply it first';
  end if;
  -- The bodies this file replaces must be 0239's, or this file's own (a replay). Anything else was changed since, and replacing it
  -- would silently undo that change (the 0064/0103 lesson); 0236's or 0235's body means 0239 is not applied yet (see ORDER).
  select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc x
   where x.oid = to_regprocedure('public.film_save_scenes(public.films, jsonb)');
  if h is null or h <> all (array['4115ba8800b1b1a702585267d27af17c', '420d937da2cb58700bfafb4e76394a12']) then
    raise exception '0264 found a film_save_scenes() that is neither 0239''s body nor 0264''s (md5 %): apply 0239_film_keyframe_refs_quote.sql first, or read the live body', h;
  end if;
  select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc x
   where x.oid = to_regprocedure('public.film_price(public.films)');
  if h is null or h <> all (array['02016cc4a695a54c5693a5066247269b', '0a290ff6a655cbd2a930257027926892']) then
    raise exception '0264 found a film_price() that is neither 0239''s body nor 0264''s (md5 %): apply 0239_film_keyframe_refs_quote.sql first, or read the live body', h;
  end if;
  select md5(regexp_replace(x.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc x
   where x.oid = to_regprocedure('public.film_take_job(uuid, text)');
  if h is null or h <> all (array['8a28484a7992a4aa2195d78878f3b399', '0ed3dd0349a56bb0cd585e53c3e3953a']) then
    raise exception '0264 found a film_take_job() that is neither 0198''s body nor 0264''s (md5 %): read the live body first', h;
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- 1. The columns (nullable: every existing scene keeps the default role)
-- ───────────────────────────────────────────────────────────────────────────
alter table public.film_scenes add column if not exists sound_role text;
alter table public.film_scenes add column if not exists dialogue jsonb;

-- The shape only; what a line may hold is film_dialogue's, the one writer's. The shot count is checked there too, on the merged scene
-- (a table check would refuse the half-written row of a save that changes the shots and the lines together).
alter table public.film_scenes drop constraint if exists film_scenes_sound_check;
alter table public.film_scenes add constraint film_scenes_sound_check
  check ((sound_role is null or sound_role in ('dialogue', 'ambience', 'muted'))
         and (dialogue is null or (jsonb_typeof(dialogue) = 'array' and jsonb_array_length(dialogue) between 1 and 6
                                   and octet_length(dialogue::text) <= 8000))
         and ((dialogue is not null) = (sound_role is not distinct from 'dialogue')));

comment on column public.film_scenes.sound_role is
  'Migration 0264 (S2): the scene''s own sound, dialogue | ambience | muted; null = the default (modules/film_timeline.py: ambience when a take bought the priced sound, else muted). Written only by film_save_scenes.';
comment on column public.film_scenes.dialogue is
  'Migration 0264 (S2): the lines spoken in the scene''s clip, [{speaker, line, lang}], lang uz | ru | en; only on a dialogue scene. They reach the clip prompt only (modules/film_orchestrator.py), never a key frame. Written only by film_save_scenes.';

-- 0166's grants, said again for the new columns: the trusted backend reads whole rows; no API role writes a film_scenes column, and a
-- member reads only 0166's list (these two are not on it).
revoke insert, update, delete on public.film_scenes from public, anon, authenticated;
revoke all (sound_role, dialogue) on public.film_scenes from public, anon, authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- 2. The helpers (internal: no API role may call them)
-- ───────────────────────────────────────────────────────────────────────────

-- The lines as the clip prompt says them. modules/film_orchestrator.py dialogue_prompt writes the same text.
create or replace function public.film_dialogue_prompt(p_lines jsonb) returns text
  language sql immutable set search_path = public, pg_temp as $$
  select string_agg(format('%s says in %s: "%s"', x.l ->> 'speaker',
                           case x.l ->> 'lang' when 'uz' then 'Uzbek' when 'ru' then 'Russian' when 'en' then 'English' end,
                           x.l ->> 'line'), ' ' order by x.o)
    from jsonb_array_elements(case when jsonb_typeof(p_lines) = 'array' then p_lines else '[]'::jsonb end) with ordinality x(l, o)
$$;

-- A spoken scene's clip prompt: its visual prompt, a line break, its lines. modules/film_orchestrator.py clip_prompt is the same.
create or replace function public.film_clip_prompt(p_visual text, p_lines jsonb) returns text
  language sql immutable set search_path = public, pg_temp as $$
  select case when jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then p_visual
              when btrim(coalesce(p_visual, '')) = '' then public.film_dialogue_prompt(p_lines)
              else p_visual || chr(10) || public.film_dialogue_prompt(p_lines) end
$$;

-- The one parser of a scene's lines (film_save_scenes). Returns the stored list, or null for a JSON null (the lines removed).
create or replace function public.film_dialogue(p_v jsonb, p_label text) returns jsonb
  language plpgsql immutable set search_path = public, pg_temp as $$
declare
  r     record;
  k     text;
  f     text;
  raw   text;
  one   jsonb;
  lines jsonb := '[]'::jsonb;
  label text;
  n     integer;
  nf    text;
begin
  if p_v is null or jsonb_typeof(p_v) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_v) <> 'array' then
    perform public.creative_refuse('invalid_params',
      format('%s: dialogue must be a list of lines {speaker, line, lang}, or null to remove them', p_label));
  end if;
  if jsonb_array_length(p_v) not between 1 and 6 then
    perform public.creative_refuse('invalid_params',
      format('%s: dialogue has %s lines and a scene has 1 to 6; send null to remove them', p_label, jsonb_array_length(p_v)));
  end if;
  for r in select v, ord from jsonb_array_elements(p_v) with ordinality as t(v, ord) loop
    label := format('%s dialogue line %s', p_label, r.ord);
    if jsonb_typeof(r.v) <> 'object' then
      perform public.creative_refuse('invalid_params', format('%s must be an object {speaker, line, lang}', label));
    end if;
    for k in select jsonb_object_keys(r.v) loop
      -- Never the key itself in the sentence (0218 F2: a caller's text read back as the server's words).
      if k not in ('speaker', 'line', 'lang') then
        perform public.creative_refuse('invalid_params', format('%s has an unknown field; a line has only speaker, line and lang', label));
      end if;
    end loop;
    one := '{}'::jsonb;
    foreach f in array array['speaker', 'line'] loop
      if jsonb_typeof(r.v -> f) is distinct from 'string' then
        perform public.creative_refuse('invalid_params', format('%s: %s is required and must be text', label, f));
      end if;
      raw := r.v ->> f;
      -- BR-0241-01: every check below also reads the NFKC form, which tokenizers and vendor front ends apply: U+FF02 is a double
      -- quote there. The text is stored as written; modules/film_orchestrator.line_problem applies the same rule.
      nf := normalize(raw, NFKC);
      -- Refused, not cleaned: a line is spoken as written, and a hidden character is an instruction channel to the clip model.
      if public.film_clean_text(raw, false) <> btrim(raw, ' ') or public.film_clean_text(nf, false) <> btrim(nf, ' ') then
        perform public.creative_refuse('invalid_params',
          format('%s: %s holds a line break, a control or invisible character, or an unusual or repeated space; write it as one plain line',
                 label, f));
      end if;
      raw := btrim(raw, ' ');
      nf := btrim(nf, ' ');
      if raw = '' then
        perform public.creative_refuse('invalid_params', format('%s: %s must not be empty; write it, or remove the line', label, f));
      end if;
      n := case f when 'speaker' then 80 else 300 end;
      if char_length(raw) > n then
        perform public.creative_refuse('invalid_params',
          format('%s: %s is %s characters and at most %s fit; shorten it, or split the line in two', label, f, char_length(raw), n));
      end if;
      if position('"' in nf) > 0 then
        perform public.creative_refuse('invalid_params',
          format('%s: %s holds a double quote (or a character that reads as one, such as a full-width quote), which would end the quoted line in the clip prompt; %s',
                 label, f, case f when 'speaker' then 'use the character''s name only' else 'use « » or single quotes' end));
      end if;
      -- BR-0241-02: the speaker is a name, never a piece of the prompt's own '<speaker> says in <language>: "<line>"'.
      if f = 'speaker' and (position(':' in nf) > 0 or nf ~* 'says[[:space:]]+in') then
        perform public.creative_refuse('invalid_params',
          format('%s: speaker reads like part of the clip prompt (a colon, or the words says in); use the character''s name only', label));
      end if;
      if f = 'speaker' and nf !~ ('^[[:alpha:][:digit:] .' || chr(699) || chr(700) || chr(8217) || chr(768) || '-' || chr(879) || '-]+$') then
        perform public.creative_refuse('invalid_params',
          format('%s: speaker holds a character a name does not (letters, digits, spaces, hyphens, the apostrophes %s %s %s and periods only); use the character''s name only',
                 label, chr(699), chr(700), chr(8217)));
      end if;
      one := one || jsonb_build_object(f, raw);
    end loop;
    if jsonb_typeof(r.v -> 'lang') is distinct from 'string' or (r.v ->> 'lang') not in ('uz', 'ru', 'en') then
      perform public.creative_refuse('invalid_params', format('%s: lang must be uz, ru or en, the language the line is spoken in', label));
    end if;
    lines := lines || jsonb_build_array(one || jsonb_build_object('lang', r.v ->> 'lang'));
  end loop;
  n := char_length(public.film_dialogue_prompt(lines));
  if n > 1000 then
    perform public.creative_refuse('invalid_params',
      format('%s: the lines come to %s characters in the clip prompt and at most 1000 fit; shorten or remove a line', p_label, n));
  end if;
  return lines;
end
$$;

-- What film_price refuses about a scene's chosen sound role, or null. p_spec is the clip model's registry spec.
create or replace function public.film_sound_problem(p_role text, p_clip_params jsonb, p_spec jsonb, p_model text, p_label text)
  returns jsonb
  language sql stable security definer set search_path = public, pg_temp as $$
  select case
    when p_role is null then null
    when p_role in ('dialogue', 'ambience')
         and not coalesce((select s.clip_sound_kept from public.film_studio_settings s where s.id), false) then
      jsonb_build_object('priced', false, 'reason', 'clip_sound_not_kept',
        'detail', format('%s: clip sound is not yet kept in the final film; set the scene''s sound to muted%s', p_label,
                         case when p_role = 'dialogue' then ' and remove its spoken lines' else '' end))
    -- Rule 6: creative_price would refuse the option as "does not offer a choice of sound"; this names the fix.
    when p_clip_params ? 'audio' and coalesce(p_spec #>> '{pricing,variants,by}', '') not in ('audio', 'resolution_audio') then
      jsonb_build_object('priced', false, 'reason', 'sound_option_not_offered',
        'detail', format('%s: remove the sound option; this model''s sound is included in its price (%s)', p_label, p_model))
    when p_role = 'dialogue' and coalesce(p_spec -> 'audio_out', 'false'::jsonb) <> 'true'::jsonb then
      jsonb_build_object('priced', false, 'reason', 'dialogue_needs_sound',
        'detail', format('%s: %s makes no sound, so the scene''s lines would never be heard; choose a clip model that makes sound',
                         p_label, p_model))
    when p_role = 'dialogue' and coalesce(p_spec #>> '{pricing,variants,by}', '') in ('audio', 'resolution_audio')
         and p_clip_params -> 'audio' is distinct from 'true'::jsonb then
      jsonb_build_object('priced', false, 'reason', 'dialogue_needs_sound',
        'detail', format('%s: %s sells its sound apart and the scene''s lines need it; turn the scene''s sound option on', p_label, p_model))
    when p_role = 'ambience'
         and not (coalesce(p_spec #>> '{pricing,variants,by}', '') in ('audio', 'resolution_audio')
                  and coalesce(p_spec -> 'audio_out', 'false'::jsonb) = 'true'::jsonb
                  and p_clip_params -> 'audio' = 'true'::jsonb) then
      jsonb_build_object('priced', false, 'reason', 'ambience_not_kept',
        'detail', format('%s: only a clip whose sound was bought keeps its ambience (a model that speaks is asked for no sound outside a spoken scene); choose a clip model that sells its sound apart and turn the scene''s sound option on, or set the scene''s sound to muted',
                         p_label))
    when p_role = 'muted' and p_clip_params -> 'audio' = 'true'::jsonb then
      jsonb_build_object('priced', false, 'reason', 'sound_option_unused',
        'detail', format('%s: the scene''s sound is muted, so its sound option would be paid for and never heard; turn the sound option off',
                         p_label))
  end
$$;

revoke all on function public.film_dialogue_prompt(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.film_clip_prompt(text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.film_dialogue(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function public.film_sound_problem(text, jsonb, jsonb, text, text) from public, anon, authenticated, service_role;

-- The prompt a film take really sends against the model's own prompt limit, or null when it fits (film_price, below). Composed the way
-- the worker composes it: the take's prompt (the visual prompt; a spoken clip's film_clip_prompt), then creative_style.compose_prompt's
-- style guide: '[Style guide]', the kit's 'Look: <description>' (only where the take carries the kit: a key frame), each mentioned
-- @character's '@<name>: <description>' in order of first mention, '[End of style guide]', one line each, after a blank line. An owner
-- with no description is written 'Look: match the style of the reference pictures' / '@<name>: as shown in the reference pictures'
-- when one of its pictures is sent (picked in turns in p_slots, as creative_style.pick_references and 0239's key-frame hunk pick); one
-- that gets none of its pictures either is refused style_needs_description (the worker would refuse that take by name after the hold;
-- 0239 refuses it at the key frame's quote, this at the clip's and the extend's, BR-0264-C1). Descriptions are folded
-- the way Python's str.split() folds them, and the length is counted in UTF-16 code units, the worker's unit
-- (creative_style.prompt_units; 0218's spec.limits.max_prompt_chars). The kit's and the characters' words and pictures are the ones
-- creative_job_style hands the worker (live, readable images; its @name pattern on the visual prompt, at most 16 names).
create or replace function public.film_prompt_problem(p_film public.films, p_label text, p_model text, p_spec jsonb, p_prompt text,
                                                      p_visual text, p_kit boolean, p_slots integer)
  returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  -- The characters Python's str.isspace() is true for (what str.split() and str.rstrip() fold), as a bracket expression's inside.
  sp       text := chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(28) || '-' || chr(31) || ' ' || chr(133) || chr(160)
                   || chr(5760) || chr(8192) || '-' || chr(8202) || chr(8232) || chr(8233) || chr(8239) || chr(8287) || chr(12288);
  lim      numeric;
  owners   jsonb;
  own      jsonb;
  seen     text[] := '{}';
  got      text[] := '{}';
  n_picked integer := 0;
  depth    integer := 0;
  words    text[] := '{}';
  lost     text[];
  fix      text[];
  d        text;
  sent     text;
  units    integer;
  over     integer;
begin
  lim := case when jsonb_typeof(p_spec -> 'limits' -> 'max_prompt_chars') = 'number'
              then (p_spec -> 'limits' ->> 'max_prompt_chars')::numeric end;
  select coalesce(jsonb_agg(x.o order by x.k1, x.k2), '[]'::jsonb) into owners from (
    select 0 as k1, mn.first_at as k2,
           jsonb_build_object('name', '@' || c.name, 'kit', false, 'description', coalesce(c.description, ''),
             'refs', coalesce((select jsonb_agg(a.id::text order by cr.position)
                                 from public.character_references cr join public.media_assets a on a.id = cr.asset_id
                                where cr.character_id = c.id and cr.org_id = p_film.org_id and a.org_id = p_film.org_id
                                  and a.kind = 'image' and a.deleted_at is null and a.purged_at is null
                                  and (a.mime in ('image/jpeg', 'image/png', 'image/webp')
                                       or (a.mime in ('image/heic', 'image/heif') and 'display' = any (a.variants)))), '[]'::jsonb)) as o
      from (select lower(m.x[1]) as name, min(m.o) as first_at
              from regexp_matches(coalesce(p_visual, ''), '(?:^|[^A-Za-z0-9_@])@([A-Za-z0-9_]{2,32})(?![A-Za-z0-9_])', 'g')
                   with ordinality as m(x, o)
             group by lower(m.x[1]) order by min(m.o) limit 16) mn
      join public.characters c on c.name = mn.name and c.org_id = p_film.org_id
    union all
    select 1, 0,
           jsonb_build_object('name', 'the style kit', 'kit', true, 'description', coalesce(k.description, ''),
             'refs', coalesce((select jsonb_agg(a.id::text order by kr.position)
                                 from public.style_kit_references kr join public.media_assets a on a.id = kr.asset_id
                                where kr.kit_id = k.id and kr.org_id = p_film.org_id and a.org_id = p_film.org_id
                                  and a.kind = 'image' and a.deleted_at is null and a.purged_at is null
                                  and (a.mime in ('image/jpeg', 'image/png', 'image/webp')
                                       or (a.mime in ('image/heic', 'image/heif') and 'display' = any (a.variants)))), '[]'::jsonb))
      from public.style_kits k where p_kit and k.id = p_film.style_kit_id and k.org_id = p_film.org_id) x;
  if jsonb_array_length(owners) = 0 then
    return null;  -- nothing is added: the take's own prompt goes as typed, and creative_price asked about it
  end if;
  while n_picked < greatest(coalesce(p_slots, 0), 0)
        and exists (select 1 from jsonb_array_elements(owners) e where jsonb_array_length(e -> 'refs') > depth) loop
    for own in select e from jsonb_array_elements(owners) with ordinality t(e, i) order by t.i loop
      if jsonb_array_length(own -> 'refs') > depth and n_picked < p_slots and not ((own -> 'refs' ->> depth) = any (seen)) then
        seen := seen || (own -> 'refs' ->> depth);
        got := got || (own ->> 'name');
        n_picked := n_picked + 1;
      end if;
    end loop;
    depth := depth + 1;
  end loop;
  -- BR-0264-C1: an owner with no words (description folded empty) and none of its pictures in the slots gives the take nothing of
  -- itself; the worker refuses that take by name (CreativeWorker._style, creative_style.unusable) after the film's hold. 0239 refuses
  -- it at the key frame's quote; a clip or extend line (no i2v model in the registry takes reference pictures) is refused here, on
  -- every model, whether or not it states a prompt limit.
  select coalesce(array_agg(e ->> 'name' order by t.i), '{}') into lost
    from jsonb_array_elements(owners) with ordinality t(e, i)
   where regexp_replace(e ->> 'description', '[' || sp || ']+', '', 'g') = '' and not ((e ->> 'name') = any (got));
  if cardinality(lost) > 0 then
    return jsonb_build_object('priced', false, 'reason', 'style_needs_description',
      'detail', format('%s: %s %s no description, and %s takes none of %s pictures for this %s; add a description to the %s, or choose a %s model that takes reference pictures',
                       p_label, array_to_string(lost, ' and '), case when cardinality(lost) = 1 then 'has' else 'have' end, p_model,
                       case when cardinality(lost) = 1 then 'its' else 'their' end,
                       case when p_kit then 'key frame' else 'clip' end,
                       case when p_kit then 'style kit or character' else 'character' end,
                       case when p_kit then 'key-frame' else 'clip' end));
  end if;
  if lim is null or lim <= 0 then
    return null;  -- 0218: held to creative_params_problem's 4000 only, which the take's own prompt was asked against
  end if;
  fix := array[format('%s''s prompt', p_label)];
  if p_prompt is distinct from p_visual then
    fix := fix || 'its spoken lines'::text;
  end if;
  -- The kit's line first, then the characters in order of mention (compose_prompt's order).
  for own in select e from jsonb_array_elements(owners) with ordinality t(e, i) order by (e ->> 'kit')::boolean desc, t.i loop
    d := regexp_replace(regexp_replace(own ->> 'description', '^[' || sp || ']+|[' || sp || ']+$', '', 'g'), '[' || sp || ']+', ' ', 'g');
    if d <> '' then
      words := words || case when (own ->> 'kit')::boolean then 'Look: ' || d else (own ->> 'name') || ': ' || d end;
      fix := fix || ((own ->> 'name') || '''s description');
    elsif (own ->> 'name') = any (got) then
      words := words || case when (own ->> 'kit')::boolean then 'Look: match the style of the reference pictures'
                             else (own ->> 'name') || ': as shown in the reference pictures' end;
    end if;
  end loop;
  if cardinality(words) = 0 then
    return null;
  end if;
  sent := '[Style guide]' || chr(10) || array_to_string(words, chr(10)) || chr(10) || '[End of style guide]';
  if coalesce(p_prompt, '') ~ ('[^' || sp || ']') then
    sent := regexp_replace(p_prompt, '[' || sp || ']+$', '') || chr(10) || chr(10) || sent;
  end if;
  units := 2 * char_length(sent) - char_length(regexp_replace(sent, '[' || chr(65536) || '-' || chr(1114111) || ']', '', 'g'));
  if units <= lim then
    return null;
  end if;
  over := units - lim::integer;
  return jsonb_build_object('priced', false, 'reason', 'prompt_too_long',
    'detail', format('%s: with the style guide the worker adds, the prompt sent to %s is %s character%s over its limit of %s; shorten %s by %s character%s',
                     p_label, p_model, over, case when over = 1 then '' else 's' end, lim,
                     case when cardinality(fix) = 1 then fix[1]
                          else array_to_string(fix[1:cardinality(fix) - 1], ', ') || ' or ' || fix[cardinality(fix)] end,
                     over, case when over = 1 then '' else 's' end));
end
$$;
revoke all on function public.film_prompt_problem(public.films, text, text, jsonb, text, text, boolean, integer)
  from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 3. film_save_scenes: 0239's body plus the three hunks marked -- 0264
-- ───────────────────────────────────────────────────────────────────────────
create or replace function public.film_save_scenes(p_film public.films, p_scenes jsonb) returns integer
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  lim    jsonb := public.film_limits();
  r      record;
  k      text;
  ids    uuid[] := '{}';
  sid    uuid;
  sc     public.film_scenes;
  old    public.film_scenes;
  label  text;
  x      jsonb;
  m      text;
  ck     text;
  is_new boolean;
begin
  if p_scenes is null or jsonb_typeof(p_scenes) <> 'array' then
    perform public.creative_refuse('invalid_params', 'scenes must be a list');
  end if;
  if jsonb_array_length(p_scenes) > (lim ->> 'max_scenes')::integer then
    perform public.creative_refuse('limit_reached', format('a film has at most %s scenes', lim ->> 'max_scenes'));
  end if;

  -- Which existing scenes the list keeps: each named once, each this film's.
  for r in select v, ord from jsonb_array_elements(p_scenes) with ordinality as t(v, ord) loop
    label := format('scene %s', r.ord);
    if jsonb_typeof(r.v) <> 'object' then
      perform public.creative_refuse('invalid_params', format('%s must be an object', label));
    end if;
    for k in select jsonb_object_keys(r.v) loop
      continue when k in ('sound_role', 'dialogue');  -- 0264
      if k not in ('id', 'title', 'narration', 'visual_prompt', 'negative_prompt', 'planned_seconds', 'shot_count',
                   'first_frame', 'first_frame_asset_id', 'last_frame', 'last_frame_asset_id', 'keyframe_model', 'clip_model',
                   'clip_params', 'transition_in', 'refs') then
        perform public.creative_refuse('invalid_params', format('%s: unknown field %s', label, k));
      end if;
    end loop;
    if r.v ? 'id' then
      sid := public.film_uuid(r.v -> 'id', label || ' id');
      if sid is null or not exists (select 1 from public.film_scenes s where s.id = sid and s.film_id = p_film.id) then
        perform public.creative_refuse('invalid_params', format('%s: id is not a scene of this film', label));
      end if;
      if sid = any (ids) then
        perform public.creative_refuse('invalid_params', format('%s: the same scene is listed twice', label));
      end if;
      ids := ids || sid;
    end if;
  end loop;

  -- The scenes left out are deleted (their own references with them), unless something was already made for them.
  if exists (select 1 from public.film_takes t
              where t.film_id = p_film.id and t.scene_id is not null and not (t.scene_id = any (ids))) then
    perform public.creative_refuse('scene_has_takes', 'a scene that has takes cannot be deleted', 'NS409');
  end if;
  delete from public.film_scenes where film_id = p_film.id and not (id = any (ids));

  set constraints public.film_scenes_position_key deferred;
  for r in select v, ord from jsonb_array_elements(p_scenes) with ordinality as t(v, ord) loop
    label := format('scene %s', r.ord);
    is_new := not (r.v ? 'id');
    if is_new then
      old := null;
      sc := null;
      sc.id := gen_random_uuid();
      sc.title := ''; sc.narration := ''; sc.visual_prompt := ''; sc.negative_prompt := '';
      sc.shot_count := 1; sc.first_frame := 'keyframe'; sc.last_frame := 'none';
      sc.clip_params := '{}'::jsonb; sc.status := 'draft';
      if not (r.v ? 'planned_seconds') then
        perform public.creative_refuse('invalid_params', format('%s: planned_seconds is required', label));
      end if;
    else
      select * into old from public.film_scenes where id = (r.v ->> 'id')::uuid;
      sc := old;
    end if;
    sc.position := r.ord - 1;

    if r.v ? 'title' then
      sc.title := public.film_text(r.v -> 'title', label || ' title', 0, (lim ->> 'max_title_chars')::integer, false);
    end if;
    if r.v ? 'narration' then
      sc.narration := public.film_text(r.v -> 'narration', label || ' narration', 0, (lim ->> 'max_narration_chars')::integer, true);
    end if;
    if r.v ? 'visual_prompt' then
      sc.visual_prompt := public.film_text(r.v -> 'visual_prompt', label || ' visual_prompt', 0,
                                           (lim ->> 'max_prompt_chars')::integer, true);
    end if;
    if r.v ? 'negative_prompt' then
      sc.negative_prompt := public.film_text(r.v -> 'negative_prompt', label || ' negative_prompt', 0,
                                             (lim ->> 'max_negative_chars')::integer, true);
    end if;
    if r.v ? 'planned_seconds' then
      if not public.creative_json_int(r.v -> 'planned_seconds', (lim ->> 'scene_seconds_min')::numeric,
                                      (lim ->> 'scene_seconds_max')::numeric) then
        perform public.creative_refuse('invalid_params', format('%s: planned_seconds must be a whole number from %s to %s',
                                                                label, lim ->> 'scene_seconds_min', lim ->> 'scene_seconds_max'));
      end if;
      sc.planned_seconds := (r.v ->> 'planned_seconds')::numeric::integer;
    end if;
    if r.v ? 'shot_count' then
      if not public.creative_json_int(r.v -> 'shot_count', 1, (lim ->> 'max_shots')::numeric) then
        perform public.creative_refuse('invalid_params', format('%s: shot_count must be 1 to %s', label, lim ->> 'max_shots'));
      end if;
      sc.shot_count := (r.v ->> 'shot_count')::numeric::smallint;
    end if;
    if r.v ? 'first_frame' then
      if jsonb_typeof(r.v -> 'first_frame') is distinct from 'string'
         or (r.v ->> 'first_frame') not in ('keyframe', 'asset', 'previous') then
        perform public.creative_refuse('invalid_params', format('%s: first_frame must be keyframe, asset or previous', label));
      end if;
      sc.first_frame := r.v ->> 'first_frame';
    end if;
    if r.v ? 'first_frame_asset_id' then
      sc.first_frame_asset_id := public.film_check_asset(p_film.org_id, r.v -> 'first_frame_asset_id', 'image',
                                                          label || ' first_frame_asset_id');
    end if;
    if r.v ? 'last_frame' then
      if jsonb_typeof(r.v -> 'last_frame') is distinct from 'string'
         or (r.v ->> 'last_frame') not in ('none', 'asset', 'next_keyframe') then
        perform public.creative_refuse('invalid_params', format('%s: last_frame must be none, asset or next_keyframe', label));
      end if;
      sc.last_frame := r.v ->> 'last_frame';
    end if;
    if r.v ? 'last_frame_asset_id' then
      sc.last_frame_asset_id := public.film_check_asset(p_film.org_id, r.v -> 'last_frame_asset_id', 'image',
                                                         label || ' last_frame_asset_id');
    end if;
    -- A picture is kept only while its mode uses it, so switching a scene back to `keyframe` or `none` needs no second field.
    if sc.first_frame <> 'asset' then sc.first_frame_asset_id := null; end if;
    if sc.last_frame <> 'asset' then sc.last_frame_asset_id := null; end if;
    if sc.position = 0 and sc.first_frame = 'previous' then
      perform public.creative_refuse('invalid_params', format('%s: the first scene has no previous scene to continue from', label));
    end if;
    if sc.first_frame = 'asset' and sc.first_frame_asset_id is null then
      perform public.creative_refuse('invalid_params', format('%s: first_frame asset needs first_frame_asset_id', label));
    end if;
    if sc.last_frame = 'asset' and sc.last_frame_asset_id is null then
      perform public.creative_refuse('invalid_params', format('%s: last_frame asset needs last_frame_asset_id', label));
    end if;

    foreach ck in array array['keyframe_model', 'clip_model'] loop
      if r.v ? ck then
        x := r.v -> ck;
        if jsonb_typeof(x) = 'null' then
          m := null;
        elsif jsonb_typeof(x) <> 'string' then
          perform public.creative_refuse('invalid_params', format('%s: %s must be a model id', label, ck));
        else
          m := x #>> '{}';
          if m is distinct from (case when ck = 'keyframe_model' then old.keyframe_model else old.clip_model end) then
            -- 0235: the film's organization, so a platform admin's operator preview in the exempt organization passes (and nobody else's).
            perform public.film_check_model(m, case when ck = 'keyframe_model' then array['t2i', 'edit'] else array['i2v'] end,
                                             format('%s %s', label, ck), p_film.org_id);
            -- 0239: a key frame is made from words (film_take_job sends t2i and refuses a model without it), so a model on sale only
            -- for editing a picture cannot be a scene's key-frame model: refused here, by name, never priced and then refused at the take.
            if ck = 'keyframe_model' and public.film_model_problem(m, array['t2i'], format('%s %s', label, ck), p_film.org_id) is not null then
              perform public.creative_refuse('model_not_available',
                format('%s %s: %s is not on sale for making a picture from words, and a key frame is made from words; choose a key-frame model that makes a picture from words',
                       label, ck, m));
            end if;
          end if;
        end if;
        if ck = 'keyframe_model' then sc.keyframe_model := m; else sc.clip_model := m; end if;
      end if;
    end loop;

    if r.v ? 'clip_params' then
      x := r.v -> 'clip_params';
      if jsonb_typeof(x) <> 'object' then
        perform public.creative_refuse('invalid_params', format('%s: clip_params must be an object', label));
      end if;
      for k in select jsonb_object_keys(x) loop
        -- Our narration is the soundtrack, so a clip's own audio is a choice a person makes, never a default.
        if k = 'audio' then
          if jsonb_typeof(x -> 'audio') <> 'boolean' then
            perform public.creative_refuse('invalid_params', format('%s: clip_params.audio must be true or false', label));
          end if;
        elsif k = 'resolution' then
          if jsonb_typeof(x -> 'resolution') <> 'string'
             or (x ->> 'resolution') not in ('480p', '720p', '768p', '1080p', '2k', '4k') then
            perform public.creative_refuse('invalid_params', format('%s: clip_params.resolution is not one of the resolutions', label));
          end if;
        else
          perform public.creative_refuse('invalid_params', format('%s: clip_params: unknown field %s', label, k));
        end if;
      end loop;
      sc.clip_params := x;
    end if;
    if r.v ? 'transition_in' then
      x := r.v -> 'transition_in';
      if jsonb_typeof(x) = 'null' then
        sc.transition_in := null;
      elsif jsonb_typeof(x) <> 'string' or (x #>> '{}') not in ('cut', 'dip_to_black', 'crossfade') then
        perform public.creative_refuse('invalid_params', format('%s: transition_in must be cut, dip_to_black or crossfade', label));
      else
        sc.transition_in := x #>> '{}';
      end if;
    end if;

    -- 0264: the scene's own sound and its spoken lines (S2, docs/studio/S2_CLIP_AUDIO.md section 7); this is their only writer.
    if r.v ? 'sound_role' then  -- 0264
      x := r.v -> 'sound_role';  -- 0264
      if jsonb_typeof(x) <> 'null' and (jsonb_typeof(x) <> 'string' or (x #>> '{}') not in ('dialogue', 'ambience', 'muted')) then  -- 0264
        perform public.creative_refuse('invalid_params', format('%s: sound_role must be dialogue, ambience, muted, or null for the default', label));  -- 0264
      end if;  -- 0264
      sc.sound_role := x #>> '{}';  -- 0264
    end if;  -- 0264
    if r.v ? 'dialogue' then  -- 0264
      sc.dialogue := public.film_dialogue(r.v -> 'dialogue', label);  -- 0264
    end if;  -- 0264
    if sc.dialogue is not null and sc.sound_role is distinct from 'dialogue' then  -- 0264
      perform public.creative_refuse('invalid_params', format('%s: spoken lines are kept only on a scene whose sound_role is dialogue; set sound_role to dialogue, or send dialogue null to remove the lines', label));  -- 0264
    end if;  -- 0264
    if sc.sound_role = 'dialogue' and sc.dialogue is null then  -- 0264
      perform public.creative_refuse('invalid_params', format('%s: a dialogue scene needs its lines; send dialogue with 1 to 6 lines, or set sound_role to ambience, muted or null', label));  -- 0264
    end if;  -- 0264
    if sc.sound_role = 'dialogue' and sc.shot_count <> 1 then  -- 0264
      perform public.creative_refuse('invalid_params', format('%s: a spoken scene is one shot (its lines go into that shot''s clip prompt); set shot_count to 1, or split the scene into one scene a shot', label));  -- 0264
    end if;  -- 0264
    if is_new then
      insert into public.film_scenes (id, film_id, org_id, position, title, narration, visual_prompt, negative_prompt,
                                      planned_seconds, shot_count, first_frame, first_frame_asset_id, last_frame,
                                      last_frame_asset_id, keyframe_model, clip_model, clip_params, transition_in, status)
      values (sc.id, p_film.id, p_film.org_id, sc.position, sc.title, sc.narration, sc.visual_prompt, sc.negative_prompt,
              sc.planned_seconds, sc.shot_count, sc.first_frame, sc.first_frame_asset_id, sc.last_frame,
              sc.last_frame_asset_id, sc.keyframe_model, sc.clip_model, sc.clip_params, sc.transition_in, sc.status);
    else
      update public.film_scenes
         set position = sc.position, title = sc.title, narration = sc.narration, visual_prompt = sc.visual_prompt,
             negative_prompt = sc.negative_prompt, planned_seconds = sc.planned_seconds, shot_count = sc.shot_count,
             first_frame = sc.first_frame, first_frame_asset_id = sc.first_frame_asset_id, last_frame = sc.last_frame,
             last_frame_asset_id = sc.last_frame_asset_id, keyframe_model = sc.keyframe_model, clip_model = sc.clip_model,
             clip_params = sc.clip_params, transition_in = sc.transition_in, updated_at = now()
       where id = sc.id;
    end if;
    if r.v ? 'sound_role' or r.v ? 'dialogue' then  -- 0264
      update public.film_scenes set sound_role = sc.sound_role, dialogue = sc.dialogue where id = sc.id;  -- 0264
    end if;  -- 0264
    if r.v ? 'refs' then
      perform public.film_save_refs(p_film, sc.id, r.v -> 'refs', (lim ->> 'max_scene_refs')::integer, label || ' ref');
    end if;
  end loop;
  set constraints public.film_scenes_position_key immediate;
  return jsonb_array_length(p_scenes);
end
$$;
revoke all on function public.film_save_scenes(public.films, jsonb) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 4. film_price: 0239's body plus the two hunks marked -- 0264
-- ───────────────────────────────────────────────────────────────────────────
-- Built as text with its one backslash written @@0264_BACKSLASH@@ and put back with chr(92) (see the header), then executed; the end
-- state below checks the md5 of the body that results.
do $fp$
begin
  execute replace($fp0264$create or replace function public.film_price(p_film public.films) returns jsonb
  language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  f        public.films := p_film;
  sc       record;
  lines    jsonb := '[]'::jsonb;
  refusals jsonb := '[]'::jsonb;
  scenes_  jsonb := '[]'::jsonb;
  ln       jsonb;
  q        jsonb;
  bad      jsonb;
  params   jsonb;
  stand    uuid := public.film_stand_in(p_film.org_id);
  kmodel   text;
  cmodel   text;
  caps     text[];
  spec     jsonb;
  cap      text;
  refs_n   integer;
  ref_max  integer;
  refs_k   integer;  -- 0239: the film references the take carries (film_take_job's own count)
  slots    integer;  -- 0239: the model's references left for the style kit's and @characters' pictures
  owners   jsonb;    -- 0239: the kit and the mentioned characters, as the worker reads them
  own      jsonb;    -- 0239
  seen     text[];   -- 0239
  got      text[];   -- 0239
  lost     text[];   -- 0239
  depth    integer;  -- 0239
  n_picked integer;  -- 0239
  target   numeric;
  dur      numeric;
  longest  numeric;
  sub      numeric;
  sub_ok   boolean;
  i        integer;
  total    numeric := 0;
  chars    integer;
  seconds  integer;
  minutes  integer;
  rate     public.credit_prices;
  sample   text;
  credits  numeric;
  res      text;
  label    text;
  n_scenes integer := 0;
begin
  for sc in select s.* from public.film_scenes s where s.film_id = f.id order by s.position loop
    n_scenes := n_scenes + 1;
    label := format('scene %s', sc.position + 1);
    sub := 0;
    sub_ok := true;
    kmodel := coalesce(sc.keyframe_model, f.keyframe_model);
    cmodel := coalesce(sc.clip_model, f.clip_model);

    -- The key frame (only a scene that makes its own).
    if sc.first_frame = 'keyframe' then
      ln := jsonb_build_object('line', 'keyframe', 'scene_id', sc.id, 'position', sc.position, 'shot_index', 0, 'model', kmodel);
      -- 0235: the film's organization, so a platform admin's operator preview in the exempt organization passes (and nobody else's).
      q := case when kmodel is not null then public.film_model_problem(kmodel, array['t2i', 'edit'], label || ' keyframe_model', f.org_id) end;
      -- 0239: the key frame is made from words (film_take_job sends t2i and refuses a model without it): a model on sale only for
      -- editing a picture is refused here, by name, before anything is held.
      if q is null and kmodel is not null
         and public.film_model_problem(kmodel, array['t2i'], label || ' keyframe_model', f.org_id) is not null then
        q := jsonb_build_object('priced', false, 'reason', 'model_not_available',
                                'detail', format('%s: %s is not on sale for making a picture from words, and a key frame is made from words; choose a key-frame model that makes a picture from words',
                                                 label, kmodel));
      end if;
      if kmodel is null then
        ln := ln || jsonb_build_object('priced', false, 'reason', 'model_not_set',
                                       'detail', format('%s: choose a key-frame model', label));
      elsif q is not null then
        ln := ln || q;
      elsif btrim(sc.visual_prompt) = '' then
        ln := ln || jsonb_build_object('priced', false, 'reason', 'prompt_missing',
                                       'detail', format('%s: a key frame is made from the visual prompt; write one', label));
      else
        select m.capabilities, m.spec into caps, spec from public.model_registry m where m.id = kmodel;
        cap := case when 't2i' = any (coalesce(caps, '{}')) then 't2i' else 'edit' end;
        -- The references reach a clip through its key frame (0166): a model that cannot take them all is refused, never handed
        -- fewer than the person chose (CLAUDE.md #4).
        -- A 0047 character is all of its pictures, never one: each reaches the model.
        refs_n := (select coalesce(sum(case when r.character_id is null then 1
                                            else greatest((select count(*) from public.character_references cr
                                                            where cr.character_id = r.character_id), 1) end), 0)
                     from public.film_refs r where r.film_id = f.id and (r.scene_id is null or r.scene_id = sc.id));
        ref_max := case when jsonb_typeof(spec -> 'inputs' -> 'image_refs_max') = 'number'
                        then (spec -> 'inputs' ->> 'image_refs_max')::numeric::integer else 0 end;
        params := jsonb_build_object('prompt', sc.visual_prompt, 'aspect_ratio', f.aspect)
                  || case when f.style_kit_id is null then '{}'::jsonb else jsonb_build_object('style_kit_id', f.style_kit_id) end
                  -- 0218: the negative prompt the take carries (0198), so the quote asks whether this model takes one.
                  || case when btrim(sc.negative_prompt) <> '' then jsonb_build_object('negative_prompt', sc.negative_prompt)
                          else '{}'::jsonb end
                  || case when cap = 'edit' and stand is not null then jsonb_build_object('source_asset_id', stand) else '{}'::jsonb end;
        -- 0239 (style path): the worker (film_orchestrator._inputs, creative_worker._style) puts the film's references in front and
        -- gives the style kit's and the @characters' pictures only the slots they leave (creative_style.pick_references: in turns,
        -- each character in order of mention and then the kit, a picture shared by two going once). A kit or character with no
        -- description that gets none of its pictures would reach the model as nothing, and the worker refuses that take after the
        -- hold (rule 4): it is counted here exactly that way and refused by name. The pictures are the ones creative_job_style hands
        -- out (live, an image the vendors read), the @names its pattern finds in the visual prompt (the take's prompt), at most 16.
        refs_k := (select count(*) from public.film_refs r
                    where r.film_id = f.id and (r.scene_id is null or r.scene_id = sc.id) and r.asset_id is not null)
                  + (select count(*) from public.film_refs r
                       join public.character_references cr on cr.character_id = r.character_id and cr.org_id = r.org_id
                      where r.film_id = f.id and (r.scene_id is null or r.scene_id = sc.id) and r.character_id is not null);
        slots := case when jsonb_typeof(spec -> 'inputs' -> 'ref_capabilities') = 'array'
                           and (spec -> 'inputs' -> 'ref_capabilities') ? 't2i'
                      then greatest(ref_max - refs_k, 0) else 0 end;
        select coalesce(jsonb_agg(x.o order by x.k1, x.k2), '[]'::jsonb) into owners from (
          select 0 as k1, mn.first_at as k2,
                 jsonb_build_object('name', '@' || c.name, 'described', coalesce(c.description, '') ~ '[^[:space:]]',
                   'refs', coalesce((select jsonb_agg(a.id::text order by cr.position)
                                       from public.character_references cr join public.media_assets a on a.id = cr.asset_id
                                      where cr.character_id = c.id and cr.org_id = f.org_id and a.org_id = f.org_id
                                        and a.kind = 'image' and a.deleted_at is null and a.purged_at is null
                                        and (a.mime in ('image/jpeg', 'image/png', 'image/webp')
                                             or (a.mime in ('image/heic', 'image/heif') and 'display' = any (a.variants)))), '[]'::jsonb)) as o
            from (select lower(m.x[1]) as name, min(m.o) as first_at
                    from regexp_matches(coalesce(sc.visual_prompt, ''),
                                        '(?:^|[^A-Za-z0-9_@])@([A-Za-z0-9_]{2,32})(?![A-Za-z0-9_])', 'g') with ordinality as m(x, o)
                   group by lower(m.x[1]) order by min(m.o) limit 16) mn
            join public.characters c on c.name = mn.name and c.org_id = f.org_id
          union all
          select 1, 0,
                 jsonb_build_object('name', 'the style kit', 'described', coalesce(k.description, '') ~ '[^[:space:]]',
                   'refs', coalesce((select jsonb_agg(a.id::text order by kr.position)
                                       from public.style_kit_references kr join public.media_assets a on a.id = kr.asset_id
                                      where kr.kit_id = k.id and kr.org_id = f.org_id and a.org_id = f.org_id
                                        and a.kind = 'image' and a.deleted_at is null and a.purged_at is null
                                        and (a.mime in ('image/jpeg', 'image/png', 'image/webp')
                                             or (a.mime in ('image/heic', 'image/heif') and 'display' = any (a.variants)))), '[]'::jsonb))
            from public.style_kits k where k.id = f.style_kit_id and k.org_id = f.org_id) x;
        seen := '{}';
        got := '{}';
        n_picked := 0;
        depth := 0;
        while n_picked < slots
              and exists (select 1 from jsonb_array_elements(owners) e where jsonb_array_length(e -> 'refs') > depth) loop
          for own in select e from jsonb_array_elements(owners) with ordinality t(e, i) order by t.i loop
            if jsonb_array_length(own -> 'refs') > depth and n_picked < slots and not ((own -> 'refs' ->> depth) = any (seen)) then
              seen := seen || (own -> 'refs' ->> depth);
              got := got || (own ->> 'name');
              n_picked := n_picked + 1;
            end if;
          end loop;
          depth := depth + 1;
        end loop;
        select coalesce(array_agg(e ->> 'name' order by t.i), '{}') into lost
          from jsonb_array_elements(owners) with ordinality t(e, i)
         where not (e ->> 'described')::boolean and not ((e ->> 'name') = any (got));
        if refs_n > ref_max then
          q := jsonb_build_object('priced', false, 'reason', 'refs_not_supported',
                                  'detail', format('%s: %s takes %s reference pictures and this scene has %s; choose a model that takes them all or remove some',
                                                   label, kmodel, ref_max, refs_n));
        -- 0239: film_take_job sends a key frame at most 16 reference pictures, whatever the model states (the schema allows 30).
        elsif refs_k > 16 then
          q := jsonb_build_object('priced', false, 'reason', 'refs_not_supported',
                                  'detail', format('%s: a key frame carries at most 16 reference pictures and this scene has %s; remove some',
                                                   label, refs_k));
        -- 0235 (refs path): a film's key frame is made from words (film_take_job sends t2i), and an adapter sends references only on
        -- the capabilities it lists (registry inputs.ref_capabilities, checked against the adapter): one that does not list t2i would
        -- refuse this take at submit, after the hold. Not listed, or not stated at all, is refused here, before anything is held.
        elsif refs_n > 0 and not coalesce(jsonb_typeof(spec -> 'inputs' -> 'ref_capabilities') = 'array'
                                          and (spec -> 'inputs' -> 'ref_capabilities') ? 't2i', false) then
          q := jsonb_build_object('priced', false, 'reason', 'refs_not_supported',
                                  'detail', format('%s: %s does not take reference pictures for a key frame made from words; remove the reference pictures or choose a key-frame model that takes them',
                                                   label, kmodel));
        -- 0239 (style path): see above.
        elsif cardinality(lost) > 0 then
          q := jsonb_build_object('priced', false, 'reason', 'style_needs_description',
                                  'detail', format('%s: %s %s no description, and %s takes none of %s pictures for this key frame; add a description to the style kit or character, or choose a key-frame model that takes reference pictures',
                                                   label, array_to_string(lost, ' and '),
                                                   case when cardinality(lost) = 1 then 'has' else 'have' end, kmodel,
                                                   case when cardinality(lost) = 1 then 'its' else 'their' end));
        elsif cap = 'edit' and stand is null then
          q := jsonb_build_object('priced', false, 'reason', 'source_unavailable',
                                  'detail', format('%s: an edit model is priced against a picture of this library; add one picture', label));
        else
          q := public.film_try_price(f.org_id, cap, kmodel, params);
        end if;
        -- 0264: the prompt the worker sends is the visual prompt plus the style guide (the kit's and the @characters' descriptions);
        -- one the model's limit refuses is refused here, with the characters to cut, never held and then refused by the worker.  -- 0264
        if coalesce((q ->> 'priced')::boolean, false) then  -- 0264
          q := coalesce(public.film_prompt_problem(f, label, kmodel, spec, sc.visual_prompt, sc.visual_prompt, true, slots), q);  -- 0264
        end if;  -- 0264
        ln := ln || jsonb_build_object('capability', cap,
                                       'params', (params - 'prompt' - 'negative_prompt' - 'source_asset_id')
                                                 || jsonb_strip_nulls(jsonb_build_object('quality', q -> 'quality')))
              || q;
      end if;
      lines := lines || jsonb_build_array(ln);
    elsif sc.first_frame = 'asset' and not public.film_asset_live(f.org_id, sc.first_frame_asset_id, 'image') then
      refusals := refusals || jsonb_build_array(jsonb_build_object(
        'line', 'scene', 'scene_id', sc.id, 'position', sc.position, 'reason', 'asset_not_usable',
        'detail', format('%s: its first frame is no longer in the library; choose another picture', label)));
      sub_ok := false;
    end if;
    if sc.last_frame = 'asset' and not public.film_asset_live(f.org_id, sc.last_frame_asset_id, 'image') then
      refusals := refusals || jsonb_build_array(jsonb_build_object(
        'line', 'scene', 'scene_id', sc.id, 'position', sc.position, 'reason', 'asset_not_usable',
        'detail', format('%s: its last frame is no longer in the library; choose another picture', label)));
      sub_ok := false;
    end if;

    -- The clip shots: shot 1 from the first frame, shots 2-3 extend from the shot before.
    select m.spec into spec from public.model_registry m where m.id = cmodel;
    -- 0235: the film's organization, so a platform admin's operator preview in the exempt organization passes (and nobody else's).
    bad := case when cmodel is not null then public.film_model_problem(cmodel, array['i2v'], label || ' clip_model', f.org_id) end;
    -- 0236: while the cut drops a clip's own sound (BR-SG-01), the priced sound option is refused by name, not sold to be dropped.
    if bad is null and sc.clip_params -> 'audio' = 'true'::jsonb  -- 0236
       and not coalesce((select s.clip_sound_kept from public.film_studio_settings s where s.id), false) then  -- 0236
      bad := jsonb_build_object('priced', false, 'reason', 'clip_sound_not_kept',  -- 0236
                                'detail', format('%s: clip sound is not yet kept in the final film; turn the scene''s sound option off', label));  -- 0236
    end if;  -- 0236
    -- 0264: a scene's own sound role (S2) is sold only where the film can keep it; the sentence names the fix (film_sound_problem).
    if bad is null and cmodel is not null and sc.sound_role is not null then  -- 0264
      bad := public.film_sound_problem(sc.sound_role, sc.clip_params, spec, cmodel, label);  -- 0264
    end if;  -- 0264
    target := ceil(sc.planned_seconds::numeric / sc.shot_count);
    select min(x::numeric) filter (where x::numeric >= target), max(x::numeric) into dur, longest
      from jsonb_array_elements_text(case when jsonb_typeof(spec -> 'durations_s') = 'array' then spec -> 'durations_s'
                                          else '[]'::jsonb end) x
     where x ~ '^[0-9]{1,3}(@@0264_BACKSLASH@@.[0-9]+)?$';
    for i in 1 .. sc.shot_count loop
      ln := jsonb_build_object('line', case when i = 1 then 'clip' else 'extend' end, 'scene_id', sc.id, 'position', sc.position,
                               'shot_index', i, 'model', cmodel, 'capability', 'i2v');
      if cmodel is null then
        q := jsonb_build_object('priced', false, 'reason', 'model_not_set', 'detail', format('%s: choose a clip model', label));
      elsif bad is not null then
        q := bad;
      elsif dur is null then
        q := jsonb_build_object('priced', false, 'reason', 'scene_too_long_for_model',
                                'detail', case when longest is null
                                               then format('%s: %s lists no clip lengths', label, cmodel)
                                               else format('%s: %s makes at most %s s a shot, and %s s over %s shots needs %s s; give the scene more shots or fewer seconds',
                                                           label, cmodel, longest, sc.planned_seconds, sc.shot_count, target) end);
      elsif stand is null then
        q := jsonb_build_object('priced', false, 'reason', 'source_unavailable',
                                'detail', format('%s: a clip is priced against a picture of this library; add one picture', label));
      else
        res := coalesce(sc.clip_params ->> 'resolution', f.resolution);
        params := jsonb_build_object('source_asset_id', stand, 'duration_s', dur)
                  || case when res is null then '{}'::jsonb else jsonb_build_object('resolution', res) end
                  || case when sc.clip_params ? 'audio' then jsonb_build_object('audio', sc.clip_params -> 'audio') else '{}'::jsonb end
                  || case when i = sc.shot_count and sc.last_frame <> 'none' then jsonb_build_object('end_asset_id', stand)
                          else '{}'::jsonb end
                  -- 0218: the words the take sends (0198: the scene's visual prompt, and its negative prompt when it has one), so the
                  -- clip model's own prompt limit and whether it takes a negative prompt are asked here, not by the worker after the hold.
                  || case when btrim(sc.visual_prompt) <> '' then jsonb_build_object('prompt', sc.visual_prompt) else '{}'::jsonb end
                  || case when btrim(sc.negative_prompt) <> '' then jsonb_build_object('negative_prompt', sc.negative_prompt)
                          else '{}'::jsonb end;
        -- 0264: a spoken scene's clip prompt carries its lines (film_clip_prompt), so the model's own limit is asked about those words.
        if sc.sound_role = 'dialogue' then  -- 0264
          params := params || jsonb_build_object('prompt', public.film_clip_prompt(sc.visual_prompt, sc.dialogue));  -- 0264
        end if;  -- 0264
        q := public.film_try_price(f.org_id, 'i2v', cmodel, params);
        -- 0264: and with the style guide the worker adds for the @characters (a clip carries no kit), in the slots the clip's first
        -- frame leaves for their pictures.  -- 0264
        if coalesce((q ->> 'priced')::boolean, false) then  -- 0264
          q := coalesce(public.film_prompt_problem(f, label, cmodel, spec, params ->> 'prompt', sc.visual_prompt, false,  -- 0264
                 case when jsonb_typeof(spec -> 'inputs' -> 'ref_capabilities') = 'array' and (spec -> 'inputs' -> 'ref_capabilities') ? 'i2v'  -- 0264
                           and jsonb_typeof(spec -> 'inputs' -> 'image_refs_max') = 'number'  -- 0264
                      then greatest((spec -> 'inputs' ->> 'image_refs_max')::numeric::integer - 1, 0) else 0 end), q);  -- 0264
        end if;  -- 0264
        -- The variant creative_price settled on (the model's pinned resolution, silent or with sound) is part of what was priced.
        ln := ln || jsonb_build_object('duration_s', dur,
                                       'params', (params - 'source_asset_id' - 'end_asset_id' - 'prompt' - 'negative_prompt')
                                                 || case when params ? 'end_asset_id' then '{"end_frame": true}'::jsonb else '{}'::jsonb end
                                                 || jsonb_strip_nulls(jsonb_build_object('resolution', q -> 'resolution',
                                                                                         'audio', q -> 'audio')));
      end if;
      lines := lines || jsonb_build_array(ln || q);
    end loop;

    -- The scene's subtotal: NULL when any of its lines is.
    select coalesce(bool_and((l ->> 'priced')::boolean), true) and sub_ok, sum((l ->> 'credits')::numeric)
      into sub_ok, sub
      from jsonb_array_elements(lines) l where l ->> 'scene_id' = sc.id::text;
    scenes_ := scenes_ || jsonb_build_array(jsonb_build_object(
      'scene_id', sc.id, 'position', sc.position, 'priced', sub_ok, 'credits', case when sub_ok then coalesce(sub, 0) end));
  end loop;
  if n_scenes = 0 then
    refusals := refusals || jsonb_build_array(jsonb_build_object('line', 'film', 'reason', 'no_scenes',
                                                                 'detail', 'the film has no scenes yet; add at least one'));
  end if;

  -- A reference that no longer exists is refused here, never dropped (0166: "the quote refuses it").
  if exists (select 1 from public.film_refs r where r.film_id = f.id
                and ((r.character_id is not null
                      and not exists (select 1 from public.characters c where c.id = r.character_id and c.org_id = r.org_id))
                     or (r.asset_id is not null and not public.film_asset_live(r.org_id, r.asset_id, 'image')))) then
    refusals := refusals || jsonb_build_array(jsonb_build_object('line', 'film', 'reason', 'reference_missing',
      'detail', 'a reference picture or character no longer exists; remove it or choose another'));
  end if;
  -- 0239: a character is all of its pictures (0166), and the take asks that every one is still in the library (film_take_job): a
  -- picture deleted since is refused here, by name, never priced and then refused at the take.
  if exists (select 1 from public.film_refs r
               join public.character_references cr on cr.character_id = r.character_id and cr.org_id = r.org_id
              where r.film_id = f.id and r.character_id is not null
                and not public.film_asset_live(r.org_id, cr.asset_id, 'image')) then
    refusals := refusals || jsonb_build_array(jsonb_build_object('line', 'film', 'reason', 'reference_missing',
      'detail', 'a picture of a reference character was deleted from the library; remove it from the character, or remove the character from the references'));
  end if;

  -- The narration: one film-level take of every scene's narration, at the voice model's rate as charged (see the header).
  select coalesce(sum(char_length(s.narration)), 0), min(s.narration) filter (where s.narration <> '')
    into chars, sample from public.film_scenes s where s.film_id = f.id;
  if chars > 0 then
    ln := jsonb_build_object('line', 'narration', 'scene_id', null, 'position', null, 'shot_index', 0,
                             'model', f.voice ->> 'model', 'capability', 'tts', 'quantity', chars);
    if f.voice is null then
      q := jsonb_build_object('priced', false, 'reason', 'voice_not_set', 'detail', 'the narration needs a voice; choose one');
    elsif f.voice ->> 'source' = 'channel' then
      q := jsonb_build_object('priced', false, 'reason', 'channel_voice_not_priced',
                              'detail', 'a channel''s own voice is not priced here; choose a voice for the film');
    else
      -- 0235: the film's organization, so a platform admin's operator preview in the exempt organization passes (and nobody else's).
      q := coalesce(public.film_model_problem(f.voice ->> 'model', array['tts'], 'voice.model', f.org_id),
                    public.film_try_price(f.org_id, 'tts', f.voice ->> 'model',
                                          jsonb_build_object('prompt', left(sample, (public.film_money_limits() ->> 'tts_sample_chars')::integer),
                                                             'voice_id', f.voice ->> 'voice_id')));
      if (q ->> 'priced')::boolean then
        credits := public.credits_round_up(round(chars * (q ->> 'credits_per_unit')::numeric, 6));
        -- One provider call carries at most tts_sample_chars characters, and the Studio charges each call its minimum.
        if credits > 0 then
          credits := greatest(credits, ceil(chars / (public.film_money_limits() ->> 'tts_sample_chars')::numeric)
                                       * (q ->> 'minimum')::numeric);
        end if;
        q := q || jsonb_build_object('quantity', chars, 'credits', credits,
                                     'params', jsonb_build_object('voice_id', f.voice ->> 'voice_id'));
      end if;
    end if;
    lines := lines || jsonb_build_array(ln || q);
  end if;

  -- The assembly (with the captions our own pipeline makes from the narration): film_assembly_minute times the planned minutes,
  -- rounded up. No row: unpriced, never 0.
  select coalesce(sum(s.planned_seconds), 0) into seconds from public.film_scenes s where s.film_id = f.id;
  minutes := greatest(ceil(seconds / 60.0)::integer, 1);
  select * into rate from public.credit_prices where unit = 'film_assembly_minute';
  ln := jsonb_build_object('line', 'assembly', 'scene_id', null, 'position', null, 'shot_index', null, 'model', null,
                           'capability', null, 'quantity', minutes, 'unit', 'film_assembly_minute', 'minimum', 0,
                           'includes', case when f.captions_mode = 'none' then '[]'::jsonb else '["captions"]'::jsonb end);
  if rate.unit is null then
    ln := ln || jsonb_build_object('priced', false, 'reason', 'unpriced',
      'detail', 'film assembly has no credit price yet; a platform admin sets film_assembly_minute on the Credits page');
  else
    ln := ln || jsonb_build_object('priced', true, 'credits_per_unit', rate.credits_per_unit * (1 + rate.margin),
      'credits', public.credits_round_up(round(minutes * rate.credits_per_unit * (1 + rate.margin), 6)));
  end if;
  lines := lines || jsonb_build_array(ln);
  -- An unpriced line says so in its own credits: null, never a missing key a client could read as 0.
  select jsonb_agg(case when (l ->> 'priced')::boolean then l else l || '{"credits": null}'::jsonb end order by o)
    into lines from jsonb_array_elements(lines) with ordinality t(l, o);

  for ln in select l from jsonb_array_elements(lines) l where not (l ->> 'priced')::boolean loop
    refusals := refusals || jsonb_build_array(jsonb_build_object(
      'line', ln ->> 'line', 'scene_id', ln -> 'scene_id', 'position', ln -> 'position', 'shot_index', ln -> 'shot_index',
      'reason', ln ->> 'reason', 'detail', ln ->> 'detail'));
  end loop;
  if jsonb_array_length(refusals) = 0 then
    select sum((l ->> 'credits')::numeric) into total from jsonb_array_elements(lines) l;
  else
    total := null;
  end if;

  return jsonb_build_object(
    'film_id', f.id, 'version', f.version, 'priced', total is not null, 'total', total,
    -- The token start_film must be handed back: the version and an md5 of exactly what was priced (jsonb text is canonical).
    'quote_id', case when total is not null
                     then format('fq-%s-%s', f.version,
                                 md5(jsonb_build_object('film', f.id, 'version', f.version, 'lines', lines, 'total', total)::text)) end,
    'lines', lines, 'scenes', scenes_, 'refusals', refusals,
    'planned_seconds', seconds, 'assembly_minutes', minutes);
end
$$$fp0264$, '@@0264_BACKSLASH@@', chr(92));
end
$fp$;
revoke all on function public.film_price(public.films) from public, anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────────────────
-- 4b. The pictures a film is queued with (review of live 0239, finding (b))
-- ───────────────────────────────────────────────────────────────────────────
alter table public.films add column if not exists ref_snapshot jsonb;
comment on column public.films.ref_snapshot is
  'Migration 0264: the reference pictures the film was last queued with (start_film, start_film_resume), written by the films_ref_snapshot trigger: {"scenes": {scene id: [film_take_job''s reference asset ids, in its order]}, "style": {"kit": {"id", "description", "refs": [asset ids]} | null, "characters": {character id: {"name", "description", "refs": [asset ids]}}}}. film_take_job sends a key frame these and hands the worker "style"; null = queued before 0264 (read live, as 0198 did). Internal: no API role reads it.';
revoke all (ref_snapshot) on public.films from public, anon, authenticated;

-- What film_take_job (0198) reads at take time, read at the moment the film is queued. "scenes": every scene's reference pictures
-- exactly as 0198's key-frame branch collects them (the film's and the scene's film_refs: a picture as itself, a character as all of
-- its pictures, ordered scene-specific last, then by position). "style": the style kit's pictures and every character an @name in
-- any scene's visual prompt names, each as all of its pictures in position order; creative_job_style still decides which of them
-- are live and readable, and the worker keeps only these (creative_style.restrict). A character is kept with its name and its
-- description as priced: the worker sends that description, not one edited after Start, and refuses a take whose @name no longer
-- names the snapshotted character (renamed, or deleted and made again: a new id) rather than leave it out of the take. The kit is
-- kept the same way, with its id and description: a key frame sends the kit's words that were priced, and a kit that is no longer
-- the one snapshotted is refused by name before the paid call.
create or replace function public.film_ref_snapshot(p_film public.films) returns jsonb
  language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'scenes', coalesce((
      select jsonb_object_agg(s.id::text, coalesce((
               select jsonb_agg(x.id order by x.o1, x.o2, x.o3) from (
                 select r.asset_id as id, (r.scene_id is not null)::int as o1, r.position as o2, 0 as o3
                   from public.film_refs r where r.film_id = p_film.id and (r.scene_id is null or r.scene_id = s.id) and r.asset_id is not null
                 union all
                 select cr.asset_id, (r.scene_id is not null)::int, r.position, cr.position
                   from public.film_refs r join public.character_references cr on cr.character_id = r.character_id and cr.org_id = r.org_id
                  where r.film_id = p_film.id and (r.scene_id is null or r.scene_id = s.id) and r.character_id is not null) x), '[]'::jsonb))
        from public.film_scenes s where s.film_id = p_film.id), '{}'::jsonb),
    'style', jsonb_build_object(
      -- null: the film names no kit (or one no longer its organization's, which the quote refused).
      'kit', (select jsonb_build_object('id', k.id, 'description', coalesce(k.description, ''),
                       'refs', coalesce(jsonb_agg(kr.asset_id order by kr.position) filter (where kr.asset_id is not null), '[]'::jsonb))
                from public.style_kits k left join public.style_kit_references kr on kr.kit_id = k.id and kr.org_id = p_film.org_id
               where k.id = p_film.style_kit_id and k.org_id = p_film.org_id
               group by k.id, k.description),
      'characters', coalesce((
        select jsonb_object_agg(c.id::text, jsonb_build_object('name', c.name, 'description', coalesce(c.description, ''),
                 'refs', coalesce((select jsonb_agg(cr.asset_id order by cr.position) from public.character_references cr
                                    where cr.character_id = c.id and cr.org_id = p_film.org_id), '[]'::jsonb)))
          from public.characters c
         where c.org_id = p_film.org_id
           and c.name in (select lower(m.x[1]) from public.film_scenes s,
                                 regexp_matches(coalesce(s.visual_prompt, ''), '(?:^|[^A-Za-z0-9_@])@([A-Za-z0-9_]{2,32})(?![A-Za-z0-9_])', 'g') as m(x)
                           where s.film_id = p_film.id)), '{}'::jsonb)))
$$;

-- start_film and start_film_resume (0215) both take the hold and then move the film to 'queued' in the same transaction, right after
-- film_price counted these pictures: one trigger on that move snapshots at both without replacing either body.
create or replace function public.films_ref_snapshot() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $$
begin
  new.ref_snapshot := public.film_ref_snapshot(new);
  return new;
end
$$;
drop trigger if exists films_ref_snapshot on public.films;
create trigger films_ref_snapshot before update of status on public.films for each row
  when (new.status = 'queued' and old.status is distinct from 'queued') execute function public.films_ref_snapshot();

revoke all on function public.film_ref_snapshot(public.films) from public, anon, authenticated, service_role;
revoke all on function public.films_ref_snapshot() from public, anon, authenticated, service_role;

-- 0198's film_take_job with the hunks marked -- 0264: a key frame's references are the snapshot's (still asked to be live, and at most
-- 16), and both answers hand the worker the style snapshot ('style_refs'). Everything else is 0198's, byte for byte.
create or replace function public.film_take_job(p_take uuid, p_worker text) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  t      public.film_takes := public.film_lock_take(p_take, p_worker);
  w      text := left(btrim(coalesce(p_worker, '')), 120);
  s      public.film_segments;
  f      public.films;
  sc     public.film_scenes;
  nb     public.film_scenes;
  j      public.creative_jobs;
  cap    text;
  jp     jsonb;
  first_ uuid;
  last_  uuid;
  parent uuid;
  rfs    uuid[] := '{}';
  narr   jsonb := null;
  msg    text;
  hint_  text;
begin
  select * into s from public.film_segments where id = t.segment_id;
  if t.status <> 'running' or s.status not in ('running', 'draining') then
    perform public.creative_refuse('take_not_running', format('the take is %s and its segment %s', t.status, s.status), 'NS409');
  end if;
  select * into f from public.films where id = t.film_id;
  if t.kind = 'narration' then
    select jsonb_agg(jsonb_build_object('scene_id', x.id, 'position', x.position, 'planned_seconds', x.planned_seconds,
                                        'narration', x.narration) order by x.position)
      into narr from public.film_scenes x where x.film_id = t.film_id;
  end if;
  if t.creative_job_id is not null then
    select * into j from public.creative_jobs where id = t.creative_job_id;
    -- Switched off (the platform's or the organization's switch): a job that never reached the vendor is not started now; one
    -- whose submit began may still be resumed and polled, so a task the vendor may be billing is never abandoned.
    if j.submit_started_at is null and j.provider_task_id is null and not public.film_studio_on_for(t.org_id) then
      perform public.creative_refuse('film_studio_disabled', 'Film Studio is switched off: no new take is sent', 'NS409');
    end if;
    -- A worker that took over the segment's lease (its predecessor died) takes over the take's live job with it: 0036's calls
    -- (advance, attach, finish) check the job's worker id (film_claim_segment already moved it; this covers a job the queue
    -- handed back). A job the creative queue handed back ('queued') is taken back as its claim would (polled when it has a task
    -- id). A job that ended stays ended.
    update public.creative_jobs
       set worker_id = w, heartbeat_at = now(), updated_at = now(),
           status = case when status = 'queued' then case when provider_task_id is not null then 'provider_pending' else 'running' end
                         else status end
     where id = t.creative_job_id and status in ('queued', 'running', 'provider_pending', 'processing', 'rendering');
    select * into j from public.creative_jobs where id = t.creative_job_id;
    return jsonb_build_object('ok', true, 'replayed', true, 'job_id', j.id, 'job_status', j.status, 'capability', j.capability,
                              'params', j.params, 'provider_task_id', j.provider_task_id,
                              'submit_started', j.submit_started_at is not null, 'job_worker', j.worker_id,
                              'inputs', public.film_take_inputs(t), 'narration', narr,
                              'style_refs', f.ref_snapshot -> 'style');  -- 0264: the kit's and @characters' pictures it was queued with
  end if;
  -- Switched off: no new job, so no new paid provider call (the same rule film_begin_take holds).
  if not public.film_studio_on_for(t.org_id) then
    perform public.creative_refuse('film_studio_disabled', 'Film Studio is switched off: no new take is sent', 'NS409');
  end if;
  if t.scene_id is not null then
    select * into sc from public.film_scenes where id = t.scene_id;
  end if;

  if t.kind = 'keyframe' then
    if not exists (select 1 from public.model_registry m where m.id = t.model and 't2i' = any (m.capabilities)) then
      return jsonb_build_object('ok', false, 'reason', 'bad_request',
        'detail', 'this key-frame model edits a picture and the scene names none to edit; choose a model that makes a picture from words');
    end if;
    cap := 't2i';
    -- 0264: a film queued since 0264 sends the pictures it was queued with (films.ref_snapshot, the films_ref_snapshot trigger), so a
    -- character given a picture after Start does not change the running film; they are still asked to be live, below.
    if f.ref_snapshot is not null then  -- 0264
      if not coalesce(f.ref_snapshot -> 'scenes' ? t.scene_id::text, false) then  -- 0264
        return jsonb_build_object('ok', false, 'reason', 'input_missing',  -- 0264
                                  'detail', 'the reference pictures this scene was started with are not recorded; once the film has stopped, start it again or resume it, which prices and records them again');  -- 0264
      end if;  -- 0264
      select coalesce(array_agg(x.v::uuid order by x.o), '{}') into rfs  -- 0264
        from jsonb_array_elements_text(f.ref_snapshot -> 'scenes' -> t.scene_id::text) with ordinality x(v, o);  -- 0264
    else  -- 0264: queued before 0264, so no snapshot: read now, as 0198 did (the film's history, not a quieter way to send something else)
    select coalesce(array_agg(x.id order by x.o1, x.o2, x.o3), '{}') into rfs from (
      select r.asset_id as id, (r.scene_id is not null)::int as o1, r.position as o2, 0 as o3
        from public.film_refs r where r.film_id = t.film_id and (r.scene_id is null or r.scene_id = t.scene_id) and r.asset_id is not null
      union all
      select cr.asset_id, (r.scene_id is not null)::int, r.position, cr.position
        from public.film_refs r join public.character_references cr on cr.character_id = r.character_id and cr.org_id = r.org_id
       where r.film_id = t.film_id and (r.scene_id is null or r.scene_id = t.scene_id) and r.character_id is not null) x;
    end if;  -- 0264
    if cardinality(rfs) > 16 or exists (select 1 from unnest(rfs) r(id) where not public.film_asset_live(t.org_id, r.id, 'image')) then
      return jsonb_build_object('ok', false, 'reason', 'input_missing',
                                'detail', 'a reference picture of this scene is gone or there are more than 16; edit the references');
    end if;
    jp := t.params || jsonb_build_object('prompt', sc.visual_prompt)
              || case when btrim(sc.negative_prompt) <> '' then jsonb_build_object('negative_prompt', sc.negative_prompt)
                      else '{}'::jsonb end;
  elsif t.kind in ('clip', 'extend') then
    cap := 'i2v';
    if t.kind = 'extend' then
      select x.id, x.result_last_frame_asset_id into parent, first_ from public.film_takes x
       where x.segment_id = t.segment_id and x.scene_id = t.scene_id and x.kind in ('clip', 'extend')
         and x.shot_index = t.shot_index - 1 and x.status = 'completed'
       order by x.attempt desc limit 1;
    elsif sc.first_frame = 'keyframe' then
      select x.result_asset_id into first_ from public.film_takes x
       where x.segment_id = t.segment_id and x.scene_id = t.scene_id and x.kind = 'keyframe' and x.status = 'completed'
       order by x.attempt desc limit 1;
    elsif sc.first_frame = 'asset' then
      first_ := sc.first_frame_asset_id;
    else
      select * into nb from public.film_scenes x where x.film_id = t.film_id and x.position < sc.position
       order by x.position desc limit 1;
      select x.result_last_frame_asset_id into first_ from public.film_takes x
       where x.segment_id = t.segment_id and x.scene_id = nb.id and x.kind in ('clip', 'extend')
         and x.shot_index = nb.shot_count and x.status = 'completed'
       order by x.attempt desc limit 1;
    end if;
    if t.params ? 'end_frame' then
      if sc.last_frame = 'asset' then
        last_ := sc.last_frame_asset_id;
      elsif sc.last_frame = 'next_keyframe' then
        select * into nb from public.film_scenes x where x.film_id = t.film_id and x.position > sc.position
         order by x.position limit 1;
        select x.result_asset_id into last_ from public.film_takes x
         where x.segment_id = t.segment_id and x.scene_id = nb.id and x.kind = 'keyframe' and x.status = 'completed'
         order by x.attempt desc limit 1;
      end if;
      if last_ is null or not public.film_asset_live(t.org_id, last_, 'image') then
        return jsonb_build_object('ok', false, 'reason', 'input_missing',
                                  'detail', 'the picture this shot must end on is not there; shoot it again');
      end if;
    end if;
    if first_ is null or not public.film_asset_live(t.org_id, first_, 'image') then
      return jsonb_build_object('ok', false, 'reason', 'input_missing',
                                'detail', 'the picture this shot starts from is not there; shoot the shot before it again');
    end if;
    jp := (t.params - 'end_frame') || jsonb_build_object('source_asset_id', first_, 'prompt', sc.visual_prompt)
              || case when btrim(sc.negative_prompt) <> '' then jsonb_build_object('negative_prompt', sc.negative_prompt)
                      else '{}'::jsonb end
              || case when last_ is not null then jsonb_build_object('end_asset_id', last_) else '{}'::jsonb end;
  elsif t.kind = 'narration' then
    cap := 'tts';
    -- 0117's guard reads every tts insert as a TEST (a voice still 'testing' passes for its owner); a film narrates for real, so
    -- the voice must be usable for 'use' by the person who started it.
    if not public.voice_usable_by(s.created_by, t.params ->> 'voice_id', t.org_id, f.channel_id, 'use') then
      return jsonb_build_object('ok', false, 'reason', 'voice_not_found',
                                'detail', 'the film''s voice is not one its starter may narrate with; pick another voice');
    end if;
    jp := t.params || jsonb_build_object('language', f.language);
  else
    return jsonb_build_object('ok', false, 'reason', 'bad_request', 'detail', format('a %s take is not made by this worker', t.kind));
  end if;

  begin
    insert into public.creative_jobs (org_id, kind, capability, mode, requested_model, params, status, worker_id, attempts,
                                      max_attempts, started_at, heartbeat_at, expires_at, payer, film_take_id, credit_unit, quantity,
                                      quoted_credits, requested_by)
    values (t.org_id, 'generate', cap, 'exact', t.model, jp, 'running', w, 1, 1, now(), now(),
            greatest(coalesce(s.deadline_at, now()), now()) + interval '2 hours', 'film', t.id, t.credit_unit, t.quantity, 0,
            s.created_by)
    returning * into j;
  exception when sqlstate '42501' then
    -- 0117's voice guard: the voice the film was priced with is not one its starter may use any more.
    get stacked diagnostics msg = message_text, hint_ = pg_exception_hint;
    if hint_ = 'voice_not_allowed' then
      return jsonb_build_object('ok', false, 'reason', 'voice_not_found',
                                'detail', 'the film''s voice is no longer available to the person who started it; pick another voice');
    end if;
    raise;
  end;
  update public.film_takes
     set creative_job_id = j.id, first_frame_asset_id = first_, last_frame_asset_id = last_, reference_asset_ids = rfs,
         parent_take_id = coalesce(parent, parent_take_id), prompt_final = left(jp ->> 'prompt', 8000), updated_at = now()
   where id = t.id
  returning * into t;
  -- 0264: a spoken scene's clip is sent its lines with the visual prompt (the worker's film_orchestrator.clip_prompt), so the  -- 0264
  -- clip records that prompt, not the visual prompt alone (rule 5); a clip only, as the worker (it refuses a spoken extend).  -- 0264
  if t.kind = 'clip' and sc.sound_role = 'dialogue' then  -- 0264
    update public.film_takes set prompt_final = left(public.film_clip_prompt(sc.visual_prompt, sc.dialogue), 8000)  -- 0264
     where id = t.id returning * into t;  -- 0264
  end if;  -- 0264
  return jsonb_build_object('ok', true, 'replayed', false, 'job_id', j.id, 'job_status', j.status, 'capability', cap,
                            'params', jp, 'provider_task_id', null, 'submit_started', false, 'job_worker', j.worker_id,
                            'inputs', public.film_take_inputs(t), 'narration', narr,
                              'style_refs', f.ref_snapshot -> 'style');  -- 0264: the kit's and @characters' pictures it was queued with
end
$$;


-- ───────────────────────────────────────────────────────────────────────────
-- 5. The end state, asserted inside the transaction
-- ───────────────────────────────────────────────────────────────────────────
do $$
declare
  got text;
  fn  text;
  r   text;
begin
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into got from pg_proc p
   where p.oid = 'public.film_save_scenes(public.films, jsonb)'::regprocedure;
  if got <> '420d937da2cb58700bfafb4e76394a12' then
    raise exception '0264 end state: film_save_scenes does not hold this file''s body (md5 %)', got;
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into got from pg_proc p
   where p.oid = 'public.film_price(public.films)'::regprocedure;
  if got <> '0a290ff6a655cbd2a930257027926892' then
    raise exception '0264 end state: film_price does not hold this file''s body (md5 %)', got;
  end if;
  select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into got from pg_proc p
   where p.oid = 'public.film_take_job(uuid, text)'::regprocedure;
  if got <> '0ed3dd0349a56bb0cd585e53c3e3953a' then
    raise exception '0264 end state: film_take_job does not hold this file''s body (md5 %)', got;
  end if;
  if not has_function_privilege('service_role', 'public.film_take_job(uuid, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.film_take_job(uuid, text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.film_take_job(uuid, text)', 'EXECUTE') then
    raise exception '0264 end state: film_take_job is not the worker''s alone (0198''s grants)';
  end if;
  if not exists (select 1 from pg_trigger g where g.tgrelid = 'public.films'::regclass and g.tgname = 'films_ref_snapshot'
                    and g.tgenabled = 'O' and not g.tgisinternal)
     or not exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'films'
                       and c.column_name = 'ref_snapshot' and c.data_type = 'jsonb' and c.is_nullable = 'YES' and c.column_default is null)
     or has_column_privilege('authenticated', 'public.films', 'ref_snapshot', 'SELECT')
     or has_column_privilege('anon', 'public.films', 'ref_snapshot', 'SELECT') then
    raise exception '0264 end state: films.ref_snapshot or its trigger is not what this file sets';
  end if;
  foreach fn in array array['public.film_save_scenes(public.films, jsonb)', 'public.film_price(public.films)',
                            'public.film_sound_problem(text, jsonb, jsonb, text, text)',
                            'public.film_prompt_problem(public.films, text, text, jsonb, text, text, boolean, integer)',
                            'public.film_ref_snapshot(public.films)', 'public.films_ref_snapshot()'] loop
    if not exists (select 1 from pg_proc p where p.oid = fn::regprocedure and p.prosecdef
                      and p.proconfig @> array['search_path=public, pg_temp']) then
      raise exception '0264 end state: % is not security definer with a pinned search_path', fn;
    end if;
  end loop;
  foreach fn in array array['public.film_save_scenes(public.films, jsonb)', 'public.film_price(public.films)',
                            'public.film_sound_problem(text, jsonb, jsonb, text, text)', 'public.film_dialogue(jsonb, text)',
                            'public.film_dialogue_prompt(jsonb)', 'public.film_clip_prompt(text, jsonb)',
                            'public.film_prompt_problem(public.films, text, text, jsonb, text, text, boolean, integer)',
                            'public.film_ref_snapshot(public.films)', 'public.films_ref_snapshot()'] loop
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
      if has_function_privilege(r, fn, 'EXECUTE') then
        raise exception '0264 end state: % is executable by %', fn, r;
      end if;
    end loop;
    if exists (select 1 from pg_proc p where p.oid = fn::regprocedure
                  and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0))) then
      raise exception '0264 end state: % is executable by PUBLIC', fn;
    end if;
  end loop;
  foreach r in array array['anon', 'authenticated'] loop
    if has_column_privilege(r, 'public.film_scenes', 'sound_role', 'SELECT') or has_column_privilege(r, 'public.film_scenes', 'sound_role', 'UPDATE')
       or has_column_privilege(r, 'public.film_scenes', 'sound_role', 'INSERT') or has_column_privilege(r, 'public.film_scenes', 'dialogue', 'SELECT')
       or has_column_privilege(r, 'public.film_scenes', 'dialogue', 'UPDATE') or has_column_privilege(r, 'public.film_scenes', 'dialogue', 'INSERT') then
      raise exception '0264 end state: % can read or write film_scenes.sound_role or dialogue', r;
    end if;
  end loop;
  if (select count(*) from information_schema.columns c where c.table_schema = 'public' and c.table_name = 'film_scenes'
        and ((c.column_name = 'sound_role' and c.data_type = 'text') or (c.column_name = 'dialogue' and c.data_type = 'jsonb'))
        and c.is_nullable = 'YES' and c.column_default is null) <> 2 then
    raise exception '0264 end state: film_scenes.sound_role (text) and dialogue (jsonb) are not both nullable with no default';
  end if;
  if not exists (select 1 from pg_constraint c where c.conrelid = 'public.film_scenes'::regclass and c.conname = 'film_scenes_sound_check'
                    and c.contype = 'c' and c.convalidated) then
    raise exception '0264 end state: film_scenes_sound_check is missing';
  end if;
  if public.film_clip_prompt('A kitchen at dawn.', '[{"speaker": "Aziz", "line": "Salom, dada!", "lang": "uz"}, {"speaker": "Dad", "line": "Hi.", "lang": "en"}]'::jsonb)
     <> 'A kitchen at dawn.' || chr(10) || 'Aziz says in Uzbek: "Salom, dada!" Dad says in English: "Hi."'
     or public.film_clip_prompt('A kitchen at dawn.', null) <> 'A kitchen at dawn.' then
    raise exception '0264 end state: film_clip_prompt does not write the lines as modules/film_orchestrator.py does';
  end if;
  -- film_dialogue's speaker class ([[:alpha:]]) reads letters by the database's character type: under LC_CTYPE C no letter outside
  -- ASCII is one, so every Cyrillic, Uzbek-apostrophe, accented or Han name would be refused. Fail the apply, not the person.
  if 'Отецʻ José 李雷' !~ ('^[[:alpha:][:digit:] .' || chr(699) || chr(700) || chr(8217) || chr(768) || '-' || chr(879) || '-]+$') then
    raise exception '0264 end state: this database''s character type (datctype %) does not read Cyrillic, accented or Han letters as letters, so every such speaker name would be refused; apply on a database whose LC_CTYPE is a UTF-8 locale (live is en_US.UTF-8)',
      (select d.datctype from pg_database d where d.datname = current_database());
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- Verify (run after applying; every column should read true)
-- ───────────────────────────────────────────────────────────────────────────
-- select
--   (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--     where oid = 'public.film_save_scenes(public.films, jsonb)'::regprocedure) = '420d937da2cb58700bfafb4e76394a12' as save_scenes_is_0264s,
--   (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--     where oid = 'public.film_price(public.films)'::regprocedure) = '0a290ff6a655cbd2a930257027926892' as film_price_is_0264s,
--   (select md5(regexp_replace(prosrc, '[[:space:]]+', ' ', 'g')) from pg_proc
--     where oid = 'public.film_take_job(uuid, text)'::regprocedure) = '0ed3dd0349a56bb0cd585e53c3e3953a' as film_take_job_is_0264s,
--   exists (select 1 from pg_trigger where tgrelid = 'public.films'::regclass and tgname = 'films_ref_snapshot') as snapshot_trigger_on,
--   not has_column_privilege('authenticated', 'public.films', 'ref_snapshot', 'SELECT') as snapshot_not_member_readable,
--   (select count(*) from public.film_scenes where sound_role is not null or dialogue is not null) = 0 as no_scene_has_a_role_yet,
--   not has_column_privilege('authenticated', 'public.film_scenes', 'dialogue', 'SELECT')
--     and not has_column_privilege('authenticated', 'public.film_scenes', 'dialogue', 'UPDATE')
--     and not has_column_privilege('anon', 'public.film_scenes', 'dialogue', 'SELECT') as lines_not_api_readable_or_writable,
--   not has_function_privilege('authenticated', 'public.film_dialogue(jsonb, text)', 'EXECUTE')
--     and not has_function_privilege('authenticated', 'public.film_sound_problem(text, jsonb, jsonb, text, text)', 'EXECUTE')
--     and not has_function_privilege('service_role', 'public.film_price(public.films)', 'EXECUTE') as helpers_internal,
--   (select clip_sound_kept from public.film_studio_settings where id) as clip_sound_kept_turned_on_by_the_owner;
