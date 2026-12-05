-- 0275_ai_chat_failure_forgiveness.sql — a failure on our side or the vendor's never costs the person a Nightshift AI turn, and a
-- failed turn says why (Brain M1; docs/studio/NIGHTSHIFT_AI.md).
--
-- *** NOT APPLIED LIVE. *** Number 0275, assigned by the coordinator.
--
-- EVIDENCE (read-only, live, before this file): ai_chat_calls held 5 rows; one ended `vendor_error` with tokens_out 0, and it took
--   the person's turn. 0199's ai_chat_used forgives only not_sent, not_configured, vendor_refused and refused; the Free trial
--   (ai_chat_trial_left) and the person's own daily count (ai_chat_reserve_turn, 0232's body) count every outcome. Nothing stored WHY
--   a call failed: lib/server/brain/llm.ts classifies each failure (vendor_auth, vendor_quota, timeout, ...), and the turn route
--   recorded all of them as vendor_error and answered the panel "unavailable", with no remedy and no Retry it could trust.
--
-- WHY A ZERO-OUTPUT FAILURE COSTS NOTHING. The owner's standing rule: a failure on our side or the vendor's never costs the user. And
--   the vendors do not bill it either: an errored (4xx/5xx) or blocked request is not charged, input or output, though it still counts
--   against the vendor's own rate quota (https://aistudio.google.com/docs/billing, FAQ "Am I charged for failed, blocked, or canceled
--   requests?"). A failure that REPORTED output tokens was billed, so it stays charged.
--
-- CHANGE (additive):
--   * ai_chat_calls.error_code: a closed code, only on a vendor_error row (CHECK). The set is every LlmFailure name that the routes
--     finish as vendor_error (app/api/brain/turn, lib/server/brain/plan.ts, film-plan.ts: anything but not_configured, vendor_refused
--     and output_too_long): vendor_auth, vendor_quota, vendor_rate_limited, vendor_unavailable, timeout, model_not_found,
--     vendor_region, vendor_error, fake_vendor_unflagged. Nothing is mapped onto another name.
--   * ai_chat_call_failure(call, code): NEW, SECURITY DEFINER. Sets the code once, on the caller's own call, only when it already
--     ended vendor_error, has no code yet, and finished in the last 15 minutes. Refused by name otherwise (call_not_found,
--     call_not_failed, call_already_labeled, call_label_expired, invalid_params). ai_chat_finish_turn is NOT touched (another branch
--     replaces its body): the route labels right after its finish. The code is the panel's remedy and the owner's reading; it decides
--     nothing about charging, so a member who labels their own call by RPC changes only what they are told.
--   * ai_chat_call_charged(outcome, tokens_out, created_at): NEW, the ONE predicate of what costs the person a turn. Not charged,
--     and nothing else: not_configured (this server has no key for the model: nothing was sent); vendor_error with no output
--     (coalesce(tokens_out, 0) = 0: unknown is read as none, because a failure whose answer was lost is ours, never the person's);
--     and a call still pending 600 seconds after the database created it (an orphan of a crashed or killed request). not_sent,
--     refused and vendor_refused stay CHARGED: a refusal is a vendor call that was made, and a not_sent finished by hand stores a
--     message (Lens L-M3 on this file; 0232 counted all three for the person, Breach on 0199 kept them on the trial). So a
--     legitimate not_sent (the route found nothing to send) counts against the person's daily limit, as it did under 0232.
--     Its clock is the database's now() against created_at, which only the column default writes (no API role can write the
--     table, and no argument of any function sets it): no request, client or route parameter can shorten the interval.
--   * ai_chat_forgiven_by(user): NEW, internal. A person's forgiven rows in 24 hours, keyed on user_id alone (every conversation,
--     workspace and channel of theirs).
--   * ai_chat_ceiling_by(user): NEW, internal. What the ceiling on forgiven calls counts: the forgiven rows AND the person's calls
--     still pending (in flight), in 24 hours, on user_id alone. A pending call is charged while in flight, so without it a member
--     could hold many calls in flight under the ceiling and then finish every one vendor_error by RPC, landing near twice the
--     ceiling (Breach BR-M1-01). ai_chat_forgiven_by does NOT count pending: it is what is taken off the charged count.
--   * THE INTERVAL, 600 s: app/api/brain/turn and app/api/brain/film both declare maxDuration = 300, the longest a request may hold a
--     pending call (a single vendor call is cut at 150 s, lib/server/brain/llm.ts TIMEOUT_MS; 0211's lease ends at 320 s). The
--     self-hosted server does not enforce maxDuration, and the proxy's timeout closes only the browser's connection, not the work,
--     which still finishes its call; only a killed server leaves one pending, so the interval is twice maxDuration. A call
--     forgiven too early that is finished later is judged by its finished outcome again (the predicate is computed, never stored), so
--     the cost of a short interval is a moment of under-counting; the cost of a long one is a crashed turn charged longer.
--   * Six bodies replaced, each the earlier one verbatim plus inserted lines that open with a 0275 comment (md5 guard below):
--       ai_chat_used (0199)           keeps 0199's workspace exemption (not_sent, not_configured, vendor_refused and refused do
--                                     not use the workspace's cap: tests/security/test_sec_ai_chat_lens.py) and also leaves out
--                                     what ai_chat_call_charged does not charge;
--       ai_chat_trial_left (0199)     counts what ai_chat_call_charged charges, one rule: not_sent, vendor_refused and refused stay
--                                     counted on the Free trial, as Breach on 0199 pinned
--                                     (tests/security/test_sec_breach_lens_0199.py).
--                                     A vendor_error finished by hand is forgiven like a real one and meets the ceiling below;
--       ai_chat_reserve_turn (0232)   the person's daily count and their held count are charged calls only; a NEW ceiling:
--                                     ai_chat_ceiling_by (forgiven plus in flight) >= per_user_daily refuses `chat_model_failing`
--                                     (NS503, detail failed=F in_flight=P limit=M until=T, T the moment the oldest counted row is
--                                     24 hours old, UTC ISO; the remedy is to wait). The platform's global_daily keeps counting
--                                     EVERY row: it is the platform's own brake (Atlas's decision);
--       ai_chat_plan_begin (0226)     user_left on charged calls only; the same ceiling refused before the lease is written;
--       ai_chat_film_plan_begin (0232) the person's charged count on charged calls only; the same ceiling refused under the person's
--                                     lock, before any turn is reserved (Lens L-L6);
--       brain_private.ai_chat_research_attempt (0261)  adds `reason` (the code, `interrupted` for an orphan, else the outcome) and
--                                     `charged`; an orphaned pending call reads `unanswered`, never `pending` for good. The public
--                                     invoker wrapper and both grants stay as 0261 left them.
--
-- WHAT IS DELIBERATELY STILL COUNTED: a vendor_error that reported output tokens (billed); invalid_output and output_too_long (the
--   vendor answered and was paid); not_sent, refused and vendor_refused for the person and on the trial; every row in the platform's
--   global daily count; and the forgiven rows, with the calls in flight, in their own per-person ceiling. 0211's and 0232's sweeps
--   finish an expired plan's pending calls as vendor_error with unknown tokens: forgiven by the same rule, as the orphans they are.
--
-- WHAT THE APP DOES (command-center/app/api/brain/turn/route.ts, lib/server/brain/plan.ts, film-plan.ts, call-failure.ts): after
--   finishing a call vendor_error it calls ai_chat_call_failure with the closed code. A failed label is logged (the code and the
--   database's refusal word, never a key) and the turn goes on: the code is lost, the forgiveness is not (it does not depend on it).
--   The quota it answers is re-read from ai_chat_quota after the finish, and "not charged" is said only when the database says so
--   (ai_chat_call_failure's `charged`). Before this file is applied the function and the column are missing (PGRST202 / 42883 /
--   42703): the call is still finished vendor_error, the quota re-read shows it counted, and nothing claims it was free.
--
-- GUARD (md5 of the body, whitespace runs read as one space, regexp_replace(prosrc, '[[:space:]]+', ' ', 'g'), as 0232 folds them;
--   this file takes the earlier body or its own, and refuses any other):
--   public.ai_chat_used                        fe5ef9dd20a20de48d022406e2621fb3 (0199) -> f1c1d2f8e06847e01e49470088754e9a
--   public.ai_chat_trial_left                  ec3fc5ff3303d80274626a4b31a6ea2d (0199) -> ec404312dedda396de901cee42e85ccf
--   public.ai_chat_reserve_turn                3a54f4b6d57d159d18b5ba8b33e2183b (0232) -> 2e8a8d3793cf62472f6f7e57f82bcde2
--   public.ai_chat_plan_begin                  2002d73eb60ad129f7318416ba560da6 (0226) -> 6627c878c63242bce632b24c9f5eebc3
--   public.ai_chat_film_plan_begin             743606973b9bdb655a151d5e43cfae47 (0232) -> 6b62ef5c0b30e77b986543d2fb241693
--   brain_private.ai_chat_research_attempt     718cb9c97eb2fd030f52b883a8470d86 (0261) -> dd9548480ff4b02b7389d39a636f7620
--   ai_chat_finish_turn is not guarded and not replaced: this file only relies on its signature.
--
-- NO BACKSLASH in this file or its rollback (an apply tool can rewrite escape sequences). ai_chat_reserve_turn's two E'' character
--   lists are written as 0232 wrote them: an EXECUTE whose backslashes are the token <0275:backslash>, turned back into chr(92).
--
-- REPLAY. This file replays onto itself. Re-running 0261 applies silently and puts 0261's research body back: apply this file again
--   after. Re-running 0226 or 0232 FAILS LOUDLY (their guards refuse this file's ai_chat_reserve_turn, ai_chat_plan_begin and
--   ai_chat_film_plan_begin): take this file out first with its rollback, then that file, then this one again.
--   Re-running 0199 is the dangerous one (Breach BR-M1-02): it has no guard, applies silently, and reverts, among others,
--   ai_chat_reserve_turn, ai_chat_start and ai_chat_quota to 0199's own bodies (no 0226 seat rule, no 0232 holds, no ceiling of
--   this file), with ai_chat_used and ai_chat_trial_left. No migration or rollback restores them: this file then refuses (its guard
--   finds 0199's ai_chat_reserve_turn), and its rollback refuses the bodies it did not write. Recovery is by hand: put back each of
--   those functions from the latest file that defines it (0226 or 0232, then this one), then apply this file.
--
-- REQUIRES 0199, 0211, 0226, 0232, 0261. Undo: docs/sql/rollback_0275_ai_chat_failure_forgiveness.sql (owner-applied).
--
-- NOT CHANGED: every price, hold, credit, film and publish rule (CLAUDE.md rules 2 and 3); every cap's value; the platform's global
--   daily limit; ai_chat_finish_turn.
--
-- APPLY AS ONE TRANSACTION (the Supabase SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1).

set local lock_timeout = '5s';

do $$
declare
  r record;
  h text;
begin
  if to_regclass('public.ai_chat_calls') is null or to_regclass('public.ai_chat_film_plan_leases') is null
     or to_regprocedure('public.ai_chat_film_plan_begin(uuid, uuid, integer)') is null then
    raise exception '0275 needs 0199 (ai_chat_calls) and 0232 (ai_chat_film_plan_leases, ai_chat_film_plan_begin): apply them first';
  end if;
  if to_regprocedure('public.ai_chat_finish_turn(uuid, text, integer, integer, text, jsonb, jsonb, text, jsonb, jsonb)') is null
     or to_regprocedure('public.creative_refuse(text, text, text)') is null then
    raise exception '0275 needs ai_chat_finish_turn (0199) and creative_refuse (0036)';
  end if;
  for r in select * from (values
      ('public.ai_chat_used(uuid)', 'fe5ef9dd20a20de48d022406e2621fb3', 'f1c1d2f8e06847e01e49470088754e9a'),
      ('public.ai_chat_trial_left(uuid)', 'ec3fc5ff3303d80274626a4b31a6ea2d', 'ec404312dedda396de901cee42e85ccf'),
      ('public.ai_chat_reserve_turn(uuid, text, boolean, text)', '3a54f4b6d57d159d18b5ba8b33e2183b', '2e8a8d3793cf62472f6f7e57f82bcde2'),
      ('public.ai_chat_plan_begin(uuid, bigint, integer)', '2002d73eb60ad129f7318416ba560da6', '6627c878c63242bce632b24c9f5eebc3'),
      ('public.ai_chat_film_plan_begin(uuid, uuid, integer)', '743606973b9bdb655a151d5e43cfae47', '6b62ef5c0b30e77b986543d2fb241693'),
      ('brain_private.ai_chat_research_attempt(uuid, text, text)', '718cb9c97eb2fd030f52b883a8470d86', 'dd9548480ff4b02b7389d39a636f7620')) v(sig, was, now_) loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(r.sig);
    if h is null then
      raise exception '0275 found no % : apply 0199, 0226, 0232 and 0261 first', r.sig;
    end if;
    if h <> all (array[r.was, r.now_]) then
      raise exception '0275 found % with an unknown body (md5 %): changed by hand or by another branch? compare before applying', r.sig, h;
    end if;
  end loop;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- The failure's code
-- ───────────────────────────────────────────────────────────────────────────

alter table public.ai_chat_calls add column if not exists error_code text;
comment on column public.ai_chat_calls.error_code is
  'Migration 0275: why a vendor_error call failed, a closed code (lib/server/brain/llm.ts LlmFailure). Set once by ai_chat_call_failure. It decides nothing about charging (ai_chat_call_charged).';

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.ai_chat_calls'::regclass and conname = 'ai_chat_calls_error_code_check') then
    alter table public.ai_chat_calls add constraint ai_chat_calls_error_code_check check (
      error_code is null
      or (outcome = 'vendor_error'
          and error_code in ('vendor_auth', 'vendor_quota', 'vendor_rate_limited', 'vendor_unavailable', 'timeout', 'model_not_found',
                             'vendor_region', 'vendor_error', 'fake_vendor_unflagged')));
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- The one predicate, and the person's forgiven count
-- ───────────────────────────────────────────────────────────────────────────

-- Whether a call costs the person a turn. STABLE (now()). The interval and its reason: this file's header, THE INTERVAL.
create or replace function public.ai_chat_call_charged(p_outcome text, p_tokens_out integer, p_created_at timestamptz) returns boolean
  language sql stable set search_path = pg_catalog, pg_temp as $$
  select not (p_outcome = 'not_configured'
              or (p_outcome = 'vendor_error' and coalesce(p_tokens_out, 0) = 0)
              or (p_outcome = 'pending' and p_created_at < now() - interval '600 seconds'))
$$;

-- A person's forgiven calls in the last 24 hours, every conversation, workspace and channel of theirs: user_id is the only key, so
-- opening a new chat or another workspace never resets it.
create or replace function public.ai_chat_forgiven_by(p_user uuid) returns integer
  language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::integer from public.ai_chat_calls c
   where c.user_id = p_user and c.created_at > now() - interval '24 hours'
     and not public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at)
$$;

-- What the ceiling on forgiven calls counts: a person's forgiven calls AND their calls still in flight (pending), in the last 24
-- hours, on user_id alone. A pending call is charged while in flight, so a ceiling on forgiven calls alone let a member hold many
-- under it and then finish them all vendor_error by RPC (Breach BR-M1-01). An orphaned pending call is both, counted once.
create or replace function public.ai_chat_ceiling_by(p_user uuid) returns integer
  language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::integer from public.ai_chat_calls c
   where c.user_id = p_user and c.created_at > now() - interval '24 hours'
     and (c.outcome = 'pending' or not public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at))
$$;

-- The route's label of its own failed call: once, its own, a vendor_error, within 15 minutes of the finish. Answers whether the
-- database charges the call, so the route says "not charged" only on the database's word.
create or replace function public.ai_chat_call_failure(p_call uuid, p_code text) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  c public.ai_chat_calls;
begin
  if v_user is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if p_code is null or p_code not in ('vendor_auth', 'vendor_quota', 'vendor_rate_limited', 'vendor_unavailable', 'timeout',
                                      'model_not_found', 'vendor_region', 'vendor_error', 'fake_vendor_unflagged') then
    perform public.creative_refuse('invalid_params', 'unknown failure code');
  end if;
  -- Another person's call reads exactly as a call that does not exist.
  select * into c from public.ai_chat_calls x where x.id = p_call and x.user_id = v_user for update;
  if not found then
    perform public.creative_refuse('call_not_found', 'no such call', 'NS404');
  end if;
  if c.outcome <> 'vendor_error' then
    perform public.creative_refuse('call_not_failed', 'only a call that ended vendor_error takes a failure code', 'NS409');
  end if;
  if c.error_code is not null then
    perform public.creative_refuse('call_already_labeled', 'this call already has its failure code', 'NS409');
  end if;
  -- The label is the finishing request's own act, right after its finish; an old row is history, not relabelled.
  if c.finished_at is null or c.finished_at < now() - interval '15 minutes' then
    perform public.creative_refuse('call_label_expired', 'a failure code is set within 15 minutes of the finish', 'NS409');
  end if;
  update public.ai_chat_calls set error_code = p_code where id = c.id;
  return jsonb_build_object('call_id', c.id, 'error_code', p_code,
                            'charged', public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at));
end
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- ai_chat_trial_left and ai_chat_used (0199's bodies, marked 0275 lines)
-- ───────────────────────────────────────────────────────────────────────────

-- The Free plan (plans.is_default): the trial messages left in the workspace's whole life. 0275: what ai_chat_call_charged charges,
-- one rule (it charges the three outcomes Breach on 0199 kept on the trial).
create or replace function public.ai_chat_trial_left(p_org uuid) returns integer
  language sql stable security definer set search_path = public, pg_temp as $$
  select case when public.org_plan_internal(p_org) is distinct from (select p.id from public.plans p where p.is_default limit 1) then 0
              else greatest(0, (select trial_messages from public.ai_chat_settings where id)
                               - (select count(*)::integer from public.ai_chat_calls c where c.org_id = p_org
                                    -- Every outcome uses the trial: a refusal on Free is a paid vendor call, and a call a member
                                    -- finishes by hand as not_sent still stores their message (Breach on 0199: both kept the trial).
                                    -- 0275: a turn the vendor or this server failed to answer (ai_chat_call_charged: a
                                    -- vendor_error with no output, an orphaned call, not_configured) is not one the workspace
                                    -- used. The predicate charges the outcomes the comment above names, as Breach on 0199
                                    -- pinned (tests/security/test_sec_breach_lens_0199.py), so it is the one rule here. A
                                    -- vendor_error finished by hand meets ai_chat_reserve_turn's ceiling on forgiven calls.
                                    and public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at)
                                    )) end
$$;

-- The workspace's turns in the last 24 hours that cost a turn (0275: ai_chat_call_charged).
create or replace function public.ai_chat_used(p_org uuid) returns integer
  language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::integer from public.ai_chat_calls c where c.org_id = p_org and c.created_at > now() - interval '24 hours'
     and c.outcome not in ('not_sent', 'not_configured', 'vendor_refused', 'refused')
     -- 0275: and only what ai_chat_call_charged charges: a vendor failure with no output and a call orphaned by a crashed route
     -- cost the person nothing either (the owner's rule: a failure on our side or the vendor's never costs the user).
     and public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at)
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- ai_chat_reserve_turn (0232's body, marked 0275 hunks)
-- ───────────────────────────────────────────────────────────────────────────

-- This body holds a backslash. A backslash can be rewritten on its way through an apply tool, so this file holds none: the statement
-- is run through EXECUTE, each backslash spelled <0275:backslash> and turned back into chr(92). Its source is 0232's plus the hunks.
do $bs0275$
begin
  execute replace($fn0275$create or replace function public.ai_chat_reserve_turn(p_session uuid, p_text text, p_retry boolean default false,
                                                      p_request_id text default null) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  s public.ai_chat_sessions;
  v_max integer;
  v_cap integer;
  v_used integer;
  v_call uuid;
  -- 0232: what the workspace's running film plans still hold (ai_chat_reserved), read after this turn's own take below.
  v_res integer;
  -- Every whitespace a person can type, not only spaces (Breach: a message of tabs and newlines took a turn), and the invisible ones
  -- (zero-width, word joiner, BOM) removed first, so a message of NBSPs or zero-width spaces is empty (Lens on 0199).
  -- Breach on 0199 added the rest that render as nothing: soft hyphen, joiners, bidi marks, variation selectors, tags, fillers.
  v_text text := btrim(regexp_replace(coalesce(p_text, ''),
                         E'[<0275:backslash>u00AD<0275:backslash>u034F<0275:backslash>u180E<0275:backslash>u200B-<0275:backslash>u200F<0275:backslash>u202A-<0275:backslash>u202E<0275:backslash>u2060-<0275:backslash>u2064<0275:backslash>uFEFF<0275:backslash>uFE00-<0275:backslash>uFE0F<0275:backslash>U000E0000-<0275:backslash>U000E007F]', '', 'g'),
                       E' <0275:backslash>t<0275:backslash>r<0275:backslash>n<0275:backslash>f<0275:backslash>u0085<0275:backslash>u00A0<0275:backslash>u115F<0275:backslash>u1160<0275:backslash>u1680<0275:backslash>u2000<0275:backslash>u2001<0275:backslash>u2002<0275:backslash>u2003<0275:backslash>u2004<0275:backslash>u2005<0275:backslash>u2006<0275:backslash>u2007<0275:backslash>u2008<0275:backslash>u2009<0275:backslash>u200A<0275:backslash>u2028<0275:backslash>u2029<0275:backslash>u202F<0275:backslash>u205F<0275:backslash>u2800<0275:backslash>u3000<0275:backslash>u3164<0275:backslash>uFFA0' || chr(11));
  st public.ai_chat_settings;
  -- 0275: the person's forgiven calls and what their ceiling counts (forgiven plus in flight), each read once under their lock.
  v_failed integer;
  v_ceiling integer;
begin
  if v_user is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  select * into s from public.ai_chat_sessions where id = p_session and created_by = v_user;
  if not found or not public.is_org_member(s.org_id, 'editor') then
    perform public.creative_refuse('session_not_found', 'no such conversation', 'NS404');
  end if;
  -- 0226 (the owner's decision, 22 Nov; 0215's is_org_spender): spending an organization's credits takes a seat in it. 0043's
  -- accessible_org_ids makes a platform owner or admin an admin of every organization; that stays read-only support access. In the
  -- exempt organization the credits are the platform's own, so its platform owner or admin may, as before. Before the turn is checked, the organization's lock is taken, or the cap or the trial is counted.
  if not public.is_org_spender(s.org_id, 'editor') then
    perform public.creative_refuse('not_a_member', 'you are not an owner, admin or editor member of this workspace; ask the workspace''s owner to add you as a member', 'NS400');
  end if;
  if s.step = 'created' then
    perform public.creative_refuse('session_closed', 'this plan was handed off; start a new conversation', 'NS409');
  end if;
  if p_request_id is not null and p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' then
    perform public.creative_refuse('invalid_params', 'a request id is 8 to 64 letters, digits, - or _');
  end if;
  select * into st from public.ai_chat_settings where id;
  v_max := st.max_input_chars;
  if coalesce(p_retry, false) then
    if (select m.role from public.ai_chat_messages m where m.session_id = s.id order by m.id desc limit 1) is distinct from 'user' then
      perform public.creative_refuse('nothing_to_retry', 'the last message was answered', 'NS409');
    end if;
  elsif v_text = '' then
    perform public.creative_refuse('invalid_params', 'say something first');
  end if;
  if char_length(v_text) > coalesce(v_max, 2000) then
    perform public.creative_refuse('message_too_long', format('at most %s characters', coalesce(v_max, 2000)));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_chat:' || s.org_id::text, 0));
  -- The same press again (a network retry): answered as a duplicate, with nothing written (under the lock: two copies racing find
  -- each other, and the unique index is the last word).
  -- The refusal names the conversation the first copy went to: a retried Start finds its own (Lens on 0199).
  if p_request_id is not null and exists (select 1 from public.ai_chat_calls c where c.user_id = v_user and c.request_id = p_request_id) then
    perform public.creative_refuse('duplicate_request',
      coalesce((select c.session_id::text from public.ai_chat_calls c where c.user_id = v_user and c.request_id = p_request_id), ''), 'NS409');
  end if;
  -- 0232 (a film plan reserves its turns at begin, ai_chat_film_plan_begin): a turn of a conversation whose film plan is running is
  -- taken out of that plan's reservation BEFORE the caps below are read, so the turn is counted once: one fewer reserved now, one
  -- more charged once its call is written below. Past its reservation (taken above reserved) it is counted on top, as any other.
  -- The conversation's row first: ai_chat_plan_end locks the conversation and then the film lease, so this takes them in the same
  -- order and the two cannot deadlock. A refusal below rolls the take back with everything else.
  perform 1 from public.ai_chat_sessions x where x.id = s.id for update;
  update public.ai_chat_film_plan_leases fl set taken = fl.taken + 1
   where fl.session_id = s.id and fl.created_by = v_user and fl.state = 'running' and fl.expires_at > now();
  v_cap := public.ai_chat_cap(s.org_id);
  v_used := public.ai_chat_used(s.org_id);
  if v_cap is null then
    -- The lifetime trial, counted under the same workspace lock as the cap (two tabs cannot both take the last one).
    if public.ai_chat_trial_left(s.org_id) = 0 then
      perform public.creative_refuse('chat_plan_required', 'Nightshift AI is on the Plus, Pro and Business plans', 'NS402');
    end if;
  elsif v_cap = 0 then
    perform public.creative_refuse('chat_plan_required', 'Nightshift AI is on the Plus, Pro and Business plans', 'NS402');
  elsif v_used >= v_cap then
    perform public.creative_refuse('chat_daily_cap', format('used=%s limit=%s', v_used, v_cap), 'NS429');
  end if;
  -- 0232: what is left after the charged turns may be held by running film plans (their reservations, ai_chat_reserved: this
  -- turn's own plan already took its turn out above). "used" stays the charged count; a turn that only finds the rest held is told
  -- so, with when the holds end, never "the daily cap is reached" (Sentinel on 0232: the remedy is to wait minutes, not a day).
  v_res := public.ai_chat_reserved(s.org_id);
  if v_res > 0 and ((v_cap is null and public.ai_chat_trial_left(s.org_id) - v_res <= 0)
                    or (v_cap > 0 and v_used + v_res >= v_cap)) then
    perform public.creative_refuse('chat_reserved', format('used=%s reserved=%s limit=%s until=%s scope=%s', v_used, v_res,
      coalesce(v_cap::text, ''), coalesce(to_char(public.ai_chat_reserved_until(s.org_id) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
      case when v_cap is null then 'trial' else 'workspace' end), 'NS429');
  end if;
  -- The person's own turns everywhere, and the platform's: under their own locks, after the workspace's, always in this order.
  perform pg_advisory_xact_lock(hashtextextended('ai_chat_user:' || v_user::text, 0));
  -- Every outcome counts here, not_sent too: a member can reserve and finish their own calls by hand, and each writes rows
  -- (Lens and Breach on 0199: not_sent passed every cap). The plan cap is the one that forgives what was not their doing.
  -- 0275: read once, under the person's lock taken above: nothing of theirs is written between here and the insert below.
  v_failed := public.ai_chat_forgiven_by(v_user);
  v_ceiling := public.ai_chat_ceiling_by(v_user);
  if (select count(*) from public.ai_chat_calls c where c.user_id = v_user and c.created_at > now() - interval '24 hours')
     -- 0275: the person's CHARGED turns: every row of theirs in 24 hours less the ones ai_chat_call_charged forgives (a vendor
     -- failure with no output, an orphaned call, not_configured). not_sent, refused and vendor_refused stay counted here, as
     -- 0232 counted them. The forgiven ones meet their own ceiling just below.
     - v_failed
     >= st.per_user_daily then
    perform public.creative_refuse('chat_daily_cap', 'your own daily limit across workspaces is reached', 'NS429');
  end if;
  -- 0275: the ceiling on what is forgiven. A member can reserve and finish their own calls by direct RPC (0199), and a forgiven
  -- call no longer meets the limit above: without this, they could take rows without end and use up the platform's daily limit
  -- for everyone. Counted per person, over every conversation, workspace and channel of theirs (ai_chat_ceiling_by keys on
  -- user_id alone), so a new chat or another workspace does not reset it. Calls in flight count too, since any of them may still
  -- be finished as a forgiven failure (Breach BR-M1-01). The remedy is to wait: until= is when the oldest counted row is a day old.
  if v_ceiling >= st.per_user_daily then
    perform public.creative_refuse('chat_model_failing', format('failed=%s in_flight=%s limit=%s until=%s', v_failed,
      v_ceiling - v_failed, st.per_user_daily,
      coalesce(to_char((select min(c.created_at) + interval '24 hours' from public.ai_chat_calls c
                         where c.user_id = v_user and c.created_at > now() - interval '24 hours'
                           and (c.outcome = 'pending' or not public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at)))
                       at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')), 'NS503');
  end if;
  -- 0232: the person's running film plans hold their turns too (reserved at begin against this same limit). The check above is
  -- the only "daily limit reached" (charged turns alone); here what is left is only HELD by their own storyboard being written, so
  -- it is said as held, with when it comes back (Lens on 0232: rule 6, never "24 hours" for a hold of minutes). This turn's own take
  -- is already out of its reservation (above).
  if (select count(*) from public.ai_chat_calls c where c.user_id = v_user and c.created_at > now() - interval '24 hours')
     -- 0275: charged turns only, as above.
     - v_failed
     + public.ai_chat_reserved_by(v_user) >= st.per_user_daily then
    perform public.creative_refuse('chat_reserved', format('used=%s reserved=%s limit=%s until=%s scope=person',
      -- 0275: the charged count, as above (what is forgiven taken off what was taken).
      - v_failed +
      (select count(*) from public.ai_chat_calls c where c.user_id = v_user and c.created_at > now() - interval '24 hours'),
      public.ai_chat_reserved_by(v_user), st.per_user_daily,
      coalesce(to_char(public.ai_chat_reserved_by_until(v_user) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')), 'NS429');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_chat_global', 0));
  if (select count(*) from public.ai_chat_calls c where c.created_at > now() - interval '24 hours') >= st.global_daily then
    perform public.creative_refuse('chat_unavailable', 'Nightshift AI has reached its daily limit; try again later', 'NS503');
  end if;
  if not coalesce(p_retry, false) then
    insert into public.ai_chat_messages (session_id, created_by, role, content) values (s.id, v_user, 'user', v_text);
  end if;
  insert into public.ai_chat_calls (org_id, user_id, session_id, model, request_id)
  values (s.org_id, v_user, s.id, (select model from public.ai_chat_settings where id), p_request_id) returning id into v_call;
  update public.ai_chat_sessions set updated_at = now() where id = s.id;
  return jsonb_build_object('call_id', v_call, 'used', v_used + 1, 'limit', v_cap,
                            -- 0232: what running film plans hold besides (the panel shows it as held, never as used).
                            'reserved', v_res,
                            'trial_left', case when v_cap is null then public.ai_chat_trial_left(s.org_id) end);
end
$$$fn0275$, '<0275:backslash>', chr(92));
end $bs0275$;

-- ───────────────────────────────────────────────────────────────────────────
-- ai_chat_plan_begin (0226's body) and ai_chat_film_plan_begin (0232's body), marked 0275 lines
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.ai_chat_plan_begin(p_session uuid, p_proposal bigint, p_index integer) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  s public.ai_chat_sessions;
  l public.ai_chat_plan_leases;
  v_attempt integer;
  v_expires timestamptz;
  v_had boolean;
begin
  s := public.ai_chat_plan_session(p_session);
  -- 0226 (the owner's decision, 22 Nov; 0215's is_org_spender): spending an organization's credits takes a seat in it. 0043's
  -- accessible_org_ids makes a platform owner or admin an admin of every organization; that stays read-only support access. In the
  -- exempt organization the credits are the platform's own, so its platform owner or admin may, as before. ai_chat_plan_session above asks it already (its own hunk); asked again here, where the lease is written, so this
  -- function refuses on its own if that helper ever changes. Before the lease is read or written.
  if not public.is_org_spender(s.org_id, 'editor') then
    perform public.creative_refuse('not_a_member', 'you are not an owner, admin or editor member of this workspace; ask the workspace''s owner to add you as a member', 'NS400');
  end if;
  if p_proposal is null or p_proposal < 0 or p_index is null or p_index not between 0 and 2 then
    perform public.creative_refuse('invalid_params', 'a proposal and an outline index (0 to 2)');
  end if;
  select * into l from public.ai_chat_plan_leases where session_id = s.id for update;
  -- Kept now: the sweep's UPDATE below resets FOUND.
  v_had := found;
  if v_had and l.state = 'running' and l.expires_at > now() then
    -- The detail is the lease's end, so the second tab can say how long to wait and then read the outcome.
    perform public.creative_refuse('plan_running', to_char(l.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'NS409');
  end if;
  if v_had and l.state = 'running' then
    -- The plan before this one ran out of time (its server is gone or stalled): every call it made, from its start to its expiry,
    -- that is still pending is a failure with unknown tokens. The whole lease, up to its last second (Lens L4): a call made just
    -- before the expiry is that dead plan's too, and a late finish of it is then refused (call_not_found), never counted twice.
    -- No turn made after the expiry is touched.
    --
    -- Locks: this function holds the session row (ai_chat_plan_session), then the lease, then these calls; 0199's
    -- ai_chat_finish_turn holds a call, then the session. The two orders are opposite, so the calls are taken SKIP LOCKED: a call a
    -- finish is holding right now is being finished by it and is left alone, and this function never waits on a call lock while it
    -- holds the session, so the two cannot deadlock.
    update public.ai_chat_calls c
       set outcome = 'vendor_error', tokens_in = null, tokens_out = null, finished_at = now()
     where c.id in (select x.id from public.ai_chat_calls x
                     where x.session_id = s.id and x.user_id = v_user and x.outcome = 'pending'
                       and x.created_at >= l.started_at and x.created_at <= l.expires_at
                       for update skip locked);
  end if;
  -- 0275: the person's ceiling on forgiven calls (ai_chat_reserve_turn's, which enforces it under their lock), said before a lease
  -- is written, so a plan does not start only to have its first turn refused (Lens L-L6). The same words and detail.
  if public.ai_chat_ceiling_by(v_user) >= (select per_user_daily from public.ai_chat_settings where id) then
    perform public.creative_refuse('chat_model_failing', format('failed=%s in_flight=%s limit=%s until=%s',
      public.ai_chat_forgiven_by(v_user), public.ai_chat_ceiling_by(v_user) - public.ai_chat_forgiven_by(v_user),
      (select per_user_daily from public.ai_chat_settings where id),
      coalesce(to_char((select min(c.created_at) + interval '24 hours' from public.ai_chat_calls c
                         where c.user_id = v_user and c.created_at > now() - interval '24 hours'
                           and (c.outcome = 'pending' or not public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at)))
                       at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')), 'NS503');
  end if;
  v_attempt := case when v_had then l.attempt + 1 else 1 end;
  v_expires := now() + interval '320 seconds';
  insert into public.ai_chat_plan_leases (session_id, created_by, proposal_id, scenario_index, attempt, state, reason,
                                          started_at, expires_at, finished_at)
  values (s.id, v_user, p_proposal, p_index, v_attempt, 'running', null, now(), v_expires, null)
  on conflict (session_id) do update
     set created_by = excluded.created_by, proposal_id = excluded.proposal_id, scenario_index = excluded.scenario_index,
         attempt = excluded.attempt, state = 'running', reason = null, started_at = excluded.started_at,
         expires_at = excluded.expires_at, finished_at = null;
  return jsonb_build_object(
    'attempt', v_attempt,
    'expires_at', to_char(v_expires at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'user_left', greatest(0, (select per_user_daily from public.ai_chat_settings where id)
                             -- 0275: the person's charged turns only (ai_chat_call_charged): what was forgiven is added back.
                             + public.ai_chat_forgiven_by(v_user)
                             - (select count(*)::integer from public.ai_chat_calls c
                                 where c.user_id = v_user and c.created_at > now() - interval '24 hours')));
end
$$;

create or replace function public.ai_chat_film_plan_begin(p_session uuid, p_film uuid, p_at_most integer) returns jsonb
  language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare
  v_user uuid := auth.uid();
  s public.ai_chat_sessions;
  pl public.ai_chat_plan_leases;
  fl public.ai_chat_film_plan_leases;
  f public.films;
  st public.ai_chat_settings;
  v_cap integer;
  v_used integer;
  v_res integer;
  v_trial integer;
  v_left integer;
  v_scope text;
  v_mine integer;
  v_bound integer;
  v_charged integer;
  v_held integer;
begin
  if v_user is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  -- Read without a lock first: the workspace's lock is taken before the conversation's row (ai_chat_reserve_turn's order).
  select * into s from public.ai_chat_sessions where id = p_session and created_by = v_user;
  if not found or not public.is_org_member(s.org_id, 'editor') then
    perform public.creative_refuse('session_not_found', 'no such conversation', 'NS404');
  end if;
  -- 0226's rule (0215's is_org_spender): the workspace's turns are spent by a seat in it; a seatless platform owner or admin reads only.
  -- Before anything is locked, counted or written.
  if not public.is_org_spender(s.org_id, 'editor') then
    perform public.creative_refuse('not_a_member', 'you are not an owner, admin or editor member of this workspace; ask the workspace''s owner to add you as a member', 'NS400');
  end if;
  if p_film is null or p_at_most is null or p_at_most < 1 then
    perform public.creative_refuse('invalid_params', 'a film and the most turns its plan can take');
  end if;
  -- The film is of the conversation's own workspace; another workspace's film reads as missing, as film_json answers. Not pinned to
  -- the conversation's channel: save_film may move a film to another channel of the same workspace after its conversation was opened
  -- (0166), and that project would then never be plannable again from its own conversation.
  select * into f from public.films x where x.id = p_film and x.org_id = s.org_id;
  if not found then
    perform public.creative_refuse('film_not_found', 'that film is not in this conversation''s workspace', 'NS404');
  end if;
  -- A film a plan could write into, the rule both routes apply before any turn (film-plan.ts filmRefusal, the chat's fresh draft):
  -- editable, not archived, no scene yet. Anything else would hold turns for a storyboard nothing will save (Breach BR-LEASE-01).
  if not (public.film_is_editable(f.status) and f.archived_at is null
          and not exists (select 1 from public.film_scenes x where x.film_id = p_film)) then
    perform public.creative_refuse('film_not_plannable', 'a storyboard is written only into an editable film with no scenes', 'NS409');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai_chat:' || s.org_id::text, 0));
  -- The conversation's row (author, editor, seat, not handed off: 0226's helper), then its 0211 lease.
  s := public.ai_chat_plan_session(p_session);
  select * into pl from public.ai_chat_plan_leases where session_id = s.id for update;
  if not found or pl.state <> 'running' or pl.expires_at <= now() or pl.created_by <> v_user then
    perform public.creative_refuse('plan_not_current', 'begin this conversation''s plan first', 'NS409');
  end if;

  -- The sweep (0211's, mirrored): every film plan of this workspace whose time ran out is failed / expired with what it gave back,
  -- and its own calls still pending (its author's, in its conversation, inside its window) are failures with unknown tokens, never
  -- "ok" and never "not_sent": the vendor may have been paid. Its turns were already back (an expired lease is not counted); this
  -- records it. Another transaction's lease or call is left alone (SKIP LOCKED): this one never waits on them holding the workspace.
  with gone as (
    update public.ai_chat_film_plan_leases x
       set state = 'failed', reason = 'expired', finished_at = now(), released = greatest(0, x.reserved - x.taken)
     where x.film_id in (select y.film_id from public.ai_chat_film_plan_leases y
                          where y.org_id = s.org_id and y.state = 'running' and y.expires_at <= now()
                          for update skip locked)
    returning x.session_id, x.created_by, x.started_at, x.expires_at
  )
  update public.ai_chat_calls c
     set outcome = 'vendor_error', tokens_in = null, tokens_out = null, finished_at = now()
   where c.id in (select k.id from public.ai_chat_calls k join gone g on k.session_id = g.session_id and k.user_id = g.created_by
                   where k.outcome = 'pending' and k.created_at >= g.started_at and k.created_at <= g.expires_at
                   for update of k skip locked);

  -- A running film lease of this conversation from an earlier attempt cannot outlive that attempt (plan_end ends both; a takeover of
  -- an expired attempt is swept above). Closed if one is found anyway, so the one-per-conversation rule can never block a new plan.
  update public.ai_chat_film_plan_leases x
     set state = 'failed', reason = 'superseded', finished_at = now(), released = greatest(0, x.reserved - x.taken)
   where x.session_id = s.id and x.state = 'running' and x.attempt <> pl.attempt;
  -- This attempt already planning another film: one plan at a time per conversation, as 0211 says.
  select * into fl from public.ai_chat_film_plan_leases x
   where x.session_id = s.id and x.state = 'running' and x.film_id <> p_film and x.expires_at > now();
  if found then
    perform public.creative_refuse('plan_running', to_char(fl.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'NS409');
  end if;

  select * into fl from public.ai_chat_film_plan_leases where film_id = p_film for update;
  if found and fl.state = 'running' and fl.expires_at > now() then
    if fl.session_id = s.id and fl.attempt = pl.attempt then
      -- The same plan asking again (a retried request): the reservation it holds, nothing reserved twice.
      return jsonb_build_object('film_id', p_film, 'attempt', fl.attempt, 'reserved', fl.reserved, 'taken', fl.taken, 'left', null,
                                'scope', null, 'expires_at', to_char(fl.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
    end if;
    -- Another plan of this film is running (another conversation of this person, another editor, or the chat's draft): the second
    -- press is told when it ends and takes nothing (Breach BR-FILM-01/02).
    perform public.creative_refuse('plan_running', to_char(fl.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'NS409');
  end if;

  -- No more than a plan of this film can need (Breach BR-LEASE-03): refused, never cut down, so a caller's mistake is said.
  v_bound := public.ai_chat_film_plan_max_turns(f.target_seconds);
  if p_at_most > v_bound then
    perform public.creative_refuse('plan_too_long', format('at most %s turns for this film', v_bound), 'NS409');
  end if;

  -- The workspace, in ai_chat_reserve_turn's order and on its charged numbers, then what other plans hold.
  v_cap := public.ai_chat_cap(s.org_id);
  v_used := public.ai_chat_used(s.org_id);
  v_res := public.ai_chat_reserved(s.org_id);
  if v_cap is null then
    v_trial := public.ai_chat_trial_left(s.org_id);
    if v_trial = 0 then
      perform public.creative_refuse('chat_plan_required', 'Nightshift AI is on the Plus, Pro and Business plans', 'NS402');
    end if;
    v_left := v_trial - v_res;
    v_scope := 'trial';
  elsif v_cap = 0 then
    perform public.creative_refuse('chat_plan_required', 'Nightshift AI is on the Plus, Pro and Business plans', 'NS402');
  elsif v_used >= v_cap then
    perform public.creative_refuse('chat_daily_cap', format('used=%s limit=%s', v_used, v_cap), 'NS429');
  else
    v_left := v_cap - v_used - v_res;
    v_scope := 'workspace';
  end if;
  if v_left < p_at_most then
    -- It would fit once the other plans' holds end: that is a wait of minutes (chat_reserved, with when), never "choose a shorter
    -- film or come back in 24 hours" (Lens on 0232, rule 6). Short even then: plan_over_cap, with what is left now.
    if v_res > 0 and v_left + v_res >= p_at_most then
      perform public.creative_refuse('chat_reserved', format('used=%s reserved=%s limit=%s until=%s scope=%s', v_used, v_res,
        coalesce(v_cap::text, ''), coalesce(to_char(public.ai_chat_reserved_until(s.org_id) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''),
        v_scope), 'NS429');
    end if;
    perform public.creative_refuse('plan_over_cap', format('left=%s needed=%s scope=%s', greatest(0, v_left), p_at_most, v_scope), 'NS429');
  end if;
  -- The person's own daily limit across workspaces (0199's per_user_daily, every outcome counted), less what their running plans
  -- hold: under the person's lock, the last lock taken here, after the workspace's, as ai_chat_reserve_turn takes them.
  perform pg_advisory_xact_lock(hashtextextended('ai_chat_user:' || v_user::text, 0));
  select * into st from public.ai_chat_settings where id;
  -- 0275: the person's ceiling on forgiven calls, as ai_chat_reserve_turn refuses it, under the same lock and before any turn is
  -- reserved: a storyboard would otherwise hold turns its every call is refused (Lens L-L6). The same words and detail.
  if public.ai_chat_ceiling_by(v_user) >= st.per_user_daily then
    perform public.creative_refuse('chat_model_failing', format('failed=%s in_flight=%s limit=%s until=%s',
      public.ai_chat_forgiven_by(v_user), public.ai_chat_ceiling_by(v_user) - public.ai_chat_forgiven_by(v_user), st.per_user_daily,
      coalesce(to_char((select min(c.created_at) + interval '24 hours' from public.ai_chat_calls c
                         where c.user_id = v_user and c.created_at > now() - interval '24 hours'
                           and (c.outcome = 'pending' or not public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at)))
                       at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')), 'NS503');
  end if;
  v_charged := (select count(*)::integer from public.ai_chat_calls c where c.user_id = v_user and c.created_at > now() - interval '24 hours');
  -- 0275: charged turns only, as ai_chat_reserve_turn counts them (ai_chat_call_charged): a forgiven failure took nothing.
  v_charged := v_charged - public.ai_chat_forgiven_by(v_user);
  v_held := public.ai_chat_reserved_by(v_user);
  v_mine := st.per_user_daily - v_charged - v_held;
  if v_mine < p_at_most then
    -- As for the workspace: short only because of the person's own other holds is a wait, short even without them is over the cap.
    if v_held > 0 and v_mine + v_held >= p_at_most then
      perform public.creative_refuse('chat_reserved', format('used=%s reserved=%s limit=%s until=%s scope=person', v_charged, v_held,
        st.per_user_daily, coalesce(to_char(public.ai_chat_reserved_by_until(v_user) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')),
        'NS429');
    end if;
    perform public.creative_refuse('plan_over_cap', format('left=%s needed=%s scope=person', greatest(0, v_mine), p_at_most), 'NS429');
  end if;
  if v_mine < v_left then
    v_left := v_mine;
    v_scope := 'person';
  end if;

  -- Granted for exactly the 0211 lease's window, as its attempt.
  insert into public.ai_chat_film_plan_leases (film_id, org_id, session_id, created_by, attempt, reserved, taken, released, state,
                                               reason, started_at, expires_at, finished_at)
  values (p_film, s.org_id, s.id, v_user, pl.attempt, p_at_most, 0, null, 'running', null, now(), pl.expires_at, null)
  on conflict (film_id) do update
     set org_id = excluded.org_id, session_id = excluded.session_id, created_by = excluded.created_by, attempt = excluded.attempt,
         reserved = excluded.reserved, taken = 0, released = null, state = 'running', reason = null, started_at = excluded.started_at,
         expires_at = excluded.expires_at, finished_at = null;
  return jsonb_build_object('film_id', p_film, 'attempt', pl.attempt, 'reserved', p_at_most, 'taken', 0, 'left', v_left - p_at_most,
                            'scope', v_scope, 'expires_at', to_char(pl.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
end
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- brain_private.ai_chat_research_attempt (0261's body, marked 0275 lines)
-- ───────────────────────────────────────────────────────────────────────────

create or replace function brain_private.ai_chat_research_attempt(p_org uuid, p_channel text, p_request_id text)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'session', s.id,
    'state', case
      when exists (
        select 1 from public.ai_chat_messages m
        where m.session_id = s.id and m.created_by = s.created_by and m.role = 'assistant'
      ) then 'answered'
      -- 0275: a pending call older than any request can hold one (ai_chat_call_charged's interval) was orphaned by a crashed or
      -- killed request. Nothing will finish it, so it is unanswered (reason interrupted), never "pending" for good.
      when c.outcome = 'pending' and not public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at) then 'unanswered'
      when c.outcome = 'pending' then 'pending'
      else 'unanswered'
    end
    -- 0275: why it has no answer, so the panel can name the remedy: the failure's closed code (ai_chat_calls.error_code), or
    -- interrupted for an orphaned call, or the outcome itself. And whether the database charged it (null once it is answered).
    , 'reason', case
      when exists (
        select 1 from public.ai_chat_messages m
        where m.session_id = s.id and m.created_by = s.created_by and m.role = 'assistant'
      ) then null
      when c.outcome = 'pending' and public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at) then null
      when c.outcome = 'pending' then 'interrupted'
      else coalesce(c.error_code, c.outcome)
    end
    , 'charged', case
      when exists (
        select 1 from public.ai_chat_messages m
        where m.session_id = s.id and m.created_by = s.created_by and m.role = 'assistant'
      ) then null
      else public.ai_chat_call_charged(c.outcome, c.tokens_out, c.created_at)
    end
  )
  from public.ai_chat_calls c
  join public.ai_chat_sessions s on s.id = c.session_id and s.org_id = c.org_id and s.created_by = c.user_id
  where c.user_id = auth.uid()
    and c.request_id = p_request_id
    and p_request_id ~ '^[A-Za-z0-9_-]{8,64}$'
    and c.org_id = p_org and s.channel_id = p_channel
    and public.is_org_member(p_org, 'viewer')
    and exists (
      select 1 from public.ai_chat_messages m
      where m.session_id = s.id and m.created_by = s.created_by and m.role = 'user'
    )
$$;

-- ───────────────────────────────────────────────────────────────────────────
-- Grants. The replaced bodies keep their earlier grants (create or replace keeps them); restated so a replay leaves the same state.
-- ───────────────────────────────────────────────────────────────────────────

revoke all on function public.ai_chat_call_charged(text, integer, timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.ai_chat_forgiven_by(uuid) from public, anon, authenticated, service_role;
revoke all on function public.ai_chat_ceiling_by(uuid) from public, anon, authenticated, service_role;
revoke all on function public.ai_chat_call_failure(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.ai_chat_call_failure(uuid, text) to authenticated;
revoke all on function public.ai_chat_used(uuid) from public, anon, authenticated, service_role;
revoke all on function public.ai_chat_trial_left(uuid) from public, anon, authenticated, service_role;
revoke all on function public.ai_chat_reserve_turn(uuid, text, boolean, text) from public, anon, authenticated, service_role;
grant execute on function public.ai_chat_reserve_turn(uuid, text, boolean, text) to authenticated;
revoke all on function public.ai_chat_plan_begin(uuid, bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.ai_chat_plan_begin(uuid, bigint, integer) to authenticated;
revoke all on function public.ai_chat_film_plan_begin(uuid, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.ai_chat_film_plan_begin(uuid, uuid, integer) to authenticated;
revoke all on function brain_private.ai_chat_research_attempt(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function brain_private.ai_chat_research_attempt(uuid, text, text) to authenticated;

-- ───────────────────────────────────────────────────────────────────────────
-- The end state, asserted inside the transaction
-- ───────────────────────────────────────────────────────────────────────────

do $$
declare
  r record;
  h text;
  fn oid;
begin
  for r in select * from (values
      ('public.ai_chat_used(uuid)', 'f1c1d2f8e06847e01e49470088754e9a'),
      ('public.ai_chat_trial_left(uuid)', 'ec404312dedda396de901cee42e85ccf'),
      ('public.ai_chat_reserve_turn(uuid, text, boolean, text)', '2e8a8d3793cf62472f6f7e57f82bcde2'),
      ('public.ai_chat_plan_begin(uuid, bigint, integer)', '6627c878c63242bce632b24c9f5eebc3'),
      ('public.ai_chat_film_plan_begin(uuid, uuid, integer)', '6b62ef5c0b30e77b986543d2fb241693'),
      ('brain_private.ai_chat_research_attempt(uuid, text, text)', 'dd9548480ff4b02b7389d39a636f7620')) v(sig, want) loop
    select md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) into h from pg_proc p where p.oid = to_regprocedure(r.sig);
    if h is distinct from r.want then
      raise exception '0275 end state: % does not hold this file''s body (md5 %)', r.sig, h;
    end if;
  end loop;
  if (select data_type || ':' || is_nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'ai_chat_calls' and column_name = 'error_code') is distinct from 'text:YES' then
    raise exception '0275 end state: ai_chat_calls.error_code is not a nullable text column';
  end if;
  if (select pg_get_constraintdef(oid) from pg_constraint
       where conrelid = 'public.ai_chat_calls'::regclass and conname = 'ai_chat_calls_error_code_check') is null then
    raise exception '0275 end state: ai_chat_calls_error_code_check is missing';
  end if;
  if has_table_privilege('authenticated', 'public.ai_chat_calls', 'SELECT')
     or has_column_privilege('authenticated', 'public.ai_chat_calls', 'error_code', 'SELECT,UPDATE') then
    raise exception '0275 end state: an API role can reach ai_chat_calls directly';
  end if;
  for r in select * from (values
      ('public.ai_chat_call_failure(uuid, text)', true, true),
      ('public.ai_chat_reserve_turn(uuid, text, boolean, text)', true, true),
      ('public.ai_chat_plan_begin(uuid, bigint, integer)', true, true),
      ('public.ai_chat_film_plan_begin(uuid, uuid, integer)', true, true),
      ('brain_private.ai_chat_research_attempt(uuid, text, text)', true, true),
      ('public.ai_chat_used(uuid)', false, true),
      ('public.ai_chat_trial_left(uuid)', false, true),
      ('public.ai_chat_forgiven_by(uuid)', false, true),
      ('public.ai_chat_ceiling_by(uuid)', false, true),
      ('public.ai_chat_call_charged(text, integer, timestamptz)', false, false)) v(sig, member, definer) loop
    fn := to_regprocedure(r.sig);
    if fn is null then
      raise exception '0275 end state: % does not exist', r.sig;
    end if;
    if has_function_privilege('authenticated', fn, 'EXECUTE') <> r.member
       or has_function_privilege('anon', fn, 'EXECUTE') or has_function_privilege('service_role', fn, 'EXECUTE') then
      raise exception '0275 end state: % has the wrong grants', r.sig;
    end if;
    if exists (select 1 from pg_proc p where p.oid = fn
                and (p.prosecdef <> r.definer or p.proacl is null or p.proconfig is null
                     or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0))) then
      raise exception '0275 end state: % is not as declared (SECURITY DEFINER or not, a fixed search_path, PUBLIC may not call it)', r.sig;
    end if;
  end loop;
  -- The public wrapper of 0261 is untouched: an invoker, callable by a signed-in person only.
  if has_function_privilege('anon', 'public.ai_chat_research_attempt(uuid, text, text)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public.ai_chat_research_attempt(uuid, text, text)', 'EXECUTE') then
    raise exception '0275 end state: public.ai_chat_research_attempt lost its grants';
  end if;
end $$;

notify pgrst, 'reload schema';

-- Verify (read-only, run after applying; every column should read true)
-- select to_regprocedure('public.ai_chat_call_failure(uuid, text)') is not null as label_exists,
--        public.ai_chat_call_charged('vendor_error', 0, now()) = false as zero_output_failure_forgiven,
--        public.ai_chat_call_charged('vendor_error', 12, now()) = true as billed_failure_charged,
--        public.ai_chat_call_charged('pending', null, now() - interval '599 seconds') = true as young_pending_charged,
--        public.ai_chat_call_charged('pending', null, now() - interval '601 seconds') = false as orphan_forgiven,
--        public.ai_chat_call_charged('not_sent', null, now()) and public.ai_chat_call_charged('refused', 0, now()) as kept_charged,
--        to_regprocedure('public.ai_chat_ceiling_by(uuid)') is not null as ceiling_exists,
--        not has_table_privilege('authenticated', 'public.ai_chat_calls', 'SELECT') as calls_closed;
-- select v.sig, md5(regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')) = v.want as is_0275s
--   from (values
--     ('public.ai_chat_used(uuid)', 'f1c1d2f8e06847e01e49470088754e9a'),
--     ('public.ai_chat_trial_left(uuid)', 'ec404312dedda396de901cee42e85ccf'),
--     ('public.ai_chat_reserve_turn(uuid, text, boolean, text)', '2e8a8d3793cf62472f6f7e57f82bcde2'),
--     ('public.ai_chat_plan_begin(uuid, bigint, integer)', '6627c878c63242bce632b24c9f5eebc3'),
--     ('public.ai_chat_film_plan_begin(uuid, uuid, integer)', '6b62ef5c0b30e77b986543d2fb241693'),
--     ('brain_private.ai_chat_research_attempt(uuid, text, text)', 'dd9548480ff4b02b7389d39a636f7620')) v(sig, want)
--   join pg_proc p on p.oid = to_regprocedure(v.sig);
