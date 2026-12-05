# Migrations: the process rule

**Never edit a migration that has been merged. Add a new forward migration.**

`supabase/migrations/NNNN_name.sql` is applied once per database, by hand or by
the Supabase GitHub integration, and then recorded as applied. Editing the file
afterwards changes nothing in a database that already ran it, but it does change
what a fresh database gets, so the two drift apart. The next migration, whose
guard names something only the edited text creates, then fails on production.

That is exactly what happened with 0103: commit `001a2971` edited
`0064_notifications.sql` after 0064 was live (adding `notification_emit_org_role`,
the admin-only `storyboard_ready` audience, and the per-organization
`credits_low` key). 0103's guard required `notification_emit_org_role`, so it
failed on the live database with `0103 needs the notifications ...`.
0103 now carries those three deltas itself (section 0, `create or replace`).

## What to do instead

- Need to change something an earlier migration made? Write `NNNN+1`, with
  `create or replace`, `add column if not exists`, drop-then-create for
  constraints and triggers, so it is safe on both an old and a fresh database.
- A guard (`to_regprocedure(...) is null` / `to_regclass(...) is null`) may name
  only what an earlier migration created in its **first merged form**, or what
  the same file creates before the guard.
- A typo or comment fix in a merged migration is still an edit: do not.

## How it is enforced

`tests/test_migration_prerequisites.py` (part of `python3 -m unittest discover tests`)
checks every such guard in migrations numbered 0100 and up: the object must be
created in the same file before the guard, or by an earlier migration (or
`schema.sql` / `tests/security/bootstrap.sql`) and, using git history, already
in that migration's first merged version. Guards written `is not null` are
optional features and are not checked. The CI test job checks out full history
for this.

The `rls` job (`.github/workflows/security.yml`) additionally applies every
migration to a fresh PostgreSQL 16 in order. It cannot see drift by itself,
because a fresh database always has the edited text; to test an upgrade path,
apply the old version of the earlier migration
(`git show <sha>:supabase/migrations/NNNN_name.sql`) and then the new one.

## A migration file carries no transaction of its own, and running it twice is a no-op

The Supabase integration applies merged migrations itself, in its own transaction per file. So, from 0273 on:

- **No `BEGIN` / `COMMIT` in the file.** The runner's transaction is the file's (the integration, the SQL editor, or
  `psql --single-transaction -v ON_ERROR_STOP=1`). `set local lock_timeout` still works: it ends with that transaction.
- **The guard first.** The prerequisite checks (`to_regprocedure(...) is null`, ...) are the first statements.
- **Everything after the guard is idempotent.** Running the file again must be a no-op, never an error and never a second
  patch: `create table if not exists`, `add column if not exists`, `create or replace trigger`, a constraint added only when
  missing (left NOT VALID when a VALIDATE would only rescan, under the lock the file already holds, rows it cannot affect), seed rows `on conflict do nothing`, grants restated. A function patched by an
  anchored, marked hunk is patched only when its marker is absent; a body that carries the marker with the hunk intact at its
  anchor is skipped, and one that carries the marker but not the hunk as the file writes it is refused, naming the function.
- **The rollback follows the same rule**, and a lab test applies the file twice and the rollback twice and asserts the bodies
  are byte-identical to one run.

Migrations merged before this rule keep their own `begin`/`commit` (a merged migration is never edited).

## When a migration changes what a Python writer sends

A migration is applied to the live database the moment it merges, and the nightly
jobs run from `main` straight after. So a writer that starts using a new column
must still be safe against a database that has not applied it yet (a delayed
apply, a stale PostgREST schema cache). Pick the option that cannot corrupt data:

- A write that would **duplicate** rows if it fell back to the old shape (an
  append-only table) is skipped for that run, logged with the migration's name,
  and retried by the next run. 0106 does this for the `video_costs` mirror: the
  new `row_key` column is its idempotency key, so without it nothing is sent.
- A write that is harmless in the old shape may fall back.

Anything that has to clean up existing rows is an **owner-applied script** under
`docs/sql/`, not a migration: it previews first, ends in `ROLLBACK`, and the
owner changes that to `COMMIT`. `docs/sql/dedupe-video-costs.sql` (for 0106) is
the example; a lab test runs it against the same fixtures the Python code is
tested with, so the two implementations of a key cannot drift apart.

Unique indexes that PostgREST upserts into (`on_conflict=col`) must be **plain**,
not partial: PostgREST cannot send the index predicate, and Postgres then answers
42P10. A plain unique index still lets NULLs coexist.

## Migrations that ship dormant (0107)

Some migrations are written to change nothing until a later change turns them on. 0107
(`0107_owner_safety.sql`: the database half of the admin second factor, audited owner actions, the
security trail) is the model: new tables and functions only, every switch off by default, no existing
policy, grant, trigger or function touched except the audit action list, which only gained names.
`tests/test_owner_safety_migration.py` fails if that ever stops being true.

- **Is it off?** `select admin_aal2_required from public.owner_security_settings;` must read `false`
  until the owner enrols two authenticators and switches it on (`docs/security/ADMIN_MFA.md`).
- **Is it working?** The verify block at the bottom of the file, and `select kind, at from
  public.security_events order by id desc limit 20;` (the three logging triggers fill it from any
  write to `app_members`, `credit_prices` or the settings row).
- **Wired?** Not until the server variable `NIGHTSHIFT_OWNER_RPC` is `on` (default off): then the Credits, Team, Billing and
  Security pages use the functions (docs/security/ADMIN_MFA.md, "Wiring the screens"). That variable is separate from the
  database gate; neither implies the other.
- **Undo.** The flag is the undo for behaviour. To remove the objects: `docs/sql/rollback_0107_owner_safety.sql`
  (owner-applied; the lab applies it to a scratch database and then re-applies 0107).
- **Replay.** The seed is `on conflict do nothing`, so re-running the file keeps whatever the owner set.
  Re-running 0093 or 0087 afterwards would put the old audit list back and the owner functions would
  start to fail loudly at their audit write (never silently): re-apply 0107 after it.

## Migrations that ship dormant (0108)

0108 (`0108_marketing_posts.sql`: the database half of the brand-channel poster, `docs/MARKETING_POSTS.md`) follows the
0107 pattern: new tables and functions only, every switch off, no existing policy, grant, trigger or function touched
except the audit action list, which only gained eight names (0107's list is copied verbatim; a test compares the two).
`tests/test_marketing_posts_migration.py` fails if that ever stops being true, and fails if anything in the application
starts to call the new objects other than the poster worker and, since the owner page, `/{channel}/marketing` with
`POST /api/marketing` (behind `NIGHTSHIFT_MARKETING_POSTS`, off by default; `docs/MARKETING_POSTS.md`).

- **Is it off?** `select enabled from public.marketing_settings;` must read `false`. While it is false,
  `claim_marketing_post()` hands out nothing, however much is approved.
- **Is it working?** The verify block at the bottom of the file.
- **Undo.** The switch is the undo for behaviour (`update public.marketing_settings set enabled = false where id;`). To remove the
  objects, and the record of every post: `docs/sql/rollback_0108_marketing_posts.sql` (owner-applied; the lab applies it
  to a scratch database and then re-applies 0108).
- **Replay.** The seed is `on conflict do nothing`, so re-running the file keeps whatever the owner set. Re-running 0107
  afterwards would put 0107's audit list back and the owner functions would fail loudly at their audit write (never
  silently): re-apply 0108 after it.

## A read-only function for the operator bot (0109)

0109 (`0109_operator_marketing_summary.sql`) is one `SECURITY DEFINER` function, `operator_marketing_summary()`, and nothing
else: no table, policy, trigger or other function is created or changed (`audit_action_allowed` included). 0108 took every table
privilege on the poster's tables away from `service_role`, so the operator bot (which reads with the service key) cannot select
from them; the function returns counts by status, the week's use of the cap, the switch, the last sent post and the last failure
(kind, closed code, time), and never a post's words, link, media or chat. `EXECUTE` is granted to `service_role` only.
`tests/test_operator_marketing_summary_migration.py` pins that from the file; `tests/security/test_sec_marketing_summary.py`
attacks it in the lab.

- **Is it working?** The verify block at the bottom of the file (every column true), or as the SQL editor:
  `select public.operator_marketing_summary();`.
- **Wired?** The bot's `/marketing` and its `marketing` alerts call it (`docs/operator-bot.md`, "Marketing"). Before it is applied
  the bot says "not available yet" and sends no marketing alert; nothing else changes, so the order of merge and apply does not matter.
- **Undo.** `docs/sql/rollback_0109_operator_marketing_summary.sql` (owner-applied; the lab applies it to a scratch database and
  then re-applies 0109). It drops the function and nothing else.
- **Replay.** `create or replace` plus a revoke and a grant: a replay leaves the same function and the same privileges.

## Promo and custom posts (0110)

0110 (`0110_marketing_promo_custom.sql`: `promo` and `custom` kinds for the brand-channel poster, `docs/MARKETING_POSTS.md`) ships
dormant: it adds `owner_marketing_create` and `marketing_draft_upsert_v2`, widens two CHECKs on `marketing_posts` (kind,
source_ref), adds one (key_shape) and adds `marketing.create` to the audit list. No 0108 function, trigger or grant is redefined.
`tests/test_marketing_promo_custom_migration.py` pins that from the file.

- **Is it off?** Yes, by absence: no code calls `owner_marketing_create` or `marketing_draft_upsert_v2` yet (the static test fails if
  any file mentions them), so no `promo` or `custom` row can exist. **Depends on PR #526 (the tolerant approval page and bot)
  being DEPLOYED before any slice that calls them**: the page rejects an unknown kind and reads the whole list as "could not read".
- **Undo.** `docs/sql/rollback_0110_marketing_promo_custom.sql` (owner-applied; the lab applies it, then re-applies 0110). It drops
  the two functions and restores 0108's audit list. If `promo` or `custom` rows exist it leaves the wide CHECKs in place (a post is
  never deleted), which is harmless.
- **Replay.** `create or replace`, drop-then-create for the constraints, revoke then grant: a replay leaves the same objects.
  Re-running 0108 after 0110 puts 0108's audit list back and drops `marketing.create`, so `owner_marketing_create` then fails
  loudly at its audit write (the insert rolls back, nothing is half-done): re-apply 0110 after it.
- **Promo keys are permanent.** `promo:<slug>:telegram` is never freed: a rejected or expired promo cannot be redrafted, and
  `marketing_draft_upsert_v2` returns the old row (`created: false`, `updated: false`). The worker slice must log
  "already exists (status X)" rather than treat it as an error.

## Video safety: provider choice, coded job errors, the hold sweep (0111)

0111 (`0111_video_safety.sql`: the database half of three follow-ups of the paid-API video pipeline audit) is NOT dormant: it takes
effect the moment it is applied. It creates no table, column, policy, trigger or audit action. It redefines three functions from the
latest migration that defines each (`render_jobs_payment_guard` from 0076, `api_get_job` from 0042, `oauth_get_job` from 0093; every
other line of every body is the old text, which `tests/test_video_safety_migration.py` compares), adds one pure helper,
`render_job_public_error(status, error)`, and schedules one pg_cron job.

- **D8, a customer's job never names a provider.** For an organization that pays (not `credits_exempt`), `render_jobs_payment_guard`
  now refuses an insert whose params carry a non-blank `video_provider` or `image_provider` (SQLSTATE 42501, "render job refused:
  video_provider and image_provider cannot be set for this organization"). The one before-insert trigger covers the browser, the
  service key, `api_create_video` and `oauth_create_video`; the routes already refuse the fields earlier (#535). The operator's own
  organization is unaffected. Blank and null pass the trigger as the REST route tolerates them (the params CHECK still refuses a blank
  as a provider id, as before). Insert only: a queued job's params are frozen by `render_jobs_terms_frozen`, and a job queued with a
  provider before 0111 is still claimed and finished. A direct database caller of `api_create_video` / `oauth_create_video` that names
  a provider is answered 500 `internal_error` with nothing created or charged (their exception block rolls the hold back).
- **D12, the API and MCP job answer.** `api_get_job` and `oauth_get_job` return `error` as one fixed sentence and a new `error_code`
  (`credits | voice | provider_quota | media | render | timeout | unknown`) read from the worker's `[code:xxx] ` prefix, for a FAILED job
  only; anything else reads `null` / `null`. The sentences are the Create page's (`lib/i18n/en.ts` `create.jobError`; a test compares
  them). `withPublicJobError` (`lib/api/operations.ts`) already mapped the same way and now passes an answer that already has
  `error_code` through untouched. **Deploy order:** merge and apply together. An app older than this commit, run against an applied
  0111, answers `unknown` for every failure (never the log); a database without 0111 under the new app is mapped in TypeScript as before.
- **D15, the sweep.** When pg_cron is installed (`cron.schedule` and `cron.job` exist), `expire_credit_reservations()` runs every 10
  minutes as the job `nightshift-expire-credit-reservations` (unscheduled first, so a replay leaves one). Without pg_cron the file still
  applies and says so in a NOTICE; the worker's own sweep keeps working. The function is not changed. It is safe beside a settlement:
  capture, release and start take the account lock first and the hold row second, and the sweep re-reads the hold under both and only
  acts on `open` (lab test: a capture mid-flight makes the sweep wait, then it finds the hold captured and releases nothing). The one
  consequence worth knowing: a hold that was never started is released 3 hours after it was reserved even if its job is still queued
  because the worker is down, so that job later fails "reservation not open" and the customer is charged nothing.
- **pg_cron is NOT installed on the live project, so the D15 schedule is skipped there.** Applying 0111 on the live project therefore
  prints the NOTICE and creates no cron job: the only sweep is the worker's own (`tools/queue_worker.py`, while it runs). To enable the
  10-minute sweep, install the extension first (Supabase > Database > Extensions > pg_cron), then run once in the SQL editor:
  `select cron.schedule('nightshift-expire-credit-reservations','*/10 * * * *','select public.expire_credit_reservations()');`
  (re-running 0111 after the extension is on does the same, with an unschedule first). Check it with the `cron.job` query under
  "Is it working?". This note is about the live project's state, not the file: the migration is unchanged.
- **Is it off?** No, there is no switch: the refusal and the new job answer are live on apply. Both are no-ops for every request the app
  sends today (no screen or route sends a provider for a customer; the job answer is what the TypeScript layer produced anyway).
- **Is it working?** The verify block at the bottom of the file (every column true), and, if pg_cron is on,
  `select jobname, schedule from cron.job where jobname = 'nightshift-expire-credit-reservations';`.
- **Undo.** `docs/sql/rollback_0111_video_safety.sql` (owner-applied; the lab applies it to a database built from 0001-0110 and compares the
  three functions with it byte for byte, then re-applies 0111). It puts the three functions and their grants back, drops the helper and
  unschedules the job. To stop only the sweep: `select cron.unschedule('nightshift-expire-credit-reservations');`.
  `tests/security/test_sec_video_safety.py` is the lab test.
- **Replay.** `create or replace` plus revoke then grant for the functions, unschedule-then-schedule for the job: a replay leaves the same
  definitions, the same privileges and one cron job. Re-running 0076, 0042 or 0093 afterwards would put the old body back (the refusal
  gone, the raw error returned): re-apply 0111 after it.

## Approve is a decision bound to the exact cut (0112)

0112 (`0112_approve_video_publish.sql`: Phase 1a of the approve-and-publish design) is NOT dormant: it takes effect the moment it is
applied, but it publishes nothing and calls nothing outside the database. It adds nullable columns to `videos` (`cut_sha256`,
`gate_verdict`, `approved_cut_sha256`, `decided_by`, `decided_by_email`, `decided_at`, `approval_expires_at`) and one to `review_intents`
(`approved_cut_sha256`), five functions, and changes one policy, two function bodies and the audit list.

- **`approve_video_publish(video_id, cut_sha256, ack)`** (signed-in only, not anon, not the service key). The organization comes from the
  video row. Needs an administrator of the channel's organization; a platform owner/admin acting on a CUSTOMER channel must also be a real,
  bound member of that organization (`video_real_member`, 0112: `inbox_real_member`'s rule under its own name, because a database built from 0081 as first merged may lack that function), in the operator's own organization any platform owner/admin may. 20 calls
  per person per 10 minutes. The reviewer's checksum must equal the stored cut (`cut_changed` otherwise), the video must be uploaded, have a
  preview and a stored, passing gate verdict (`gate_blocked` / `gate_unknown` / `not_uploaded` / `already_public` / `no_preview` / `cut_unknown` / `rejected`),
  and the acknowledgement `{"rights_and_labels": true}` must be given. It then sets `review_state = 'approved'` with who/when/until (24 hours),
  writes one consumed `review_intents` row and one `video.approve` audit row, and closes the stuck `approve` intents of the dead button as
  `superseded_by_approval`. The same call again while the approval is valid returns `{ok, already: true}` and writes nothing.
- **`video_approve_access(video_id)`** (signed-in) answers `ok | not_admin | not_member | not_found` for the caller and the video; the RPC maps it and the panel asks it to decide whether to offer the key.
- **`video_publish_refusal(video_id, cut_sha256)`** (service role only) is the rule a Phase 1b worker applies before it acts on an approval
  (eligibility, which includes `already_public`, then `not_approved`, `cut_changed`, `approval_expired`). Nothing calls it yet. `video_approve_refusal` is its
  internal eligibility half (no API role).
- **A browser can no longer insert an `approve` intent** (`review_intents_insert` is 0033's policy plus `action <> 'approve'` and `approved_cut_sha256 is null`, so a browser cannot write the
  approval's hash on any row; the other actions are as they were).
- **`finish_scene_regeneration`** is 0085's body with one statement extended: the approval's columns are cleared with its state.
  **`audit_action_allowed`** is 0110's list plus `video.approve`.
- **What it does not change:** `publish_request_refusal` (0029). The cross-post rail still reads `review_state = 'approved'`; that is now
  reachable on a channel with auto publish off. An approval stays `approved` after its 24 hours (the panel shows it as expired and
  `video_publish_refusal` says `approval_expired`); it does not close the cross-post rail.
  **Known, accepted limitation:** a cross-post of a video whose approval has expired is still accepted, because the rail reads only
  `review_state`. Cross-posts are always private uploads and each needs a human click, so the owner accepted this rather than change
  `publish_request_refusal`.
- **Deploy order:** apply 0112 and deploy the web app and the pipeline of the same commit together. The pipeline writes the new columns only
  when they exist (an older database is written without them, and logs nothing new); an app older than this commit never calls the
  function, and its direct insert of an `approve` intent is refused with 42501 once the policy is applied. A video uploaded before 0112 has
  no recorded cut or verdict, so it reads `cut_unknown` / `gate_unknown` and cannot be approved here (make it public in YouTube Studio).
- **Is it working?** The verify block at the bottom of the file (every column true).
- **Undo.** `docs/sql/rollback_0112_approve_video_publish.sql` (owner-applied; the lab applies it to a database built from 0001-0111,
  compares the two replaced functions and the policy byte for byte, then re-applies 0112). It drops the three functions, puts the policy,
  `finish_scene_regeneration` and `audit_action_allowed` back, and KEEPS the columns (a record of who approved what).
  `tests/security/test_sec_approve_video.py` is the lab test, `tests/test_approve_video_migration.py` pins the file.
- **Replay.** `add column if not exists`, guarded constraint adds, `create or replace` plus revoke then grant, `drop policy` then `create
  policy`: a replay leaves the same objects. Re-running 0085 or 0110 afterwards would put the old function / audit list back (the approval
  columns would no longer be cleared by a repair, and `approve_video_publish` would fail loudly at its audit write): re-apply 0112 after it.

## The AI-disclosure settings that lower the label are a platform administrator's (0114)

- **What it does.** `agent_config.ai_disclosure = never` and `ai_disclosure_voice = own_clone` (the two values that reduce what
  is declared to YouTube, Instagram and TikTok) can be set only by `is_platform_admin()`. `channels_config_guard()` (0086's body,
  every earlier check kept) refuses an INSERT or UPDATE of `channels` that SETS either key to a value the Python reader would
  read as `never` / `own_clone` (case and whitespace variants included) unless the caller is a platform administrator; a write that
  leaves the stored value, or raises the label, passes. `create_channel` (a definer, so the trigger cannot see the browser) makes
  the same check on `p_agent_config`. The service role, the SQL editor and the other definer functions pass, as for 0086's controls.
  Two new pure helpers (`ai_disclosure_norm`, `channel_label_lowering`) are the one definition of "lowering", executable by the browser roles
  because the trigger runs as the caller.
- **What each lock buys.** Only `never` lowers the label itself; `own_clone` and `generic` give the same label in `decide()` (only `real_person` adds a reason), so locking `own_clone` protects the audit signal (`overrides_of`: "a person chose this"), not the label.
- **Rewrites no row; no backfill.** Live check before applying: no channel has either key.
- **Deploy order.** Independent of the web app: apply 0114 any time after 0086. 0113 was first reserved for PR #543 and is skipped (that PR took 0116, see below); 0114 touches none of its functions and may be applied before or after it. Until the Command Center of the same commit is deployed,
  the database refuses the two words for a non-platform-administrator without the localized sentence (nothing offered them before).
- **Is it working?** The verify block at the bottom of the file (every column true), and the detection query there (expected: no rows).
- **Undo.** `docs/sql/rollback_0114_ai_disclosure_admin_lock.sql` (owner-applied; the lab applies it to a database built from every earlier migration,
  compares the two functions and their grants byte for byte, then re-applies 0114). `tests/security/test_sec_ai_disclosure_lock.py` is the
  lab test, `tests/test_ai_disclosure_lock_migration.py` pins the file and the agreement with the reader.
- **Replay.** `create or replace` plus revoke then grant (the trigger is 0086's and is not dropped or re-created, so no lock is taken on `channels`): a replay leaves the same objects. Re-running 0086 afterwards
  would put the old guard back (the lock would be off): re-apply 0114 after it.

## The operator's own channels connect from the Command Center (0115)

0115 (`0115_operator_channel_token.sql`; 0113 was reserved by PR #543, which now carries 0116) adds ONE function,
`store_operator_channel_token(channel, refresh_token, meta)`, so the owner can press **Connect YouTube** on Chronos (and any other channel of
the operator's organization) and have the refresh token kept in Supabase Vault like a customer's, instead of pasting it into a GitHub secret.

- **Who.** A signed-in platform owner/admin (`is_platform_admin()`), for a channel whose `org_id` is the default organization. Everyone else
  (a customer's admin, an editor or viewer, an organization member who is not on the platform roster, anon, the service key) and every other
  channel get the same 42501 answer. `store_channel_token` is NOT changed and still refuses the operator's organization.
- **Dormant until used.** The function changes nothing by existing; without it the Command Center falls back to the GitHub-secret write.
- **Deploy order:** apply 0115, Deploy web (the button), then press it. Needs 0018 and 0022 (and the Vault extension). The runner side needs no
  deploy order: it prefers an active Vault connection and otherwise uses the old secret.
- **Is it working?** The verify block at the bottom of the file (every column true).
- **Undo.** `docs/sql/rollback_0115_operator_channel_token.sql` drops the function and KEEPS any stored connection (the runner keeps using it);
  `select public.revoke_channel_token('default');` removes it. `tests/security/test_sec_operator_channel_token.py` is the lab test.
- **Replay.** `create or replace` plus revoke then grant: a replay leaves the same objects.

## Publish when approved: the switch, the queue, the quota ledger (0116)

> **Numbering.** This file was drafted as `0113_visibility_requests.sql`. There is no 0113: 0114 and 0115 were applied to production first, and a migration
> numbered below the latest applied one is rejected or skipped by the Supabase CLI/integration, so it was renumbered 0116 (the text of the file is the
> draft's, with only the number changed).

0116 (`0116_visibility_requests.sql`: Phase 1b of the approve-and-publish design, `docs/APPROVE_PUBLISH_1B.md`) ships with the feature OFF: it
changes no video's privacy, calls nothing outside the database, and turns nothing on. Every channel's switch is `false` the moment it is
applied, and the worker that reads the queue (`tools/queue_worker.py`, `modules/visibility_publish.py`) is itself off unless
`NIGHTSHIFT_VISIBILITY_PUBLISH=on`. **It needs the owner's amendment of CLAUDE.md rules 2 and 3 before it is merged** (the proposal is
`docs/proposals/claude-md-rules-2-3-phase-1b.patch`, applied by the owner, not by this migration).

- **`channels.publish_on_approve boolean not null default false`**, written ONLY by `set_channel_publish_on_approve(channel_id, on)`: an
  administrator of the channel's organization who is a real member of it (a platform admin on a customer's channel is not), 30 calls per
  10 minutes, audited as `channel.publish_on_approve`. The browser roles' column grants (0086) are not widened, so a direct UPDATE is
  refused; a trigger refuses `anon`, `authenticated` and the SERVICE KEY outside that function (the owner of the database, the SQL editor,
  can: that is the documented undo). Turning it off refuses the channel's queued requests at once (`not_enabled`), except one whose write was
  marked (`submitting_at` set): that stays queued and the worker records what YouTube reports. A channel moved to another organization comes out off.
- **A channel that requires a second person cannot use it.** `channels.agent_config.require_two_person_publish` (0009; the rule the cross-post rail
  of 0029 and auto publish already apply) means one person's act must not make a video public. `set_channel_publish_on_approve` answers
  `{ok: false, error: 'two_person_required'}` instead of turning the switch ON for such a channel (OFF always works), and
  `visibility_request_refusal` (asked early and again inside `mark_visibility_submitting`, under the channel row lock) ends a request on one
  with the closed word `two_person_required`, whatever the order in which the switch and the requirement were set. Fail closed: this
  feature does not read `publish_approvals`; making the two cooperate would be its own design.
- **`video_visibility_requests`**: one row per approval act, unique `(video_id, approved_cut_sha256, decided_at)`, status
  `queued | applied | refused | failed | expired`, `reason` a closed word (`visibility_reason_words()`), never a provider's text. A CHECK says
  `applied` needs `after_privacy = 'public'`: the worker records that from a read-back of YouTube after its call, never from the call's own
  answer. A finished row is final (a trigger), except that a FAILED one may go back to `queued` (`retry_video_visibility`). Members read their
  organization's channels' rows without the worker's columns; no API role writes it, the service key included: every write is one of the functions.
- **`youtube_quota_ledger`**: the YouTube units this feature spent per Pacific-time day, project and organization (`youtube_quota_take`, with the
  day's ceiling and the organization's share that the worker passes; the all-zero `org_id` row is the whole day; `videos.update` = 50 units).
  A platform admin reads it. The claim serves organizations in turn; a request has a lifetime cap of six claims.
- **`approve_video_publish`** is 0112's body verbatim plus one block after its audit write: when the channel's switch is on, one request is queued
  for that approval act and one `video.publish_queued` audit row is written, and the answer gains `queued` and `request_id`. With the switch off
  the function does exactly what it did in 0112 (same writes, same answer): `tests/test_visibility_migration.py` pins the diff.
- **`audit_action_allowed`** is 0112's list plus `channel.publish_on_approve`, `video.publish_queued`, `video.visibility_applied`,
  `video.visibility_refused`, `video.visibility_failed`, `video.visibility_expired`, `video.visibility_retry`.
- **The worker's functions (service key only):** `claim_visibility_request` (a lease, backoff, three claims a round and six in all, organizations
  in turn, the expiry sweep that leaves a marked request alone), `visibility_request_refusal` (the switch is still on, the channel is still in the
  request's organization, this is still THE approval, not expired, the channel is connected),
  `mark_visibility_submitting` (the LAST check and the marker in one transaction under row locks: channel FOR SHARE, request FOR UPDATE, video
  FOR SHARE; answers `ok`, `not_holder` or a closed word; refuses the read-only claim a marked request gets after its claims are used up), `finish_visibility_request` (the only writer of a result; `videos.privacy` follows the
  read-back alone; it does not look at the switch), `youtube_quota_take` and `youtube_quota_refund` (units given back when the marker refused, clamped to the organization's own row and taken off both rows alike, so a repeat refund mints nothing).
  **The file supports fresh databases only**: a scratch database that took an earlier draft (different `youtube_quota_ledger` and
  `video_visibility_requests` columns) must be rebuilt, or have the rollback run and those two tables dropped, first. The video-level re-check is 0112's `video_publish_refusal`, called with the cut hash recorded at approval.
  `visibility_channel_connected` is `publish_channel_connected`'s rule under its own name (that function arrived in 0029 by a later edit).
- **Order of merge and deploy.** Apply 0116, then deploy the app (the panel and the Channels page read the new objects and degrade to the
  Phase 1a panel when they are missing). The worker needs the new code and `NIGHTSHIFT_VISIBILITY_PUBLISH=on`; nothing publishes before an
  administrator also switches a channel on. Do the live test on a disposable channel first (`docs/APPROVE_PUBLISH_1B.md`).
- **Is it off?** `select count(*) from public.channels where publish_on_approve;` must read `0`; the verify block at the bottom of the file.
- **Undo.** The switch is the undo for behaviour. To remove the objects: `docs/sql/rollback_0116_visibility_requests.sql` (owner-applied; run it
  BEFORE rollback 0112): it refuses every queued request that was never marked for a write (it stops with an error while a write may be in flight,
  and leaves an older marked one queued with a notice: check those videos in YouTube Studio), switches every channel off, drops the callable functions, puts 0112's
  `approve_video_publish` and `audit_action_allowed` back byte for byte, and KEEPS the two tables, the column and the three internal functions
  they need (a record of what was asked and what YouTube reported). The lab applies it to a database built from 0001-0112, compares the
  two restored functions, then re-applies 0116.
- **Replay.** `add column if not exists`, `create table if not exists`, `create or replace` plus revoke then grant, drop-then-create for the
  triggers and policies: a replay leaves the same objects and keeps every row. Re-running 0112 afterwards puts 0112's `approve_video_publish`
  and audit list back (approving would queue nothing, and the request functions would fail loudly at their audit write): re-apply 0116 after it.

## Custom voice: profiles, consent trail, the voice-samples bucket, ownership of a voice id (0117)

0117 (`0117_voice_profiles.sql`, `docs/CUSTOM_VOICE.md`) is **dormant**: it adds six tables, 29 functions (and replaces two), three guards and a private
bucket, and nothing in the application or a workflow calls any of it (`tests/test_voice_profiles_migration.py` fails if that
ever stops being true). The one caller is the voice worker (`modules/voice_worker.py`, `tools/voice_worker.py`): it is off unless the
repository variable `NIGHTSHIFT_VOICE_CLONING` is `on` (the owner sets it), nothing starts it, and it calls only the service role's
functions. The ElevenLabs account is on the free plan, which cannot clone, so nothing live can run: a clone job would end as
`provider_not_enabled` (if the subscription says so explicitly) or be parked as `provider_plan_unknown` (if it says nothing).

- **It is not dormant in one respect: the ownership rule.** Three entry points now refuse a provider voice id that is in `voice_profiles`
  unless it is its owner's (or attached to the channel by the owner): a `BEFORE INSERT` trigger on `creative_jobs`, one on `render_jobs`,
  and `channels_config_guard()` (0114's body plus one block, for every writer). With no profile in the table, which is the state on
  apply, every voice id behaves exactly as before.
- **Backfill.** One idempotent statement gives every existing user a random `owner_ref` (`user_voice_refs`). Row count after apply =
  `select count(*) from auth.users`.
- **Dormant at the API.** `request_voice_clone` is granted to nobody; the grant ships with the worker, the UI and the Actions pre-flight
  (`docs/CUSTOM_VOICE.md`, "Hard gate": the database rule does not cover the GitHub Actions backend).
- **Drift guard in the file.** A `DO` block raises if the live `channels_config_guard()` or `audit_action_allowed()` is not the 0114 / 0116
  body (md5 of the body with white space collapsed) or 0117's own.
- **Is it working?** The verify block at the bottom of the file (every column true) and the storage-policy queries there.
- **Replaced on their latest bodies:** `channels_config_guard()` (0114) and `audit_action_allowed()` (0116, plus eight `voice.*` names).
  Re-running 0114 or 0116 afterwards would put the old body back (the voice check on channels gone; the voice audit writes would fail
  loudly): re-apply 0117 after it. The 0086 trigger is not touched.
- **Undo.** `docs/sql/rollback_0117_voice_profiles.sql` (owner-applied; the lab applies it to a database built from every other migration,
  compares the two restored functions byte for byte, then re-applies 0117). It keeps the tables, their rows and the bucket.
- **Replay.** `create ... if not exists`, `create or replace`, drop-then-create for triggers and policies, revoke then grant: a replay
  keeps every row (`tests/security/test_sec_voice_profiles.py`).
- **Review.** Needs the independent security review before merge: it adds a closed bucket, restrictive policies on `storage.objects`,
  append-only tables and a rule on three hot paths.

## A spend limit an editor cannot raise or remove; the Channels page's settings in one atomic write (0119)

0119 (`0119_channel_settings_guard.sql`; 0118 belongs to the series-tables builder) is **live on apply**: it changes who may write a channel's
`agent_config.spend_ceiling_usd`, the one number that stops a channel spending. It adds two functions and replaces one; it alters no table,
trigger, policy or table grant and rewrites no row (`tests/test_channel_settings_guard_migration.py` pins that).

- **The rule.** `channels_config_guard()` (0117's body, character for character, plus ONE marked block) refuses a write by the browser roles
  that raises or removes a limit that is in force, unless the caller administers the channel's organization. Setting a first limit, keeping it
  and lowering it stay open to an editor. "In force" is the worker's reading on both sides (`channel_spend_ceiling(jsonb)` mirrors
  `modules/channels._as_optional_float`), so text, 0, a boolean, a list, an overflow or Unicode digits are "no limit" and cannot be used to
  dodge it. Refusal: SQLSTATE 42501, message `spend_ceiling_lock: ...`, hint `spend_ceiling_lock` (the page words it in en, ru and uz).
  The service role, the SQL editor and the definer functions are not held to it, as for every other check of the guard.
- **The function.** `patch_channel_agent_config(p_channel_id, p_patch)`, granted to signed-in users only, merges a patch of four keys
  (`spend_ceiling_usd`, `pinned_comment`, `watch_next`, `storyboard_review`; a JSON null removes a key) in a single `UPDATE`, so concurrent
  writers keep each other's keys. It is **security invoker on purpose**: it runs as the caller, so the guard above holds it to every rule
  (storyboard review is still an administrator's), and it cannot become a way round the lock. Any other key, a non-object or empty patch, or
  a value of the wrong kind is refused (SQLSTATE 22023, hint `invalid_patch`); a channel the caller cannot write reads the same whether it
  exists or not (42501, hint `channel_not_writable`).
- **Deploy order.** Apply 0119, then deploy the app: until the function exists the Channels page says the setting cannot be saved right now
  (it never falls back to writing the whole blob). Before the app is deployed the old page keeps working and is simply held to the new rule.
- **What changes for an editor.** The Voice, Cast and style-preset editors still write back the whole blob they loaded. If an administrator
  lowered, set or removed a limit after such a page was drawn, its save is now refused (it would have undone the administrator's change
  silently before); reload and save again.
- **Drift guard in the file.** A `DO` block raises if the live `channels_config_guard()` is neither 0117's body nor 0119's own (md5 of the
  body with white space collapsed). Re-running 0117 afterwards is refused for the same reason: re-apply 0119 on top of a fresh 0117 only.
- **Is it working?** The verify block at the bottom of the file (every column true), and the query there that lists the channels that carry a
  limit today with the number the worker enforces for each.
- **Undo.** `docs/sql/rollback_0119_channel_settings_guard.sql` (owner-applied; puts 0117's body back byte for byte, drops the two functions,
  refuses a body it has not seen; the lab applies it and re-applies 0119). After it an editor can raise or remove a limit again and the page
  cannot save its settings until the page change is reverted too.
- **Review.** Needs the independent security review before merge: it changes the guard of the channels table, which every channel write meets.

## Series Factory S2: series_plans, series_episodes, the series_plan queue kind (0120)

0120 (`0120_series_tables.sql`, `docs/SERIES_FACTORY.md`, "Slice S2") adds two tables, eight callable and internal functions, three trigger
functions, the queue kind `series_plan` with its link column, and **replaces two live functions on their latest bodies**. Nothing in the
application, the worker or a workflow calls any of it (`tests/test_series_tables_migration.py` fails if that ever stops being true).

- **Replaced on their latest bodies, verbatim plus marked additions:** `render_job_params_valid()` (0029's; the optional `series` slug and the
  rule for the new kind) and `render_jobs_payment_guard()` (0111's; one block at the top: a job linked to a series plan must be exactly the job
  that plan queued). A `DO` block at the top raises if either live body is not the repo's (md5 with white space collapsed) or 0120's own.
  Re-running 0029 or 0111 afterwards would put the old body back: re-apply 0120 after it (the lab tests that replay 0111 do).
- **Dormant at the API.** `request_series_plan` is granted to nobody (the grant ships with the worker and the UI, S3): it queues a job the live
  worker has no handler for. `start_series_episode` and `quote_series_episode` are granted to signed-in users but have no episode to act on until
  the worker's `finish_series_plan` has run.
- **Python moves with the database.** `modules/run_request.ALLOWED_PARAMS` gains `series` in the same change (`tests/test_queue_worker.py` and
  `tests/test_series_dispatch.py` compare it with the migration). A worker that knows `series` before the migration is applied is harmless: the
  database refuses such a job until then.
- **Undo.** `docs/sql/rollback_0120_series_tables.sql` (owner-applied): refuses while a planning job or a run with a series is queued or running,
  deletes the finished planning rows, strips `series` from finished runs, puts both functions back byte for byte (and refuses to if a later
  change touched either), drops the callable functions, and KEEPS the two tables (the record of every plan and every paid start).
- **Apply as ONE transaction** (SQL editor, `apply_migration`, or `psql --single-transaction -v ON_ERROR_STOP=1`). Numbered 0120 because 0119 merged first; 0118 is unused.
- **Before `request_series_plan` is granted:** the conditions in `docs/SERIES_FACTORY.md` (per-user cap, a worker handler, voice-guard interplay, language names).
- **Is it working?** The verify block at the bottom of the file (every column true).
- **Review.** Needs the independent security review before merge: it replaces the payment guard every queued run passes through, and it adds a
  function that holds credits.

## Custom voice gates: stranded clone jobs, the overdue sweep, the oracle on `channel_voice_config_problem` (0121)

0121 (`0121_voice_job_gates.sql`, `docs/CUSTOM_VOICE.md`, "Gates before the owner may enable `NIGHTSHIFT_VOICE_CLONING`") is **live on apply**:
it **replaces two live functions on their latest bodies, verbatim plus marked additions**, and adds three. It writes no row, alters no table,
trigger, policy or table grant, grants nothing to anyone who had nothing, and does **not** grant `request_voice_clone` or touch
`NIGHTSHIFT_VOICE_GATE_STRICT`. Numbered 0121 because 0119 and 0120 are merged and 0118 is unused (no open pull request adds a migration).

- **Replaced on their latest bodies:** `claim_voice_job()` (0117's body, character for character, plus ONE marked block: **G2**, a clone job
  whose profile is deleted or rejected is ended once as `cancelled` / `expired` with the word `profile_not_pending`, and its purge /
  provider deletion is queued, so a job a worker parked and the owner then deleted can no longer stay queued and block
  `purge_voice_records`, and with it the deletion of an account or an organization) and `channel_voice_config_problem()` (now a wrapper:
  0117's body lives on unchanged as `channel_voice_config_problem_core`, callable by nobody). A `DO` block at the top raises if either live
  body is not 0117's (md5 with white space collapsed) or 0121's own, or if one of the three new names already holds another body.
  Re-running 0117 afterwards puts 0117's two bodies back: re-apply 0121 after it (the lab tests that replay 0117 do).
- **Added, service role only:** `voice_requeue_overdue(p_older_than interval default '3 hours')` (G3: failed purge and provider-deletion jobs
  back in the queue with their attempts reset; at most 20 a call, 1 hour to 30 days in plain seconds (no months), never a clone, never where
  the work must not run; a racing delete skips that row) and
  `voice_overdue_report()` (counts and ages in closed fields, no ids).
- **The oracle, narrowed (not closed).** A signed-in user could ask `channel_voice_config_problem` about any channel and any 20-character id and
  learn whether the id is somebody's clone. The exact answer now goes to the service role (the Actions pre-flight) and to the channels guard;
  any other caller is asked one voice key at a time (so one key's answer never depends on, or reveals, the other) and gets the truth only as
  a member of the channel's organization and only about a voice that is theirs or was requested in that organization; otherwise the answer an
  id that is no voice gets. **Residual:** the entry guards (Studio tts, render jobs, `agent_config` writes) still refuse a clone the writer may
  not use, so any signed-in user with a workspace of their own can still confirm a known id through them. It is a decision for the migration
  that grants `request_voice_clone`; `docs/CUSTOM_VOICE.md` says so. No timing claim is made.
- **Python moves with the database.** `tools/voice_worker.py --sweep` (exit 0 nothing overdue, 1 something is, 2 the database could not
  answer) is the one caller of the two new functions; **nothing starts it**. `purge_sample` also sweeps a deleted profile's labelled voices
  now. Both are harmless before the file is applied (`--sweep` exits 2 and says the functions are not available).
- **Apply as ONE transaction** (SQL editor, `apply_migration`, or `psql --single-transaction -v ON_ERROR_STOP=1`).
- **Undo.** `docs/sql/rollback_0121_voice_job_gates.sql` (owner-applied; refuses a body it has not seen, puts 0117's two bodies back byte for
  byte with their grants, drops the three functions; a queue row already ended stays ended). The lab applies it and re-applies 0121.
- **Is it working?** The verify block at the bottom of the file (every column true), and `select public.voice_overdue_report();`.
- **Review.** Needs the independent security review before merge: it changes who may learn that a voice id exists, and it makes the queue
  function every worker calls end rows on its own.

## Series Factory: the format-template carrier (0122)

0122 (`0122_series_template_carrier.sql`, `docs/SERIES_FACTORY.md`, "Format templates") is **live on apply**: it adds one nullable column, **replaces
three live functions on their latest bodies (0120's), verbatim plus marked lines**, and **replaces one callable** (the seven-argument
`request_series_plan` is dropped, an eight-argument one is created). It **grants nothing to anyone**: `request_series_plan` is callable by nobody before
and after, `tests/test_series_template_migration.py` and the lab fail if any migration grants either signature. It writes and rewrites no row, calls no
provider and does not touch credits, holds, publishing or privacy. Numbered 0122 because 0121 merged last and no open pull request adds a migration
(checked with `gh api` when the PR was opened: the open #602 and #606-#609 touch nothing under `supabase/`); 0118 is still unused.

- **The carrier.** `series_plans.template_id text null`, `CHECK (template_id is null or template_id in ('myth_vs_fact', 'top5_countdown',
  'one_question_one_answer'))`, frozen with the other terms by `series_plans_terms_frozen` (0120's body plus one line). The three words are also in the
  request function and in the params validator; a fourth format is a new migration.
- **Replaced, md5-pinned (white space collapsed), refusing any other live body:** `render_job_params_valid` (an optional `template` key: a string of the
  closed list, on a `series_plan` job only; `is distinct from`, so a NULL kind cannot slip past), `render_jobs_payment_guard` (two lines in the series-plan
  block: the job's `template` must equal the plan's `template_id`), `series_plans_terms_frozen`. The live values to read BEFORE applying are in
  `docs/SERIES_FACTORY.md` and in the file's header, with the query.
- **A new signature is a new function.** `request_series_plan(..., p_template text default null)` is 0120's body plus the validation (exactly one of the
  three words, or NULL; not trimmed or defaulted; judged after the caller is known), the format in the idempotency hash (only when there is one: a request
  without a format hashes exactly as under 0120, so a plan made before the migration still replays; a replay with another format is
  `idempotency_conflict`), the column, and the job param. It is **revoked from public, anon, authenticated and service_role** right after it is created
  and the old signature is dropped (no `cascade`). The file refuses to drop the old one unless it is 0120's body **and** executable by nobody (a NULL ACL
  counts as executable: the default includes public), so a grant made by hand stops the apply instead of being dropped silently.
- **The end state is asserted inside the transaction** (the last block): the three bodies and the new function hold this file's text, the old signature
  is gone, the new one is executable by nobody, the column is nullable text and the check is validated. Any failure rolls the whole file back.
- **Python and TypeScript move with it.** The worker reads `template_id` (and, if PostgREST says the column does not exist, reads again without it: no
  format is then a fact); `plan_series(..., template=...)`; the form sends `p_template` only when a format is picked, so it works before and after the
  migration. `run_request.ALLOWED_PARAMS` does **not** gain `template` (only a planning job carries it; `tests/test_series_template_migration.py` compares
  the database's allowed list with it).
- **Re-running 0120 afterwards** is refused by its own drift guard (its two bodies are now 0122's): take 0122 off first with its rollback, as the lab tests do
  (`sec_db.take_off_0122`), then put it back.
- **Apply as ONE transaction** (SQL editor, `apply_migration`, or `psql --single-transaction -v ON_ERROR_STOP=1`).
- **Undo.** `docs/sql/rollback_0122_series_template_carrier.sql` (owner-applied): refuses if any of the four live bodies is not 0122's, if any plan asked for
  a format (dropping the column would lose that record), or if any queue row carries a `template` param (the 0120 validator would refuse the row on its next
  update: a CHECK is evaluated again on every update). Otherwise it puts 0120's three bodies back byte for byte, re-creates the seven-argument function
  revoked from every API role, drops the eight-argument one, and drops the check and the column. The lab applies it, compares with a database that never had
  0122, and applies 0122 again.
- **Is it working?** The verify block at the bottom of the file (every column true).
- **Review.** Needs the independent security review before merge, and a person reading the live hashes first: it replaces the payment guard every queued
  run passes through, and it drops and re-creates a function.

## Series Factory: per-person and platform-wide plan caps (0127)

0127 (`0127_series_plan_caps.sql`, `docs/SERIES_FACTORY.md`, "Plan caps") is **live on apply and dark**: it **replaces one function** (the eight-argument
`request_series_plan`, on 0122's body plus lines marked `-- 0127`, md5-pinned: BEFORE `e38342a6c8511d5eadb1f99ab38fb6aa`), adds one table
(`series_plan_cap_settings`, one row, closed to every API role) and two internal trigger functions. It **grants nothing**: `request_series_plan` is executable by
nobody before and after, and the file refuses to run, and its end state refuses to commit, if it is executable by public or an API role. It writes no plan row,
calls no provider and touches no credit, hold, publishing or privacy rule. Numbered 0127 as asked; no open pull request adds a migration (checked with `gh api`
when the PR was opened: the open #624-#629 touch nothing under `supabase/`); 0123 is unused and left to the migration that reserved it.

- **What it enforces (finding F4).** 3 plans per person (any organization) and 30 for all organizations per rolling 24 hours, after the organization's 5 (0120),
  counted from `series_plans`; failed and expired plans count (even an expired one whose queue row was cancelled and spent no model call, so a worker outage or a spent Gemini quota burns the caps); a replay of an accepted press is never refused. A refusal raises NS429 with the closed message
  `series_user_cap` (detail `limit=3 per 24 hours`) or `series_global_cap` (no detail) and rolls everything back. Both are counted under one platform-wide advisory lock, always taken
  after the organization's (0120).
- **The owner's numbers.** `select * from public.series_plan_cap_settings;` (expects `3, 30`); change them in the SQL editor, no deploy; pause planning with `global_daily_cap = 0`, not `user_daily_cap = 0` (a person cap of 0 tells someone who made no plan that they reached their limit); a fractional value such as 2.5 is accepted and rounds to 3. A missing row
  reads as the defaults. A replay never undoes the owner's edit (`on conflict do nothing`).
- **Order with 0124 / 0125 / 0126:** none replaces an object the others touch; the lab applies the four in four orders and compares the end states.
- **Re-running 0122 afterwards** is refused by its own drift guard (its `request_series_plan` body is now 0127's): take 0127 off first with its rollback, as the lab
  tests do (`sec_db.take_off_0127`; `sec_db.take_off_0122` does it for you).
- **Apply as ONE transaction.** `set local lock_timeout = '5s'`; the last block asserts the end state.
- **Undo.** `docs/sql/rollback_0127_series_plan_caps.sql` (owner-applied): refuses a body that is not 0127's and refuses while the function is granted; puts 0122's
  body back byte for byte; drops the table (copy the numbers out first). Run it BEFORE `rollback_0122_series_template_carrier.sql`.
- **Review.** Needs the independent security review before merge, and a person reading the live hash first.

## Edited pictures remember their original (0128)

0128 (`0128_upload_parent_asset.sql`, `docs/IMAGE_EDITOR.md`, "The link to the original") is **live on apply and dark**: it adds one nullable column
(`media_uploads.parent_asset_id`, `ON DELETE SET NULL`, a partial index), **adds one function overload** (the seven-argument `request_upload`, a thin wrapper
over 0051's six-argument one) and **replaces one function** (`register_asset`, on 0051's body plus eleven lines marked `-- 0128`, md5-pinned: BEFORE
`233cdbb722c76a434f08d929bafa4e27`). It adds no table, no policy and no grant on any table; the new overload is granted to `authenticated` only (as 0051's two),
revoked from public, anon and service_role. Nothing happens until the image editor is switched on (`NIGHTSHIFT_IMAGE_EDITOR`): the only caller that names a parent.

- **What it enforces.** The parent of an upload must be a live image of the organization uploaded to, and the upload itself an image (by the kind `request_upload` derives; also re-checked on what the worker found in the file), checked after sign-in and membership; every refusal
  (another organization's, deleted, a video, made up) is the same P0002 `reason=parent_not_found`. `register_asset` takes the parent from the ticket
  only, re-checks it (a parent gone = no link, never a failed upload) and the worker's own same-organization check (0038) still runs.
- **Roll-out.** Either order with the Command Center and the worker (the Command Center feature-detects the overload and saves without a link otherwise).
- **Drift guard.** Refuses (changes nothing) if the live `register_asset` is neither 0051's body nor its own; the last block asserts the end state.
- **Apply as ONE transaction.** `set local lock_timeout = '5s'`.
- **Undo.** `docs/sql/rollback_0128_upload_parent_asset.sql` (owner-applied): refuses a body that is not 0128's and refuses while a ticket in flight carries a
  parent; puts 0051's body back byte for byte; drops the overload, index, constraint and column. Links already written on `media_assets` stay.
- **Review.** Needs the independent security review before merge, and a person reading the live `register_asset` hash first.

## An export in another frame (0129)

0129 (`0129_editor_export_frame.sql`, `docs/MULTI_RATIO_EXPORT.md`) is **live on apply and dark**: it adds three nullable columns to `editor_exports`
(`frame_preset`, `frame_width`, `frame_height`, one CHECK), **adds one internal function** (`editor_export_frame(text)`, the closed list of export formats,
no API role may call it) and **adds one function overload** (the three-argument `request_editor_export`: 0054's two-argument body plus the lines marked
`-- 0129`). It **replaces no function**: the two-argument `request_editor_export` is not touched (md5 `6d37b4d75092708981c28a56879c89b4` before and after).
It adds no table, no policy and no grant on any table; the overload is granted to `authenticated` only (as the two-argument one), revoked from public, anon
and service_role. Nothing calls it until `NIGHTSHIFT_MULTI_RATIO_EXPORT` is on.

- **What it enforces.** The frame must be an id of the database's own list (the five of `schemas/export_presets.json`; a pin test compares them), looked at
  only after sign-in and membership; anything else is NS400 `invalid_frame`. Width and height on the row come from the list, never from the caller. Every
  gate of 0054 is there in 0054's order; each frame is one export against the organization's three in flight and twenty a day.
- **The one rule with a new shape.** "One export at a time per project" is, in the new overload only, "one at a time per project per frame size" (a plain export in flight has the size of the document it copied, so a format of the project's own size is refused beside it).
- **Roll-out.** Either order with the Command Center and the worker; see `docs/MULTI_RATIO_EXPORT.md`. The switch goes on only when both run this version.
- **Drift guard.** Refuses (changes nothing) if the live two-argument `request_editor_export` is not 0054's body (the overload is a copy of it), or if a
  three-argument overload or an `editor_export_frame` that is not its own already exists; the last block asserts the end state.
- **Apply as ONE transaction.** `set local lock_timeout = '5s'`.
- **Undo.** `docs/sql/rollback_0129_editor_export_frame.sql` (owner-applied): refuses a body that is not 0129's and refuses while an export in flight carries a
  frame; drops the overload, the list, the check and the three columns. Exported videos stay in the library.
- **Review.** Needs the independent security review before merge, and a person reading the live two-argument `request_editor_export` hash first.

## The operator's Customers page (0138)

0138 (`0138_operator_customers.sql`, the Command Center's `/{channel}/customers`) is **live on apply and read-only**: it **adds three
functions** and nothing else (no table, column, index, policy or trigger; it **replaces nothing**). `operator_customer_totals()` (people,
workspaces, active workspaces, credits spent / bought / granted, paid in USD with other currencies counted apart, outstanding balances),
`operator_customer_daily(p_days)` (1-90 UTC days: new workspaces, credits spent, workspaces that spent) and
`operator_customer_accounts(p_search, p_sort, p_limit, p_offset)` (one page of at most 100 workspaces, searched as plain text, sorted
and paged in the database, `total_count` on every row). Each is a stable SECURITY DEFINER with `search_path = public, pg_temp` that
refuses anyone but a signed-in platform owner/admin (42501 "not available") before it reads anything or looks at an argument;
granted to `authenticated` only, revoked from public, anon and service_role. The operator's own workspace (`default_org_id()`) is in
none of the numbers.

- **What "spent" means.** Ledger `capture` rows less positive `refund` rows (a failed paid download given back, 0030). A `reserve` is a
  hold and a `release` gives it back: neither is a spend, and an open hold is `reserved`, not spent. A negative `refund` takes back a
  refunded purchase and is not a spend either.
- **Drift guard.** Refuses (changes nothing) if one of the three names exists with a body that is not this file's; the last block
  asserts each body by md5, the grants, definer, stability and the fixed search_path. Pins: totals `938bff459e8a932a7ffc9d078f0d6137`,
  daily `e80c9c92cf7a1625f02bc585ed549660`, accounts `ed07a54a29c3110fcf03531c79c47984`.
- **Apply as ONE transaction.** `set local lock_timeout = '5s'`. Takes no lock on any table beyond reading the catalog.
- **Undo.** `docs/sql/rollback_0138_operator_customers.sql` (owner-applied): refuses a body that is not 0138's, drops the three functions.
  Nothing else is touched by either file.
- **Tests.** `tests/test_operator_customers_migration.py` (the file, pinned) and `tests/security/test_sec_operator_customers.py` (the lab:
  every customer, anon and the service role refused, refused before argument checks, the exact figures of a seeded world — captures
  counted, released and open holds not, a refunded download subtracted, a retried webhook one payment, EUR never dollars, the operator's
  workspace left out — search as plain text, sorting and paging, bad arguments, read-only, a replay, the rollback, the drift guards).
  The lab's `auth.users` stand-in gained GoTrue's `last_sign_in_at` column.
- **Numbering.** 0138, after 0136 (applied live) and 0137 (Character Studio, #686): it names nothing of theirs, and 0137 alters no table
  these functions read. The numbering tests of 0127, 0131 and 0133 list both 0137 and 0138 as reviewed.

## Exports up to 1080p, sold by the started minute (0136)

0136 (`0136_editor_export_paid_1080p.sql`, `docs/HIRES_EXPORT.md` "Up to 1080p") is **live on apply and changes nothing until the owner
sets the price**: it **adds** one nullable column, `credits_per_minute_1080p`, to 0132's price row (seeded NULL = free) and one internal
function (`editor_export_price_1080p()`, nobody's), and **replaces** 0132's three `request_editor_export` bodies, `quote_editor_export`,
`editor_export_hires_terms` and the price trail with 0132's bodies plus only marked `-- 0136` lines (a pin test strips them and compares).
While the price is set: the two- and three-argument calls refuse `export_needs_quote` (NS409), and the four-argument one sells a free id
or `project` (the project's own frame up to 1080p) with the paid tiers' quote, hold (charge raised to job_minimum) and capture of the
charge. One lock order in every overload (0054's). It also **adds** `editor_doc_rendered_length(jsonb)` with its helpers
`editor_ms(double precision)` and `editor_jnum(jsonb)` (nobody's). These give the length the renderer renders, speed curves included,
to the millisecond. The paid request and the quote use it for the length and the minutes, so 0132's `hires_speed_curve` refusal goes. A
curve the renderer would refuse is `invalid_speed_curve`. The quote says `curve_sold: true`.

- **Drift guard.** Refuses (changes nothing) if a function it replaces is neither 0132's body nor its own, or if 0132's money, settle,
  guard or list is not 0132's. The last block asserts every body by md5, the grants and the column.
- **Apply as ONE transaction.** `set local lock_timeout = '5s'`.
- **Undo.** `docs/sql/rollback_0136_editor_export_paid_1080p.sql` (owner-applied; before 0132's rollback): puts 0132's bodies back
  byte for byte, drops the column and the three length functions. 0132's lab tests take 0136 off first where they test 0132's file (`sec_db.take_off_0136`).
- **Tests.** `tests/test_editor_export_paid_1080p_migration.py` (the file, pinned), `tests/security/test_sec_editor_export_paid_1080p.py`
  (NULL = free, price 1 with job_minimum 30: hold 30, capture 1, release 29; legacy refusals; races across every entry point; the file),
  `tests/security/test_sec_editor_rendered_length.py` (2,260 seeded documents: SQL length = Python `duration_s` to the ms, the same minutes).
- **Numbering.** 0134 and 0135 are reserved by other work; 0136 names nothing of theirs.
- **Prices.** Owner-approved 2026-11-11: 1 up to 1080p (and 3 / 5 for 1440p / 4K). Set them only after the deploy and with both
  export switches on in the web and the worker.

## 1440p and 4K exports, sold by the started minute (0132)

0132 (`0132_editor_hires_export.sql`, `docs/HIRES_EXPORT.md`) is **live on apply and sells nothing**: both prices are seeded NULL ("not on sale").
It **adds** four nullable columns to `editor_exports` (`quoted_credits` = the charge, `held_credits` = the hold, `credit_ref`, `charged_credits`) and one
CHECK (`editor_exports_hires_terms`: a frame above 1080p carries its quote, the hold is never below the charge, 300 s / 180 s at most, 4K at most
30 fps), **replaces** 0129's CHECK `editor_exports_frame_shape` (ceiling
2560x1440 → 3840x2160) and 0129's list `editor_export_frame(text)` (its five rows plus four paid ones, value for value `schemas/export_presets.json`),
and **adds** one table (`editor_export_hires_prices`, one row, closed to every API role, changed in the SQL editor only, a change leaves a
`security_events` row), a settling trigger on `editor_exports`, three internal functions, `quote_editor_export` and the four-argument
`request_editor_export` (both granted to `authenticated` only). It **replaces** the two- and three-argument `request_editor_export` with 0054's /
0129's bodies plus only the marked lines that refuse above 1080p (`hires_needs_paid_export`: a project whose own frame is bigger, or a paid frame
of the list); an export up to 1080p is free and what it was. **Not behind the switch**: from apply, a project whose own frame is above 1080p is
not exported free (0 such projects on 2026-11-11).

- **The money.** The charge is the price per started minute × the minutes, with no `job_minimum` floor; the hold is the charge raised to
  `job_minimum` (0133's rule). Hold at request (after every limit) via `creative_platform_reserve`, started at once; capture the charge when done
  (the rest of the hold goes back), release when failed,
  on every path that ends an export (one BEFORE UPDATE OF status trigger), once. A hold that is gone when the worker claims the export fails it
  (`credits_released`) before any render. A held paid export takes one of the plan's parallel runs (`parallel_runs`).
- **Drift guard.** Refuses (changes nothing) if the two- or three-argument `request_editor_export` is neither 0054's / 0129's body nor its own, if the list is
  neither 0129's nor its own, or if any name it creates exists with another body. The last block asserts every body by md5, every grant, the
  checks, the trigger, RLS and the price row.
- **Apply as ONE transaction.** `set local lock_timeout = '5s'` (two constraints are dropped and added on `editor_exports`).
- **Undo.** `docs/sql/rollback_0132_editor_hires_export.sql` (owner-applied; before 0129's rollback): refuses a body that is not 0132's and refuses
  while a paid export is queued or rendering; puts 0129's list, 0054's and 0129's request bodies back byte for byte and 0129's frame check (NOT
  VALID while a finished 4K row exists).
- **Prices.** Set them only once `NIGHTSHIFT_HIRES_EXPORT` is on in the media worker (`docs/HIRES_EXPORT.md`, "The switch and the roll-out").
- **Tests.** `tests/test_editor_hires_export_migration.py` (the file, pinned; the caps of SQL, Python and TypeScript compared),
  `tests/security/test_sec_editor_hires_export.py` (the lab: grants, refusals, hold / capture / release, idempotency, NULL price, caps, a race,
  the rollback). 0129's lab tests take 0132 off first where they replay 0129 (`sec_db.take_off_0132`).
- **Numbering.** 0133 (the brand scan, #674) was merged while 0132 was in review; neither names anything of the other, and the two numbering
  tests (`tests/test_ads_factory_migration.py`, `tests/test_series_plan_caps_migration.py`) list both.

## Saved agent plans (0130)

0130 (`0130_agent_workflow_drafts.sql`, `docs/product/AGENT_NODE_BUILDER.md`) is **live on apply and dark**: it adds two tables
(`agent_workflow_drafts`, `agent_workflow_draft_versions`, one owner-only SELECT policy each, RLS on, no write grant to any API role) and two
SECURITY DEFINER functions with an empty search_path (`save_agent_workflow_draft`, `delete_agent_workflow_draft(uuid)`), granted to `authenticated`
only and revoked from public, anon and service_role. It **replaces no function** and touches no older table, grant or policy. Plans belong to one
person (no organization column); another person's id answers P0002 like a missing one.

- **What it enforces.** Every level of the document has an exact key set and checked JSON types; names and labels are counted raw, must hold a
  visible character and none of the BR-L-120 class; positions are plain integers in bounds; node types come from a closed list; an export needs an
  incoming edge; 150 KB per document, 50 plans per person, the newest 30 versions kept (an older one is pruned in the same locked transaction).
- **Not covered by the switch.** `NIGHTSHIFT_AGENT_DRAFTS_ENABLED` hides the page and routes only; a signed-in person can call both functions
  through PostgREST within those limits.
- **Drift guard.** The last block asserts the end state (grants incl. service_role, RLS, one policy per table, definer + search_path, size CHECK).
- **Apply as ONE transaction.** `set local lock_timeout = '5s'` (the foreign key to `auth.users` takes a SHARE ROW EXCLUSIVE lock there).
- **Undo.** `docs/sql/rollback_0130_agent_workflow_drafts.sql` (owner-applied): refuses a function body that is not 0130's and refuses while any
  plan exists unless its `set local` override line is turned on; drops both functions and both tables.
- **Review.** Independent security review done (two rounds) before merge.

## Ads Factory, Phase 1: brand kits, products, campaigns, concepts (0131)

0131 (`0131_ads_factory.sql`, `docs/ADS_FACTORY.md`) is **live on apply and dark**: it **adds seven tables** (`brand_kits`, `brand_products`,
`brand_product_images`, `ad_campaigns`, `ad_campaign_products`, `ad_concepts`, `ads_factory_cap_settings`), twelve internal functions and ten member functions.
It **replaces nothing** and adds no column, policy, trigger or grant to any existing object. Nothing in the application calls it until `NIGHTSHIFT_ADS_FACTORY`
is on (the page and `/api/ads/*` are a 404 before that), but the ten member functions are granted to `authenticated` on apply: a signed-in editor can call them
through PostgREST while the page is off, within the caps, and rows made that way make the rollback refuse unless told the rows may go. Nothing in it fetches a
site, calls a model, prices, holds or charges a credit, queues a job or publishes.

- **Who may do what.** Members (viewer and up) read their organization's rows (one SELECT policy per table, `accessible_org_ids('viewer')`). No API role holds
  INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER on any of the seven; anon holds nothing; service_role holds SELECT on the six content tables only. Every
  write is one of ten SECURITY DEFINER functions (pinned `search_path`), granted to `authenticated` alone, each checking sign-in, membership and the editor role.
  Another organization's id and a made-up id are the same `not_found`.
- **Caps** (`ads_factory_cap_settings`, one row, closed to every API role, changed in the SQL editor, a change leaves a `security_events` row of kind
  `ads.factory.caps`): 5 kits per organization, 20 products per kit, 20 campaigns per organization, 24 concepts per campaign. 0 pauses creating. Counted in the
  database under one advisory lock per organization; a missing row reads as the defaults.
- **Drift guard.** Refuses (changes nothing) if a function of one of its names exists with another body; the last block asserts the end state (every body by md5,
  every grant, RLS, the policies, the checks, the foreign keys, the triggers, the settings row).
- **Apply as ONE transaction.** `set local lock_timeout = '5s'`. Applies in any order relative to 0129 and 0130 (it names no object any migration after 0107 creates).
- **Locks.** No function holds a row lock while it waits for the organization's advisory lock: read the row unlocked, check membership and role, take the
  organization's lock, then lock the row FOR NO KEY UPDATE and read it again (and everything else that decides the write). A row locked first deadlocked against
  a parent delete's cascade or an insert's foreign key check under that lock (40P01); the lab races each pair.
- **Undo.** `docs/sql/rollback_0131_ads_factory.sql` (owner-applied): refuses a body that is not 0131's, and refuses while the content tables hold rows unless
  `set local nightshift.ads_rollback_delete_rows = 'yes'` is given in the same transaction (the rows are what people typed). Drops exactly what 0131 added.
- **Tests.** `tests/test_ads_factory_migration.py` (the file, pinned), `tests/security/test_sec_ads_factory.py` (the lab: tenants, roles, caps, races, the rollback).

## Ads Factory, Phase 2: the brand scan (0133)

0133 (`0133_brand_scan.sql`, `docs/ADS_FACTORY.md` "Phase 2") is **live on apply and dark**: it **adds four tables** (`brand_domains`,
`brand_domain_checks`, `brand_scans`, `brand_scan_settings`), nine internal functions, five member functions and five worker functions. It
**replaces nothing**; its only writes to older tables are `accept_brand_scan_fields`'s into 0131's kits and products, through 0131's
cleaning and caps, and a failed scan's own pictures marked deleted in `media_assets`. The scan is **not on sale** until the owner sets `brand_scan_settings.price_credits` (seeded NULL): `request_brand_scan`
refuses `not_on_sale`. The worker (`tools/brand_scan_worker.py`) does nothing unless `NIGHTSHIFT_ADS_BRAND_SCAN=on`.

- **Number.** 0133: 0132 is reserved by another open pull request (the hi-res export); neither names anything the other adds.
- **Who may do what.** Members read their organization's rows; no API role writes any table; the settings are closed. Five SECURITY DEFINER
  member functions to `authenticated` (each checks the editor role; `quote_brand_scan` any member), five worker functions to
  `service_role` only, nine helpers to nobody.
- **Money.** The price is charged as set (exempt from `job_minimum`); a request holds `greatest(price, job_minimum)` (`creative_platform_reserve`;
  reserve_credits is not changed), the worker's finish captures exactly the price and the rest of the hold is released, every failure and the
  stale sweeps release it; the confirmed price (`p_max_credits`) only refuses a higher one; an idempotent replay holds nothing twice.
- **Caps.** One scan in flight per organization (unique index); one organization's share per 24 hours, `org_daily_scans` (20) and
  `org_daily_checks` (200; safety defaults, not yet owner-approved), refused `org_daily_limit`; `platform_daily_scans` (500) and
  `platform_daily_checks` (5000) per 24 hours under a platform lock after the organization's; 10 domains per organization; one check per
  domain per 15 s. A failed scan's stored pictures are deleted from the library (the one write to `media_assets`: `deleted_at`).
- **Drift guard.** Refuses a function of its names with another body; the last block asserts the end state (bodies, grants, RLS, policies,
  checks, the index, the triggers, the settings row).
- **Apply as ONE transaction.** `set local lock_timeout = '5s'`. Needs 0131 (its checks use 0131's text rules).
- **Undo.** `docs/sql/rollback_0133_brand_scan.sql` (owner-applied; run it BEFORE 0131's): refuses a body that is not 0133's, a scan in
  flight, and rows unless `set local nightshift.brand_scan_rollback_delete_rows = 'yes'`. Kits and products accepted from a scan stay.
- **Tests.** `tests/test_brand_scan_migration.py` (the file, pinned), `tests/security/test_sec_brand_scan.py` (the lab: roles, the price,
  the domain rule, holds / captures / releases, idempotency, caps and races, the result checks, accepting, the rollback).

## The brand scan's follow-up (0134)

0134 (`0134_brand_scan_followup.sql`, `docs/ADS_FACTORY.md` "Known limits (Phase 2)") **replaces one function**, 0133's
`brand_scan_fail_locked(uuid, text)`. A failed scan no longer deletes a picture that a brand kit (`brand_kits.logo_asset_id`) or a product
(`brand_product_images.asset_id`) references. The scan's pictures are locked FOR UPDATE first, so a kit or product write that is still
open is waited for, and the delete is a statement of its own, which reads the kits and products after that wait.
- **Number.** 0134: 0132 is taken by an open pull request (the hi-res export), and 0137 is reserved for character studio.
- **Guards.** The body must be 0133's (`67e8ee83bde9ec4512a3d6135c9c07ee`) or 0134's own (`fd10914ccff5aa66264ab96265e59c38`, a replay).
  The columns of 0131's tables that reference `media_assets` must be exactly those two, or the file refuses. The end state checks the
  body, that no API role can execute it, that it is SECURITY DEFINER with a pinned search_path and has no overload, and that 0133's three
  callers still reach it.
- **Lock order.** It takes no advisory lock (0131's rule). The picture row locks come after the scan row lock its callers hold, the same
  order `accept_brand_scan_fields` uses.
- **No price.** It does not touch `brand_scan_settings`. The price is set at go-live, after the worker runs.
- **Undo.** `docs/sql/rollback_0134_brand_scan_followup.sql` puts 0133's body back, byte for byte. Run it BEFORE 0133's rollback, which
  refuses any body but 0133's.
- **Tests.** `tests/test_brand_scan_followup_migration.py` (the file, pinned) and `tests/security/test_sec_brand_scan_followup.py`
  (the lab: every failure path, each filter, a real concurrent kit write, the guards, a replay, the rollback chain). Lab tests that
  replay or roll back 0133 take 0134 off first (`sec_db.take_off_0134`).
## Character Studio: priced character swaps, the consent trail, the gallery (0137)

0137 (`0137_character_studio.sql`, `docs/CHARACTER_STUDIO.md`) is **live on apply and dark**: it **adds six tables** (`character_swap_models`,
`character_swap_settings`, `character_swap_consents`, `character_swap_jobs`, `character_swap_templates`, `character_swap_template_samples`), twelve
internal functions, four member functions and four worker functions. It **replaces nothing** and names no object of the Ads Factory or of
`creative_jobs`. Nothing is **on sale** until the owner sets `character_swap_models.credits_per_usd` per model (seeded NULL): `request_character_swap`
refuses `not_on_sale`. The worker (`tools/character_swap_worker.py`) does nothing unless `NIGHTSHIFT_CHARACTER_STUDIO=on`; the page and the routes are a 404.

- **Number.** 0137, after 0136 (#685, applied live). It was first numbered 0135 (0134's and 0136's headers still say 0135 is reserved for it) and
  renumbered with the same body, so it applies after 0136 instead of out of order; 0135 stays unused. None of 0132-0136 names anything 0137 adds, and
  0137 names nothing of theirs (tests/test_character_studio_migration.py checks it). The numbering tests of 0127, 0131 and 0133 list 0137 as
  reviewed; 0137's own does not forbid later numbers.
- **Who may do what.** Members (viewer and up) read their organization's jobs and consents; any signed-in person reads the gallery; the models and the
  settings are closed to every API role. Four SECURITY DEFINER member functions to `authenticated` (quote any member; consent, request and cancel an
  editor), four worker functions to `service_role` only, the helpers to nobody. The samples script's service key may insert and update a sample row.
- **Money.** The charge is the database's (the vendor's USD per clip second at the resolution x whole seconds x credits_per_usd, rounded up to the cent);
  a request holds `greatest(charge, credits_round_up(job_minimum))` (`reserve_credits` and `job_minimum` unchanged), the finish captures exactly the
  charge (`capture_credits(ref, charge, false)`), every failure, a cancel and the stale sweeps release it; `p_max_credits` is compared with the charge and
  refuses NaN and the infinities; an idempotent replay holds nothing twice. The vendor task id is recorded before polling; a finish without one is refused.
- **Consent.** Append-only trail (ENABLE ALWAYS triggers, no foreign key), five declarations, one consent per job, within the hour, of the same person,
  model, video and pictures. A keyword screen on the prompt (real or public people, minors). Seedance only for the organization's own generated
  BytePlus clip of the last 30 days.
- **Caps.** One job in flight per organization (unique index); 10 per organization and 200 per platform per 24 hours; 20 in flight on the platform;
  100 consents per organization per day. Counted under the organization's lock, then the platform's (0127's order).
- **Locks (0131).** Read unlocked, check the role, take the organization's advisory lock, then lock rows (the inputs FOR SHARE, a job FOR NO KEY UPDATE)
  and read them again.
- **Drift guard.** Refuses a function of its names with another body; the last block asserts the end state (bodies, grants, RLS, policies, checks, the
  index, the triggers and their ENABLE ALWAYS, the seeded rows).
- **Apply as ONE transaction.** `set local lock_timeout = '5s'`.
- **Undo.** `docs/sql/rollback_0137_character_studio.sql` (owner-applied): refuses a body that is not 0137's, a job in flight, and rows people made
  unless `set local nightshift.character_swap_rollback_delete_rows = 'yes'`. Outputs stay in the library.
- **Tests.** `tests/test_character_studio_migration.py` (the file, pinned), `tests/security/test_sec_character_swap.py` (the lab: grants, cross-org,
  consent, the money ledger at job_minimum 30, caps, the worker's task rule, races, the rollback and re-apply, touching nothing else).

## The owner's model switch (0124)

0124 (`0124_model_switch.sql`, `docs/MODEL_SWITCH.md`) is **live on apply and dark**: it replaces five functions that exist on the live
database (`sellable_models`, `creative_price`, `advance_creative_job`, `api_creative_model_ok`, `api_creative_refusal`) and one RLS policy
(`model_registry_select`), each on the body the repo says is latest (md5 drift guard), and adds four tables and fifteen functions (eleven callable, four trigger functions).

- **Number.** 0124: 0122 is the Series Factory template carrier (merged, #610); 0123 belongs to the owner model-API-keys migration (branch
  `claude/owner-model-api-keys`, not merged when this was written; no object in common). A gap is normal (0113 and 0118 are unused).
- **Is it off?** `select enforced, auto_suggest from public.model_availability_settings;` must read `false, false`. While `enforced` is false
  `model_is_available()` answers true for every model, the replaced functions return what they returned, and `owner_set_model_switch`
  refuses (`not_enforced`). The seed is `on conflict do nothing`: a replay never undoes what the owner set.
- **Wired?** Not until the repository variable `NIGHTSHIFT_MODEL_SWITCH` is `on` (the Models page's Switches view, `POST /api/owner/model-switch`,
  and the queue worker's pre-spend gate for channel runs). The two are separate on purpose.
- **Undo.** `update public.model_availability_settings set enforced = false;` for behaviour; to remove the objects
  `docs/sql/rollback_0124_model_switch.sql` (owner-applied; refuses a body it has not seen; copy the log out first, it drops it).
- **Apply as ONE transaction.** The file refuses a half-applied state and takes `set local lock_timeout = '5s'`.
- **Review.** Needs the independent security review before merge: `docs/MODEL_SWITCH.md`, "What the independent security review must verify".
## A model past its vendor's announced shutdown date is not sold (0125)

Google's deprecations page (ai.google.dev/gemini-api/docs/deprecations, read 2026-10-25) lists `veo-3.1-generate-preview`, `-fast-` and `-lite-` with shutdown
2026-10-22 and `gemini-2.5-flash-image` with 2027-03-15. Google calls every date on that page "the earliest possible", so a date is neither "dead" nor "safe": it
is the day Nightshift stops selling the model unless a probe says otherwise.

- **Live on apply, and not dark.** 0125 replaces two functions that exist on the live database (`sellable_models`, `creative_price`) on **0124's bodies plus one
  line each**, and adds one internal function. A model with no `shutdown` in its spec behaves exactly as before; a model whose spec carries a date that has come
  (the three Veo 3.1 previews, once `tools/probe_models.py --sync` has copied the registry's dates) stops being offered and quoted at once.
- **Number and order.** It is written on 0124's bodies (0124 and 0125 both replace these two functions, and 0124 pins their md5), so it **refuses to apply
  without 0124** and carries the same md5 drift guard (0124's body or its own, else it refuses). 0123 is not used by this file.
- **The field.** `shutdown` in `schemas/model_registry.json` (`on`, `source_url`, `as_of`, optional `replacement`), copied into `model_registry.spec` by the sync like every
  other static fact. A model with no announced date has no `shutdown`; the validator rejects a date that is not a calendar day.
- **The guard.** `public.model_past_shutdown(spec)` is true from `spec.shutdown.on` (the UTC date, `(now() at time zone 'utc')::date`, whatever the session's `TimeZone`) on, and **fails closed**: a `shutdown` that is not an object, or
  a date that is not `YYYY-MM-DD`, reads as past. It is internal (revoked from every API role). The list hides the model and a quote by name is refused
  (`model_not_sellable`). `tests/test_model_shutdown.py` removes the two added lines and compares the rest of each body byte for byte.
- **Not changed.** No price, no availability, no `credit_prices` row, no gate, no switch (0124's `model_is_available` is still asked first).
- **Re-opening an id** that a probe shows still answers is one edit: move its `shutdown.on` in the registry and sync. The Veo client in `modules/video_providers.py`
  reads the same date, so the sale and the legacy B-roll path never disagree.
- **Undo.** `docs/sql/rollback_0125_model_shutdown.sql` (owner-applied; refuses a body that is neither 0125's nor 0124's; puts 0124's two bodies back byte for
  byte, drops the helper). Run it **before** `rollback_0124_model_switch.sql`, which refuses a body that is not 0124's. The security lab takes 0125 off
  (`sec_db.take_off_0125`) wherever it replays 0124.
- **Apply** after 0124, as one transaction. `tests/security/test_sec_model_shutdown.py` runs both functions on a real PostgreSQL at the boundary day and with unreadable
  dates, the drift guard, the rollback and the refusal without 0124.

## Operator preview of a hidden model (0139)

0139 (`0139_operator_preview.sql`) lets the platform operator try a hidden model in the site's own Studio before it is offered to anyone. It is
**live on apply and dark until the registry says so**: it replaces ONE function (`creative_price`, on 0125's body plus six hunks) and adds two,
and nothing changes for anyone until a registry entry carries `"operator_preview": true` and `tools/probe_models.py --sync` copies it.

- **The rule** (`creative_operator_preview`, internal). A model that is not beta or ga is quoted ONLY when all hold: it is `hidden` (never
  `disabled`), its spec says `"operator_preview": true` (the JSON value), the caller is a platform owner or admin, and the organization is the
  credits-exempt one and the caller is its member. Every other check still runs in the same order: verified by a real probe, not past a
  shutdown date (0125), not switched off (0124), capability and options listed. Everyone else gets today's answer, `model_not_sellable`.
- **Money: the normal path.** `quote_creative_job` and `create_creative_job` are not replaced. The exempt organization already holds and pays
  nothing (`reserve_credits` answers exempt, `credit_ref` stays NULL, the finish captures nothing), and only a platform admin may start a job
  there. A preview with a `credit_prices` row is quoted at it; one without is quoted at the vendor's cost from the registry
  (`pricing.provider_usd_per_unit` x 100, no margin, floored at `job_minimum` like every quote) as the job's record only. No price row is
  written, so nothing goes on sale. A model priced by variant or with no stated cost stays `unpriced` (by resolution: since 0149, below,
  the quoted resolution's figure; by quality: since 0153, the quoted tier's figure). The quote carries `"preview": true`.
  A plan entitlement (`models_image:basic` ...) is not asked of a preview: the exempt organization has no plan.
- **The list.** `operator_preview_models(p_org)` (granted to `authenticated`) answers the same models with the public half of spec, and no
  rows to anyone else. The create page asks for it only for the platform operator in the operator's organization and passes the result to
  the generate panel alone, with a "Preview" badge (uz "Sinov", ru "Тест"). `sellable_models`, the API's model check and the router are
  unchanged: a preview is never offered through the API, MCP, the Assistant or an automatic pick.
- **Turning one on.** Set `"operator_preview": true` on the entry, sync, and probe it once by name (`tools/probe_models.py --model <id>`: a
  hidden, terms-gated model is skipped by `--all`). Until a probe has succeeded the preview is refused like any unverified model.
- **Drift guard and end state.** The live `creative_price` must be 0125's body (`e0c4a7806642086398558cf322c95a0d`) or 0139's
  (`ae28b700503542701ee0ac63a67df36e`); the two new names must be 0139's if they exist (`creative_operator_preview`
  `ca8654e202cf46029350aaa3111c4c5d`, `operator_preview_models` `525ba27b989bcb7d3d005f4a4972448f`). The last block asserts bodies, grants
  and the pinned search_path. Apply as ONE transaction.
- **Order.** 0139 sits on 0125's `creative_price` and refuses to apply without it. 0125's rollback refuses 0139's body: run
  `docs/sql/rollback_0139_operator_preview.sql` first (it puts 0125's body back byte for byte and drops the two functions). The lab takes 0139
  off wherever it replays or rolls back 0125 (`sec_db.take_off_0139`, `sec_db.ON_0125`).
- **Tests.** `tests/test_operator_preview_migration.py` (the hunks, the hashes, the rollback, the grants), `tests/security/test_sec_operator_preview.py`
  (a non-admin and an admin in a customer's organization are refused; the operator is quoted at cost and holds nothing; every other quote is
  byte for byte 0125's; the drift guard, the rollback and the order), `command-center/tests/operator-preview.test.tsx` (the badge, the list).

## A model blocked by country cannot be put on sale (0142)

0142 (`0142_country_block_before_sale.sql`) is **live on apply** and changes no row: it adds one CHECK to `model_registry`,
`model_registry_countries_before_sale`: `availability not in ('beta','ga')` or `spec.blocked_countries` is absent, JSON null or `[]`.

- **Why.** The country check of `docs/GEO_BLOCK.md` runs in the Next.js routes only. `create_creative_job` (0075),
  `start_workflow_run` (0073) and `advance_workflow_run` (0074) are granted to `authenticated`, so a signed-in user can call them
  directly and skip it. Until the database refuses by country itself (a follow-up: a server-attested country passed in, or those
  functions revoked from `authenticated` behind a server-only wrapper), a model with a country list must never be on sale.
- **Why a CHECK, and why in the database.** `availability` is not in the registry file: the database owns it, and a platform admin
  may change it (0035's column grant). A validator rule alone could not stop that, so the file rule (`modules/model_registry.py`:
  `blocked_countries` needs a `terms_gate`, which 0035's `terms_before_sale` already keeps off sale) is doubled here. A CHECK, like
  0035's `verified_before_sale` and `terms_before_sale`, binds every path: the admin's update, the service role, the SQL editor, a later
  function. A sync that gives an on-sale model a country list is refused whole (23514). `hidden` and `disabled` stay allowed, so the
  operator preview (0139) keeps working.
- **Before applying.** The file refuses, naming them, if a model on sale already carries a list (none does: the only one,
  `grounded-image-1.0`, is hidden). End state: the CHECK exists once and is validated. Apply as ONE transaction.
- **Undo.** `docs/sql/rollback_0142_country_block_before_sale.sql` drops the CHECK. Run it only once the database refuses by country.
- **Numbering.** 0142: main ends at 0139; on open branches 0140 is `claude/meta-probe-no-tools` (#701), 0141 is #699 (made for kids)
  and `claude/youtube-one-org` (to be renumbered), 0143 is `claude/payments-dodo`. It touches no object of theirs. The numbering tests
  of 0127, 0131 and 0133 list it as reviewed.
- **Tests.** `tests/test_country_block_migration.py` (the one CHECK, the guards, the rollback), `tests/security/test_sec_country_block.py`
  (the platform admin, the service role and the owner refused beta and ga for a verified, priced, ungated model with a list; the same
  model goes on sale without one; a sync refused whole; hidden, disabled, `[]` and null allowed; the pre-check; replay; rollback and
  re-apply), `tests/test_geoip_build.py` (the file rule).

## The probe log names a refused vendor tool (0143)

0143 (`0143_probe_error_vendor_tool.sql`) is **live on apply**: it replaces ONE check constraint, `model_probe_runs_error_code_check` (0035),
with the same rule plus one word, `vendor_tool_unsupported`. No table, column, row, function or grant changes.

- **Why.** The first probe of `grounded-image-1.0` (run 43286239903, 2026-11-12) was answered HTTP 400 "Unsupported tool type:
  'image_generation'" with `param: "tools"`. The adapter now raises a typed code for that answer (`E_VENDOR_TOOL_UNSUPPORTED` in
  `modules/capabilities/base.py` `ERROR_CODES`), and `record_model_probe` inserts the code as given: without 0143 such a probe could not be
  recorded at all. Job rows (0036) already take any `^[a-z0-9_]{1,64}$` word; the Studio shows it as "These settings were not accepted".
- **Safe to apply.** The new rule accepts every row the old one did. Apply as ONE transaction (`set local lock_timeout`); the last block
  compares the whole constraint, as Postgres prints it back, to the expected rule (checked on a PostgreSQL 16 server: apply, re-apply,
  rollback, re-apply, and a tampered copy that stops).
- **Undo.** `docs/sql/rollback_0143_probe_error_vendor_tool.sql` (owner-applied): refuses while the log holds a `vendor_tool_unsupported`
  row, then puts 0035's words back and checks the printed rule the same way.
- **Numbering.** 0143, after 0142. It was written as 0140, but 0142 merged and was applied to the live database first. The
  Supabase integration applies a merged migration only if its number is above the last one applied, so 0140 would never run;
  0143 is the next free number. It names nothing of 0139's or 0142's. The numbering tests of 0127, 0131 and 0133 list it as reviewed.
- **Tests.** `tests/test_probe_error_vendor_tool_migration.py` (the newest check lists exactly `ERROR_CODES` and `timeout`; nothing else
  changes; the rollback).

## YouTube's "made for kids" declaration (0145)

0145 (`0145_made_for_kids.sql`, `modules/made_for_kids.py`) is **live on apply**. Every upload used to send
`status.selfDeclaredMadeForKids: false`, while the product offers a Kids story format, kids looks and kids channels: a children's video
declared "not made for kids" breaks YouTube's policy and COPPA. The pipeline now decides the declaration per run (the run's own
`made_for_kids`, a series whose format names kids, a channel DNA look of the Style Library that is made for children only (an explicit list, not the `kids` browsing tag), or the channel's
`agent_config.made_for_kids`, which needs no migration); this file gives that decision a record and a person a way to change it.

- **Adds** seven nullable columns on `videos`: `made_for_kids`, `kids_content` (the pipeline's), `made_for_kids_off_by` and
  `made_for_kids_off_at` (who confirmed "not made for kids" for kids content, and when), with `videos_made_for_kids_confirmed_check`:
  kids content is declared not for kids only with a confirmation, and a confirmation exists only for that, for every writer.
- **The audience is a person's answer** (the owner's decision on PR #699). `made_for_kids_answered_by` / `_at` record who answered
  "is this video made for kids?" on the review page, and when; the pipeline's detection is shown there as a hint only, never as a
  chosen answer. `approve_video_publish` (0116's body plus one block) refuses `audience_unanswered` until a person has answered, so
  nothing is approved, or queued to go public, on the detection alone. The private upload still carries the detection (the field is
  set at insert); the publish-when-approved write sends the answer, correcting YouTube when the two differ, and refuses a video with
  no answer. A run with auto publish on uploads private until then (`made_for_kids.privacy_until_answered`, and the publish gate's
  `audience_unanswered` block as the backstop); such an upload is recorded PENDING, not "approved with nobody behind it", so
  the review panel offers Approve. The answer is bound to one cut: `made_for_kids_answered_cut_sha256`, which
  `set_video_made_for_kids(video, value, confirm_off, cut)` takes (it refuses `cut_changed` for a cut the row no longer
  holds), and approval and the worker count an answer only for the cut they act on. Every writer of a new cut clears it
  (`video_review.record`, `held_video.record_held` and `promote`).
- **Adds** `set_video_made_for_kids(p_video_id, p_made_for_kids, p_confirm_off)` (signed-in users only; the approver's rule of 0112;
  rate limited; refuses `already_public`, `approval_live`, `confirm_required`; audited as `video.made_for_kids`).
- **Replaces** `render_job_params_valid` (0122's body plus `made_for_kids`, true only, never on a repair), `audit_action_allowed`
  (0117's plus `video.made_for_kids`), `approve_video_publish` (0116's plus the answer check) and the `render_jobs_insert` policy
  (0076's plus the key), each its predecessor plus marked lines.
- **Where the declaration goes.** The pipeline's upload and its Short (`modules/youtube_uploader.py`), a cross-post to another channel
  (`modules/social_publish.py`, refused as `made_for_kids_unconfirmed`), and the publish-when-approved write (`modules/visibility_publish.py`,
  which sends the recorded value instead of the one read back). The publish gate blocks `made_for_kids_unconfirmed` on every channel,
  including one that turned the gate off. Instagram and TikTok have no such field in the APIs this repo uses, and are unchanged.
- **Drift guard.** Refuses (changes nothing) if a replaced body is neither its predecessor's nor 0145's, or if
  `set_video_made_for_kids` exists with another body; the last block asserts every body by md5, the grants, the columns, the check, the
  policy and the validator's answers.
- **Apply as ONE transaction.** `set local lock_timeout = '5s'`.
- **Undo together with the code.** The rollback must ship with the revert of this PR's code, not alone: the worker's
  `declared_for_kids` refuses a video that has the 0145 columns and no answer for its cut, and with the rollback applied
  nothing can write an answer any more, so every publish-when-approved request would be refused (and the review panel would
  offer a question it cannot save). Revert the code first or in the same deploy.
- **Undo.** `docs/sql/rollback_0145_made_for_kids.sql` (owner-applied): refuses a body that is not 0145's and a queued or running job that
  carries `made_for_kids`; restores the three predecessors byte for byte and drops the function. It keeps the columns and their check:
  the record of who confirmed what is not erased.
- **Tests.** `tests/test_made_for_kids_migration.py` (the file, pinned), `tests/test_made_for_kids.py` (every upload body) and
  `tests/security/test_sec_made_for_kids.py` (the lab). 0145 sits on 0122's and 0117's bodies, so the lab's `take_off_0121`,
  `take_off_0122` and `take_off_0127` take it off first and their `put_back_*` put it back (`tests/security/sec_db.py`).
- **Numbering.** 0145: merged migrations apply to live in ascending order and main ends at 0143 (#701, after #695's
  0142); 0146 is the Dodo payments branch's. None of them names anything of this file's. The numbering tests of 0127, 0131 and 0133 list
  it as reviewed.

## Dodo Payments next to Paddle (0146)

0146 (`0146_dodo_payments.sql`, `docs/DODO_SETUP.md`) lets the payment tables and the two subscription functions carry a second
provider, Dodo Payments (owner decision 2026-11-12, after Paddle declined the account). It is **live on apply and changes nothing for
Paddle**: no row is written, the Paddle webhook calls the same two functions with the same arguments and gets the same answers, and no
customer reaches Dodo until the Command Center's `PAYMENTS_PROVIDER` is `dodo` and the `dodo-webhook` Edge Function is deployed.

- **What changes.** `payment_events_provider_check` and `subscriptions_provider_check` admit `'dodo'`; the subscription id, customer id
  and price id checks become per provider — a Paddle row must match exactly 0034's patterns, a Dodo row `sub_` / `cus_` / `pdt_` plus
  3-64 ASCII letters and digits (Dodo's documented examples are mixed case). `price_id` holds the Dodo product id.
- **One body per function.** `upsert_subscription_for(provider, ...)` and `grant_subscription_credits_for(provider, ...)` are 0034's
  bodies plus four hunks (the provider checked, the row looked up and inserted under it, the advisory lock keyed
  `subscription:dodo:<id>` for Dodo and unchanged for Paddle). 0034's `upsert_subscription` and `grant_subscription_credits` become one
  line each that calls the twin with `'paddle'`; signatures, defaults, grants (service role only), SECURITY DEFINER and the pinned
  search_path stay. `add_purchased_credits`, `refund_purchased_credits` and `record_payment_event` are not replaced (their hashes are
  asserted before applying): the Dodo webhook uses them as they are, with the Dodo payment id as the purchase's external id and
  `dodo_refund:<id>` / `dodo_dispute:<id>` as the refund id.
- **Checkout nonces (security review of #702).** `dodo_checkout_nonces` (RLS on, no API role privilege) holds one row per Dodo
  checkout the Command Center opened. `dodo_issue_checkout_nonce(org, item)` (authenticated; owner/admin of the organization; 24 hours,
  at most 50 a day per organization) gives the nonce the server signs into the session's metadata; `dodo_consume_checkout_nonce(...)`
  (service role) lets the webhook spend it once, for one pack payment or one new subscription (`ok` | `unknown` | `expired` |
  `consumed` | `mismatch`; the same payment or subscription again is `ok`). md5: issue `ddfe1dc46a18fe7df7823eb09ffbe88f`, consume
  `1b79c8eac0f085985ca8cc8544f72def`.
- **Drift guard and end state.** Before: `upsert_subscription` `60ee6ad3764dbcf6762b178f8240d5a9`, `grant_subscription_credits`
  `7947d46697f1c35d12274ffbe22709ac` (0034), or 0146's own on a replay. After: `upsert_subscription` `09185a96a8fb02f0c2641095d51461cc`,
  `grant_subscription_credits` `fd0c1c169a4d3b2d05c6d826c6fe10ff`, `upsert_subscription_for` `9f9b399ce3ca3421d1ccb32c4075d6ea`,
  `grant_subscription_credits_for` `5424905376fab9ff1b4c229c5dc0c0ce`. The last block asserts bodies, grants, SECURITY DEFINER, the
  pinned search_path and the five check definitions (md5 `0bd392d5168a2de8fb871e400200e7cc`). Apply as ONE transaction.
- **Number.** 0146: merged migrations apply to live in ascending order; live is at 0145 (#699's made_for_kids, 2026-11-13).
  0146 names nothing of 0143's or 0145's. Needs 0021 and 0034. (First written as 0142, then 0143, then 0144, on this
  branch.)
- **Not covered yet.** The margin report (0063) and the operator's Customers page (0138) count paid amounts from Paddle rows only; a
  Dodo payment shows there as not knowable / not counted until a follow-up migration (`docs/DODO_SETUP.md`, "Before you switch").
- **Undo.** `docs/sql/rollback_0146_dodo_payments.sql` (owner-applied): refuses while any `payment_events` or `subscriptions` row names
  `dodo` or a checkout nonce has been spent, or a function is not 0146's body; puts 0034's two bodies back byte for byte, drops the twins, restores 0021's and 0034's checks
  and asserts the end state. Turning Dodo off does not need it (`PAYMENTS_PROVIDER` back to `paddle`).
- **Tests.** `tests/test_dodo_payments_migration.py` (the hunks, the pins, the wrappers, the rollback), `tests/security/test_sec_dodo_payments.py`
  (a real PostgreSQL: grants, the Dodo money path through the shared ledger functions, the Paddle path identical with and without 0146,
  the checks, the drift guard, the rollback and the re-apply), `command-center/tests/dodo-webhook.test.ts` (the webhook).

## Connecting an AI app on every plan; one rate unit per tool call; vendor registrations; spend-limit remedies (0147)

0147 (`0147_mcp_free_tier.sql`, `docs/MCP.md`) is **live on apply**. Owner decision 2026-11-13: "Connect an app" (MCP over OAuth,
0093) is open on every plan, Free included, and limited only by site credits; the API-key door (prepaid USD balance, activation) is
unchanged.

- **The plan gate goes.** `mcp` (0034, enforced by 0093) was read by exactly seven functions, all 0093's: `oauth_ctx` (every call),
  `oauth_begin_authorization` (Free got no request row), `oauth_decide_authorization`, `oauth_exchange_code`, `oauth_refresh`
  (`subscription_required`), `oauth_check` (`entitled`) and `oauth_my_grants` (`paused_plan`); nothing else reads it. Each is 0093's
  body minus that check (`entitled` stays `true` in the answers, `status` stays `active`, for the shapes). The key goes back to
  `planned` (checked nowhere, never advertised), true for every plan and by default, so the pricing matrix and the Usage page stop
  saying "Free: no". Taking the check out, rather than setting Free's row to true, is deliberate: the rule is about the door, and a
  per-plan row would let a new plan, the default plan a lapsed subscription falls to, or one UPDATE close it again.
- **What still limits a connection.** `reserve_credits` inside 0094's `oauth_create_video` (`insufficient_credits` before anything is
  held; welcome, pack and plan credits all count, under the workspace's own "use extra credits" switch), the per-connection monthly
  limit, videos at once by plan, 120 requests a minute, scopes, revocation, the workspace membership check. A pack or a plan makes
  the same connection work on its next call; a connection 0093 had paused works again with no reconnect.
- **One rate unit per tool call** (#707). `oauth_check_credits (grant_id, request_id, created_at)`, primary key (grant, request id),
  RLS on, no API role privilege (service_role included). `oauth_check` puts one credit (`oauth_check_credit_put`) only after it counted
  and let the request through, for the route's id shape `^req_[A-Za-z0-9]{24}$`, `on conflict do nothing`, pruning that grant's
  credits older than 2 minutes. `oauth_ctx` takes it (`oauth_check_credit_take`, one `DELETE ... RETURNING`, younger than a minute)
  and then READS the minute's count (keeping `v_used > v_rpm`) instead of taking a second unit; otherwise it counts as before. Every
  check still costs one unit and frees at most one later call. The foreign key to `oauth_grants` is deferrable only so the end-state
  block can exercise the helpers on a made-up grant inside a block it rolls back (a cascade is never deferred).
- **Vendor registrations.** Claude registers a new client on every fresh connection from Anthropic's shared servers, and ChatGPT once
  per MCP server connection, so 0093's 10 registrations per address an hour throttled the 11th person. A registration whose every
  redirect URI is a vendor's own callback (`claude.ai/api/mcp/auth_callback`, `chatgpt.com/connector_platform_oauth_redirect`,
  `chatgpt.com/connector/oauth/<id>`, `grok.com/connectors-oauth-exchange-code/`, `oauth-redirect.googleusercontent.com/r/<segment>`
  and `/a/<segment>`; Google's `-sandbox` / `-test` hosts stay ordinary) is its own class: `oauth_clients.vendor` (generated by `oauth_vendor_callbacks_only`), 300 an
  address an hour, 2 000 an hour in total, a 60 000-row cap. The ordinary class keeps 0093's 10 / 300 / 20 000 over ordinary rows only.
  A vendor-class code can only ever go to the vendor's callback, so the class gains an attacker nothing but rows.
- **Rows stay bounded now that Free can approve** (review of #713). 0093's collector never took a client that had a grant and kept a
  revoked grant 30 days, and the 20-connection cap counts live grants only, so register → Allow → redeem → revoke kept a registration
  alive a month per cycle; one Free account could fill a class's cap (vendor 60 000 in ~30 h, ordinary 20 000 in ~67 h) and close
  registration for everyone. Now `oauth_gc` (0093's body plus one hunk) also deletes a client whose every grant ended (revoked or past
  its absolute expiry) more than 24 hours ago, with those grants (not while someone has its consent screen open, and not within a
  day of its last authorization, so a vendor reusing one client id never turns a person's Allow into `expired`), and `oauth_decide_authorization` refuses
  `too_many_connections_today` after 50 approvals per person or 200 per workspace in a rolling day, revoked ones included (a
  per-workspace advisory lock keeps the counts exact). A class then holds the last 24 hours of registrations (48 000 vendor, 7 200
  ordinary, under the caps) plus at most 40 rows per account (20 live, 20 ended less than a day ago): a flood at the ceiling cannot
  fill it. Two indexes on `oauth_grants` (client; org, created) serve the collector and the counts. The consent screen names both
  refusals (`too_many_connections` and `too_many_connections_today`) in en/ru/uz. Cost: an app whose connection ended more than a
  day ago is an unknown client and is added again (Claude registers anew on every connection anyway).
- **One fixed minute can see ~240 tool calls.** A check admitted at the end of one minute leaves a credit its call may spend in the
  next; the sustained rate stays 120 a minute and every call that makes a video stays bound by credits and the connection's limit.
- **Spend-limit remedies** (#707 bug 9). `api_create_video` and `api_request_download` are 0042's bodies with the
  `monthly_limit_reached` and `key_limit_reached` sentences naming where the limit is raised (Developer console: Developers → Usage
  and billing → Monthly spend limit; Developers → API keys → Set limit on this key). Codes, details and every other line are 0042's.
- **Drift guard and end state.** Each of the twelve replaced functions (`oauth_gc` included) must hold its 0093 / 0042 body or
  0147's (md5s in the file). The end-state block asserts bodies, SECURITY DEFINER, the pinned search_path, grants, the tables' RLS and
  privileges, the SHAPE of every `if not exists` object (the generated `vendor` expression; `oauth_check_credits` columns, key,
  cascade and check), the daily caps and indexes, the retired entitlement and the registration class, and exercises the credit: the first call of a checked request is free, a second call with
  the same request id is counted, another id shape earns nothing, a credit older than a minute is not taken. Apply as ONE transaction.
- **Number.** 0147: live is at 0146; 0148 is reserved by another branch. Names nothing of 0143's, 0145's or 0146's.
- **Replay.** `create or replace`, `if not exists`, revoke then grant: a replay changes nothing. Re-running 0093 after 0147 puts 0093's
  bodies and its `enforced` back (Free pauses again): re-apply 0147 after it.
- **Undo.** `docs/sql/rollback_0147_mcp_free_tier.sql` (owner-applied): refuses unless every function is 0147's body, puts 0093's and
  0042's bodies back byte for byte (0093's `oauth_gc` too), drops the credits, the helpers, `oauth_clients.vendor` and the two indexes,
  and restores the entitlement: the key as 0093 left it, and each plan's value as 0147 found it, from
  `oauth_mcp_entitlement_before_0147` (0147 saved it before setting every plan true; the rollback restores it and drops the table).
  After it, Free connections are paused again and a vendor's server is throttled at 10 an hour again. Registration can be closed
  for a while after it: 0093 counts every row against one 300-an-hour / 20 000-row budget (the file's header has the read-only query).
- **Tests.** `tests/test_mcp_free_tier_migration.py` (the hunks, the md5 pins, the grants, the rollback),
  `tests/security/test_sec_mcp_free_tier.py` (a real PostgreSQL: Free approves and spends welcome, pack and plan credits, the limits
  that stay, the rate credit under forgery, refusal and a race, the 120-a-minute boundary, vendor and ordinary registration budgets
  and caps, connect-and-revoke past the daily cap and the collection a day later, the workspace cap, a race at the cap, each plan's
  value through rollback, the spend-limit sentences, rollback and re-apply, the drift guard), `tests/security/test_sec_mcp_oauth.py` (0093's
  attacks, now against the 0147 rule), `command-center/tests/mcp-assistant-session.test.ts`.

## Operator preview priced by resolution (0149)

0149 (`0149_preview_price_by_resolution.sql`) is **live on apply** and writes no row. It replaces ONE function, `creative_price`, on 0139's
body plus two hunks, and changes an answer only for 0139's preview (the platform operator, in the credits-exempt organization, a hidden
model marked `operator_preview`) of a model priced by resolution.

- **Why.** 0139 quotes a preview with no `credit_prices` row at the vendor's cost only when the registry states one flat figure. Every
  MiniMax H3 video entry is priced by resolution (`pricing.variants.by = "resolution"`), so every preview quote of them was `unpriced`:
  a model listed as available whose every generation was refused.
- **The rate.** No variants: `provider_usd_per_unit`, as in 0139. By resolution: `variants.prices[<resolution>]`, where the resolution is
  the one 0070's video settings already settle on for every quote (the request's, else the pinned `default_resolution` only when the
  request names none). It is the one the quote names, the job carries and the worker sends. A listed resolution without its own figure
  (or with a figure that is not a number, 0, or over 100) is `unpriced`; it is never mapped to another resolution or to
  `provider_usd_per_unit`. Any other `variants.by` stays `unpriced`. Same conversion as 0139 (x 100, no margin, `job_minimum` floor);
  a `credit_prices` row for the variant still wins; who may preview is 0139's rule, not replaced.
- **Known gap, not changed here.** `creative_params_problem` (0126's body) accepts a named resolution only from 480p 540p 720p 1080p 1440p
  2160p. A request that names `768p` or `2k` is refused `invalid_params` before the model is read. 768p is reached as the pinned default
  (the Studio sends no resolution); H3's 2k is not reachable. `tests/security/test_sec_preview_price_by_resolution.py` pinned this as a
  strict xfail. Closed by 0156 (below).
- **Drift guard and end state.** The live `creative_price` must be 0139's body (`ae28b700503542701ee0ac63a67df36e`) or 0149's
  (`728241a09e56f65e19efc460afea7355`). The last block asserts the body, no API role grant, the pinned search_path and the three guards.
  Apply as ONE transaction.
- **Order.** 0149 sits on 0139's `creative_price` and refuses to apply without 0139. 0139's replay and rollback refuse 0149's body: run
  `docs/sql/rollback_0149_preview_price_by_resolution.sql` first (it puts 0139's body back byte for byte). The lab takes 0149 off before
  0139 (`sec_db.take_off_0139` calls `take_off_0149`; `sec_db.ON_0139`, and `ON_0125` now lists both). The numbering tests of 0127, 0131
  and 0133 list it as reviewed.
- **Tests.** `tests/test_preview_price_by_resolution_migration.py` (the hunks, the hashes, the rollback, the lab chain, the registry
  entries it turns on), `tests/security/test_sec_preview_price_by_resolution.py` (480p and 768p quote their own costs; no resolution is
  the pinned default and the job carries it; an unlisted resolution is `invalid_params`, a listed unpriced one `unpriced`; everyone 0139
  refuses is still refused; a model on sale is never quoted at cost; a variant row wins; other `variants.by` stay `unpriced`; with 0149
  rolled back only these answers change; order, drift guard and rollback on a scratch database).

## The Studio's progress seed from a probe (0151)

0151 (`0151_model_probe_seconds.sql`) is **live on apply and read-only**: it adds ONE function, `model_probe_seconds(p_models text[])`,
and nothing else. A running generation's "~N%" in the Studio came only from the organization's own finished jobs on the same model (at
least 3), so a just-added model showed seconds for its first three jobs everywhere. The function hands the Studio the newest
successful probe of each model asked for, one row per capability probed (`model_probe_runs`, 0035): its wall time in seconds, the probe block's clip
length (`spec.probe.duration_s`, only for the same capability) and when it ran, plus `failed_after` when a probe of the same capability
failed since. The Studio uses it as the expected time until the organization has 3 finished jobs of its own, and the pill says
"test run" (rule 5).

- **What the number is.** `tools/probe_models.py` times submit → poll → download, so the seconds INCLUDE the download and the poll
  interval (and, for a voice tool, the short speech clip the probe makes first). Only a probe of the adapter and vendor model the
  registry calls today counts.
- **Who sees what.** SECURITY DEFINER, pinned search_path; execute to `authenticated` only (not anon, not the service role). Probes are
  platform-wide test calls: no organization's data. A customer gets rows only for models on sale and not switched off by the owner
  (beta/ga, verified and `model_is_available()`: exactly what 0124's `model_registry_select` shows them); a platform admin for any model
  (the 0139 preview). Never error text, bytes, prober, adapter or vendor model. NEW for customers, for models on sale: the test run's
  seconds, the probe's clip length, when it ran, and one boolean (`failed_after`) saying a probe of that capability failed since.
- **Input.** At most 50 ids of the registry's id shape, no null, one dimension; otherwise `22023 invalid models`. The Studio asks for
  at most 4, and only for models with fewer than 3 finished jobs here.
- **Without it.** The durations route reads a missing function (or any error) as "no seed": the pill counts seconds, as before.
- **md5.** `model_probe_seconds` `265e5c68919c76546b60de9dd0972493` (drift guard, end state, rollback).
- **Number.** 0151: 0147 and 0149 are merged on main and live, 0148 and 0150 are reserved. Needs 0018, 0035 and 0124; names nothing
  of 0147's or 0149's.
  The numbering tests of 0127, 0131 and 0133 list it as reviewed.
- **Undo.** `docs/sql/rollback_0151_model_probe_seconds.sql` (owner-applied): refuses a body that is not 0151's, drops the function.
- **Tests.** `tests/test_model_probe_seconds_migration.py` (the text), `tests/security/test_sec_model_probe_seconds.py` (a real
  PostgreSQL: grants, visibility, which probe, the clip length, the bounds, replay and rollback), `command-center/tests/studio-progress.test.ts`,
  `durations-route.test.ts` and `studio-progress-ui.test.tsx` (the seed's use in the pill).

## The probe log keeps the vendor's own bill for a probe (0152)

0152 (`0152_probe_vendor_credits.sql`) is **live on apply** and additive: one nullable column, `model_probe_runs.vendor_credits`
(no default, so no row is rewritten; NULL or 0 to 1,000,000, NaN and Infinity refused), and one NEW overload of `record_model_probe`
with an eleventh argument, `p_vendor_credits numeric`. 0035's ten-argument form, every grant, policy, trigger and row are untouched.

- **Why.** Runway reports `cost.credits` on a finished task; the first probes (2026-11-13) cost 60 (gen4.5, 5 s) and 25 (gen4_turbo,
  5 s) credits, and the figure lived only in the workflow log. The Billing page now counts probes per provider
  (`command-center/lib/billing.ts` `providerLedger`): a stored figure is the vendor's bill; without one, the probe is priced from the
  registry and labelled an estimate.
- **No default on the new argument, on purpose.** With a default, a ten-argument call would match both overloads and Postgres would
  refuse it as ambiguous, breaking the probe tool of the previous release and the security lab. A ten-argument call reaches 0035's
  function; an eleven-argument call reaches 0152's, whose body is 0035's word for word plus the column (the static test compares them).
- **The writer before 0152 is applied.** `tools/probe_models.py` sends `p_vendor_credits` only when the vendor reported a figure (0 to
  1,000,000). Against a database without 0152, or a stale PostgREST schema cache, that call answers **404** (no function with these
  argument names) and nothing was written; the tool then records the same probe once through the ten-argument form and logs that the
  figure was not stored ("apply migration 0152"). This is the harmless-fallback case above: the first call wrote no row, so the
  append-only log cannot get a duplicate. Any other refusal is raised, not retried. The Billing page reads `vendor_credits` and, on
  42703 (column not there), reads the probes again without it.
- **Who may call it.** The service role only (EXECUTE revoked from public, anon and authenticated), SECURITY DEFINER with a pinned
  search_path, like 0035's. The last block asserts the column, the grants, the definer and search_path, and that 0035's form still
  exists. Apply as ONE transaction (`set local lock_timeout`).
- **Undo.** `docs/sql/rollback_0152_probe_vendor_credits.sql` (owner-applied): drops the eleven-argument overload, the check and the
  column (the figures recorded since 0152 are lost; the probe rows stay). Deploy a probe tool that no longer sends the figure first.
- **Numbering.** 0152; 0148, 0150 and 0151 are reserved by other work. The numbering tests of 0127, 0131 and 0133 list it as reviewed:
  it names nothing of theirs.
- **Tests.** `tests/test_probe_vendor_credits_migration.py` (the column and rule, no default, the body equals 0035's plus the column,
  service-only grants, the rollback; the writer: figure sent only when reported, the 404 fallback writes one row, other refusals raise),
  `tests/security/test_sec_probe_vendor_credits.py` (service-only execute, the ten-argument call still works, verification unchanged,
  out-of-range figures refused, append-only, a customer reads no probe row).

## Operator preview priced by quality (0153)

0153 (`0153_preview_price_by_quality.sql`) is **live on apply** and writes no row. It replaces ONE function, `creative_price`, on 0149's
body plus two hunks, and changes an answer only for 0139's preview (the platform operator, in the credits-exempt organization, a hidden
model marked `operator_preview`) of a model priced by quality.

- **Why.** 0139 quotes a preview with no `credit_prices` row at the vendor's cost from one flat figure, and 0149 added the quoted
  resolution's figure. An image model priced by quality tier (`pricing.variants.by = "quality"`: the OpenAI GPT Image entries) still had
  no figure a preview could read, so every preview quote of it was `unpriced`.
- **The rate.** By quality: `variants.prices[<tier>]`, where the tier is the one 0060's quality settings already settle on for `t2i` and
  `edit` (the request's `quality`, else `medium` only when the request names none). It is the one the quote names, the job carries and the
  worker sends. A tier the model does not list is `invalid_params` (unchanged), and so is no tier on a model that does not list `medium`.
  A listed tier without its own figure (null, not a number, 0, or over 100) is `unpriced`; it is never mapped to another tier or to
  `provider_usd_per_unit`. A capability that settles no tier (video) stays `unpriced`. 0149's two sources are unchanged. Same conversion
  (x 100, no margin, `job_minimum` floor); a `credit_prices` row for the tier still wins; who may preview is 0139's rule, not replaced.
- **No registry entry is turned on by it yet.** The owner asked to preview `openai-gpt-image-2.5-flare`, `openai-gpt-image-2.5-sunburst`,
  `ideogram-3` and `ideogram-4`, but none of them states a figure this rate can read: the OpenAI tiers are all `null` (OpenAI bills GPT
  Image 2.5 by token, and its model page says the GPT Image 2 calculator does not estimate GPT-Image-2.5 token use, so there is no
  per-image figure to copy), and the Ideogram entries have no figure (Ideogram's API price table at https://ideogram.ai/api-pricing is
  drawn in the browser by a script that a plain fetch is refused, so it could not be read, 2026-11-13). Marking any of them would be a
  model shown as available whose every generation is refused, so none is marked and none is given a guessed figure.
  `tests/test_preview_price_by_quality_migration.py` pins the preview set and refuses a marked entry whose figures do not resolve.
- **Drift guard and end state.** The live `creative_price` must be 0149's body (`728241a09e56f65e19efc460afea7355`) or 0153's
  (`28130a014027e6ad0b7876a78d69a396`); 0139's body is refused (0149 must come first). The last block asserts the body, no API role
  grant, the pinned search_path and the three guards. Apply as ONE transaction.
- **Order.** 0153 sits on 0149's `creative_price` and refuses to apply without it. 0149's replay and rollback refuse 0153's body: run
  `docs/sql/rollback_0153_preview_price_by_quality.sql` first (it puts 0149's body back byte for byte). The lab takes 0153 off before
  0149 (`sec_db.take_off_0149` calls `take_off_0153`; `take_off_0139` now also recognises 0153's body; `sec_db.ON_0149`, and `ON_0139`
  and `ON_0125` list it last). Numbering: 0153; 0148 and 0150 are reserved by other work. The numbering tests of 0127, 0131 and 0133
  list it as reviewed.
- **Tests.** `tests/test_preview_price_by_quality_migration.py` (the hunks, the tier is the quote's own, the hashes, the rollback, the
  lab chain, the preview set), `tests/security/test_sec_preview_price_by_quality.py` (low, medium and high quote their own costs; no
  tier is medium and the job carries it; an unoffered tier is `invalid_params`, an unpriced listed one `unpriced`; everyone 0139 refuses
  is still refused; a model on sale is never quoted at cost; a tier row wins; a video entry "by quality" stays `unpriced`; with 0153
  rolled back only these answers change; the lab chain helpers; order, drift guard and rollback on a scratch database).

## A quote refuses a shape the model does not list (0155)

0155 (`0155_shape_offered_by_model.sql`) is **live on apply** and writes no row. It replaces ONE function, `creative_price`, on 0153's
body plus one hunk, and changes an answer only for a request that names an `aspect_ratio` the model's spec does not list for that
capability: a request the worker already refuses before it calls a vendor.

- **Why.** On 2026-11-13 `ideogram-4` and `ideogram-4.5` t2i jobs with `{"aspect_ratio": "16:9"}` were quoted and created, and the
  worker then failed them (`aspect ratio 16:9 is not offered for t2i by ideogram-4`). `creative_params_problem` only checks that a shape
  looks like `16:9`, and `creative_price` read the model's own list for `expand` (0099) and `video_reframe` (0100) only, so the first
  reader for `t2i`, `t2v`, `edit` and `i2v` was the worker, after the job and its hold (`docs/research/ideogram-shapes-2026-11-13.md`).
- **The rule.** A named `aspect_ratio` must be in `spec.aspect_ratios_by_capability[<capability>]` when that names some, else in
  `spec.aspect_ratios`: exactly the worker's `ModelEntry.aspects_for` (an empty narrowing reads as none). An empty list refuses every
  shape, and so does a spec with no list. Refused `invalid_params`, "`<model>` does not offer the `<shape>` shape for `<capability>`".
  No shape named: unchanged. The router (0075 / 0088) treats a `creative_price` refusal as "not a candidate", so a routed request skips
  a model that cannot make the shape instead of being routed to it and failed.
- **Before it helps.** The list is the one `tools/probe_models.py --sync` copied into `model_registry.spec` from
  `schemas/model_registry.json`. Run a sync after merging (the Probe models workflow does one): until then the database reads the lists
  of the last sync (for `ideogram-4` and `ideogram-4.5`, the old empty ones, which already refuse every shape: the same answer the
  worker gave, only earlier).
- **Drift guard and end state.** The live `creative_price` must be 0153's body (`28130a014027e6ad0b7876a78d69a396`) or 0155's
  (`48105e11fbd820b6f103c19b8fd1e693`); 0149's body is refused (0153 must come first). The last block asserts the body, no API role
  grant, the pinned search_path, the three guards and the shape check. Apply as ONE transaction.
- **Order.** 0155 sits on 0153's `creative_price` and refuses to apply without it. 0153's replay and rollback refuse 0155's body: run
  `docs/sql/rollback_0155_shape_offered_by_model.sql` first (it puts 0153's body back byte for byte). The lab takes 0155 off before
  0153 (`sec_db.take_off_0153` calls `take_off_0155`; `take_off_0149` and `take_off_0139` recognise 0155's body; `sec_db.ON_0153`, and
  `ON_0149`, `ON_0139` and `ON_0125` list it last). Numbering: 0155; 0154 is reserved by other work. The numbering tests of 0127, 0131
  and 0133 list it as reviewed.
- **Tests.** `tests/test_shape_offered_by_model_migration.py` (the hunk, the list is the worker's own for every registry entry, the
  hashes, the rollback, the lab chain, every synced row states its list), `tests/security/test_sec_shape_offered_by_model.py` (a listed
  shape is quoted and an unlisted one refused by name; an empty or missing list refuses every shape; a capability narrowing; the
  operator preview held to the same list; a refused shape never becomes a job or a hold; with 0155 rolled back the same job is queued
  and every other answer is 0153's; order, drift guard and rollback on a scratch database).

## A model's own resolution names (0156)

0156 (`0156_named_resolution_params.sql`) is **live on apply** and writes no row. It replaces TWO functions: `creative_params_problem`
on 0126's body plus one hunk, and `creative_price` on 0155's body plus one hunk (0155's shape check is kept as it is).

- **Evidence.** On the live database (2026-11-13) a `t2v` job for `minimax-h3-max` / `minimax-h3` with `{"resolution": "768p"}` was
  refused at quote and create with `invalid_params: resolution must be one of 480p 540p 720p 1080p 1440p 2160p`, while the same job
  without `resolution` was quoted and stored at 768p (the pinned `default_resolution`, 0070).
- **Diagnosis.** `creative_params_problem`'s resolution test was a closed list of six names (0036 to 0126). 0070 added each model's own
  list (`spec.resolutions`, checked in `creative_price`) and 0149 priced the operator preview by the quoted resolution, but neither
  widened the list, so 768p, 2k, 4k and 360p were refused before any model was read (the 0149 "known gap" below, pinned there as a
  strict xfail). The Studio is not involved: it sends no `resolution` for `t2v` / `i2v` (`lib/creative/studio.ts` `buildParams`); the
  creative API routes (they check keys, not values) and the CLI's `--resolution` pass a name through. The worker adapters already
  speak these names.
- **The rule.** A request may name any string of the registry's resolution shape, `^([0-9]{3,4}p|[24]k)$` (the pattern in
  `schemas/model_registry.schema.json`; a test keeps the two equal). Lower case only: `2K` and `768P` stay refused, never read as
  another name. `creative_price` then refuses a name the model does not list (`invalid_params`, 0070, unchanged) and prices a listed one
  by 0070's video settings: on a model priced by resolution with a pinned default, the variant's own unit
  (`model_<id>_<unit>_<resolution>`, its `credit_prices` row, or for the operator preview 0149's `variants.prices[<resolution>]`).
- **The one new refusal.** A name the old list refused is sold **only** at its own variant's price. When the quote was not priced by a
  resolution variant (a flat-priced model; a model priced by resolution that pins no default and so is sold by its base row, as 0070
  sells Veo 3.1, whose 4k costs the vendor more than that row's figure; a capability without resolution variants), the name is refused
  before any rate is read: `unpriced` for `t2v` / `i2v`, `invalid_params` otherwise. Widening what a request may name never widens
  what a base row sells. Every quote that names no resolution or one of the six is answered exactly as under 0155 (the lab compares the
  two on a corpus).
- **What it turns on.** Nothing goes on sale: no price row, no availability. Today a named 768p / 2k reaches MiniMax H3 (and H3 Lite /
  Highspeed / Max at 480p / 768p) in the operator's preview; any other model once the owner sets the variant's `credit_prices` row. A
  resolution picker in the Studio is a separate change.
- **Drift guards and end state.** Live `creative_params_problem` must be 0126's (`6e815ae544cbb23d7f03845465f8ce6a`) or 0156's
  (`25ee9cc62a27ad3a19e71008b04f3f36`); live `creative_price` must be 0155's (`48105e11fbd820b6f103c19b8fd1e693`) or 0156's
  (`a70dba23b303c72f2b9f5dc5acb3b3ec`); 0153's body is refused (0155 first). The last block asserts both bodies, no API role grant, the
  pinned search_path, the volatility, the four guards (0155's shape check included) and the new resolution answers. Apply as ONE transaction.
- **Order.** 0156 sits on 0126's `creative_params_problem` and 0155's `creative_price` and refuses to apply without them. 0126's and
  0155's replays and rollbacks refuse 0156's bodies: run `docs/sql/rollback_0156_named_resolution_params.sql` first (it puts 0126's and
  0155's bodies back byte for byte). The lab takes 0156 off before 0155 (`sec_db.take_off_0155` calls `take_off_0156`; `sec_db.ON_0155`,
  listed in `ON_0153`, `ON_0149`, `ON_0139` and `ON_0125`), and before replaying 0126 (`test_sec_region_edit_run.py`). Numbering: 0156;
  0155 is merged (#728), 0154 is held by an open branch. The numbering tests of 0127, 0131 and 0133 list it as reviewed. An open branch that replaces either function
  and merges first makes this file's guard refuse: rebase the hunks on that body.
- **Tests.** `tests/test_named_resolution_params_migration.py` (the two hunks, the shape equals the schema's and fits every registry
  name, the grandfathered list is 0126's, the hashes, the rollback, the lab chain), `tests/security/test_sec_named_resolution_params.py`
  (768p and 2k quote their own figures and the job carries 2k; a customer is held at a 2k row; no row of its own is `unpriced`; wrong
  case or shape is `invalid_params` before any model is read; an unlisted name is `invalid_params`; a base-row model's 4k and a flat
  model's 768p are `unpriced`, a stray variant row included; a capability without variants refuses a new name; with 0156 rolled back
  only the new names change; order, drift guards, replay and rollback on a scratch database), and
  `tests/security/test_sec_preview_price_by_resolution.py`, whose strict xfail for the named 768p / 2k is now an ordinary test.

## The Credits page's Dodo purchase history (0157)

0157 (`0157_dodo_purchase_history.sql`) is **live on apply** and read-only: ONE new function, `dodo_purchase_history(p_org uuid,
p_payment text default null)`, and nothing else (no table, column, row, index, policy or trigger; nothing replaced). Nothing calls it
until the Command Center sells through Dodo (`PAYMENTS_PROVIDER=dodo`).

- **Why.** The "Add credits" change (typed amounts next to the packs, Ideogram-style) also shows an invoice history: each Dodo payment
  that credited the organization, what it bought, when, the amount Dodo charged (tax included), its refund state, and a link to Dodo's
  own invoice PDF. Everything known about a payment is in `payment_events` (0021), which no API role may read, and the Command Center
  uses the member's session and the anon key only; so an owner or admin gets their organization's rows through this function.
- **What a row says.** `payment_id` (pay_…), `item` (the signed item from the checkout nonce the payment spent, 0146: `pack:<id>` or
  `pack:amount_<cents>`; `plan` for a plan period, read from its `subscription` ledger row; null when neither is known, shown as "—"),
  `credits`, `amount_minor` and `currency` (Dodo's `total_amount`), `paid_at`, `refunded_minor` (processed refunds in the same currency),
  `refund_unsized` (a processed refund with no amount or another currency: "refund recorded"), `chargeback` (a lost or accepted dispute).
  Only `payment.succeeded` rows that are `processed` or `duplicate` for this organization, one per payment (the processed one wins),
  newest first, at most 100. Rejected, ignored and failing payments (paid, not credited) are not listed.
- **Who may call it.** Signed in, and an owner or admin of `p_org` (`is_org_member(p_org, 'admin')`, 0018: the bar for buying and for
  `dodo_issue_checkout_nonce`; a platform owner or admin holds it in every organization). Everyone else, a null organization included,
  gets 42501. `p_payment` must be `^pay_[A-Za-z0-9]{3,64}$` (the webhook's own shape) or 22023; the invoice route uses it to ask "is
  this payment this organization's?" before it calls Dodo. SECURITY DEFINER, stable, `search_path = public, pg_temp`, execute for
  `authenticated` only (not anon, not service_role, not PUBLIC). The last block asserts the body, grants, definer, volatility and
  search_path. Apply as ONE transaction.
- **md5.** `dodo_purchase_history` `83396f8724ca4968b7c56f2297aa0830` (drift guard, end state, rollback).
- **Without it.** The Credits page shows "the purchase history needs migration 0157" in the history panel; the invoice route answers
  503 without calling Dodo. Buying and crediting never read it.
- **Number.** 0157 (first written as 0154): 0155 (#728) and 0156 (#730) are merged before it, and the Supabase integration
  refuses a number below the latest applied one. Needs 0018, 0021, 0034 and 0146; names nothing of 0147's to 0156's. The numbering
  tests of 0127, 0131 and 0133 list it as reviewed, next to 0155 and 0156.
- **Undo.** `docs/sql/rollback_0157_dodo_purchase_history.sql` (owner-applied): refuses a body that is not 0157's, drops the function.
- **Tests.** `tests/test_dodo_purchase_history_migration.py` (the text, the hash, the rollback, the numbering),
  `tests/security/test_sec_dodo_purchase_history.py` (a real PostgreSQL: anon, the service key, a stranger and a plain member refused;
  the owner sees each credited payment once with its signed item, a plan period labelled `plan`, rejected and failing payments left
  out, another organization's payment not answered by id; refunds without an amount or in another currency unsized; a lost dispute a
  chargeback; malformed ids refused; replay, rollback, drift and the 0146 prerequisite), `command-center/tests/add-credits-ui.test.tsx`
  (the page's reading of the rows) and `command-center/tests/dodo-checkout.test.ts` (the invoice route).

## Concept-thumbnail settings are an administrator's (0158)

0158 (`0158_thumbnail_concept_admin_lock.sql`) is **live on apply**. It rewrites no row and widens no grant. It replaces one small
function and adds one trigger.

- **Why.** `agent_config.thumbnail_mode = "concept"` (modules/thumbnail_concept.py, PR #731) makes every run of the channel pay for a
  planner call and one generated image per A/B arm on the worker's provider keys. `agent_config.thumbnail_concept` picks the image
  provider and model, whether invented faces (`allow_faces`) or words from the fact-checked texts (`allow_baked_text`) may appear,
  and the headline style. Before 0158 any editor of the organization could change both keys, like any other agent_config key.
- **What changes.** `channel_admin_controls()` (0086) lists the two keys after its four, so `create_channel()` holds them to an
  administrator, or to a trusted server caller. A second BEFORE INSERT OR UPDATE trigger, `channels_thumbnail_concept_guard`
  (security invoker, browser roles only, execute revoked from everyone), refuses a write that sets, changes or removes either key
  unless the caller administers the channel's organization: 42501, message prefix and hint `thumbnail_concept_lock`. A whole blob
  carried back unchanged, an unrelated edit, the service role and the definer functions pass. `patch_channel_agent_config` (0119)
  already refuses both keys. The 0119 guard body (md5-pinned) is not touched.
- **Drift guard.** The file refuses to run when `channel_admin_controls()` is neither 0086's four keys nor 0158's six. It takes a
  short lock on `public.channels` to create the trigger (`lock_timeout` 5s).
- **Without it.** An editor can switch a channel to paid concept thumbnails. The worker and the credit hold still work: the
  Command Center adds one image per arm (ceiling 4) at the `image_generations` price to a concept channel's run hold, or refuses the
  run with the gap `unpriced_concept_thumbnail` when that price is unset (lib/credits.ts `withConceptThumbnail`).
- **Number.** 0158: 0157 is the highest on main. Needs 0018, 0020 and 0086 (and 0114's `create_channel`). Names nothing of
  0127's, 0131's or 0133's; their numbering tests list it as reviewed.
- **Undo.** `docs/sql/rollback_0158_thumbnail_concept_admin_lock.sql` (owner-applied): drops the trigger and its function and puts
  0086's four-key `channel_admin_controls()` back. A row keeps whatever keys it has.
- **Tests.** `tests/test_thumbnail_concept_lock_migration.py` (the text, the keys equal the worker's, the rollback),
  `tests/security/test_sec_thumbnail_concept_lock.py` (a real PostgreSQL: an editor and a viewer refused on set, change, removal,
  `jsonb_set` and whole-blob replacement; `create_channel` holds both keys; an administrator, the owner and the service role pass;
  an unchanged blob passes; replay, rollback and drift), `tests/security/test_sec_breach_channel_config.py` (the live control
  list) and `command-center/tests/reserveRunCredits.test.ts` (the hold).

## A quote refuses a clip length the model does not list (0159)

0159 (`0159_duration_offered_by_model.sql`) is **live on apply** and writes no row. It replaces ONE function, `creative_price`, on
0156's body plus one hunk (0155's shape check and 0156's named-resolution rule are kept as they are).

- **Evidence.** Read from the code (2026-11-13): `creative_params_problem` (0126, unchanged by 0156) checks only that `duration_s` is a
  whole number from 1 to 60, and `creative_price` checks the model's own list for a shape, a resolution, a quality, a factor, a language,
  a target and a light, but never for a length. The first reader of `spec.durations_s` is the worker's `ModelEntry.problems`
  (`duration <n>s is not offered by <model>`), after the quote, the job and its hold. The Studio offered 5 and 10 seconds to every video
  model (`VIDEO_DURATIONS`): Veo 3.1 makes 4, 6 or 8; LTX 2.5 Pro 6, 8 or 10.
- **The rule.** When the params name a `duration_s`, the model must list it in `spec.durations_s` (exactly the worker's list; `--sync`
  copies it and `sellable_models()` already returns it). An empty list (image and voice models) and a spec with no list refuse every
  length. Refused `invalid_params` with `<model> does not offer a <n>-second clip for <capability>`. No length named: unchanged. The
  router treats the refusal as "not a candidate", so Auto skips a model that cannot make the length.
- **What ships with it.** The Studio builds its shape, length and resolution keys from the picked model's own lists (Auto: the union
  over the models this organization can buy, with a note), so it no longer offers a length the model refuses.
- **Before it helps.** `model_registry.spec` must carry `durations_s` (every sync since 0035 copies it; the schema requires it). The
  file REFUSES to apply while an offered timed model (beta / ga, or an operator preview) states no list, and names the models: run
  Actions -> Probe models with `--sync`, then apply. The last Verify column checks every timed row.
- **Drift guard and end state.** Live `creative_price` must be 0156's (`a70dba23b303c72f2b9f5dc5acb3b3ec`) or 0159's
  (`dafc5edae0000e741ac1b19bd0075790`); 0155's body is refused (0156 first). The last block asserts the body, no API role grant, the
  pinned search_path, the volatility and every guard (0124, 0125, 0139, 0155, 0156, and the new length check). Apply as ONE transaction.
- **Order.** 0156's replay and rollback refuse 0159's body: run `docs/sql/rollback_0159_duration_offered_by_model.sql` first (it puts
  0156's body back byte for byte). The lab takes 0159 off before 0156 (`sec_db.take_off_0156` calls `take_off_0159`; `sec_db.ON_0156`,
  listed in `ON_0155` and so in `ON_0153`, `ON_0149`, `ON_0139` and `ON_0125`). Numbering: 0159; 0157 and 0158 are merged (neither replaces a creative
  function). The numbering tests of 0127, 0131 and 0133 list it as reviewed. An open branch that replaces `creative_price` and merges first
  makes this file's guard refuse: rebase the hunk on that body.
- **Tests.** `tests/test_duration_offered_by_model_migration.py` (the hunk, the list is the worker's, the hashes, the rollback, the lab
  chain, every synced row states its lengths) and `tests/security/test_sec_duration_offered_by_model.py` (a listed length is quoted and
  created, an unlisted one is refused before anything is held for the customer and for the operator's preview, an empty or missing list
  refuses, Auto skips a model that cannot make the length, every other answer is 0156's on a corpus, order, drift guard, replay and
  rollback on a scratch database).

## ChatGPT keeps the client it registered (0161)

0161 (`0161_mcp_chatgpt_client.sql`) is **live on apply** and changes only what the MCP OAuth collector deletes: `oauth_gc` is
0147's body plus one hunk; ONE new internal helper, `oauth_chatgpt_callbacks_only(text[])`; and, so the collector stays cheap,
the stored generated column `oauth_clients.chatgpt` (from that helper, like 0147's `vendor`) with the partial index
`oauth_clients_chatgpt_idx`. No table, row, policy, trigger or grant on anything else.

- **Why.** OpenAI's authentication guide for MCP servers (https://developers.openai.com/plugins/build/auth): ChatGPT runs dynamic
  client registration once per MCP server connection and reuses that client id; "If your authorization server expires, deletes,
  or replaces either credential, users and reviewers may receive an invalid_client error when they connect." 0147's collector
  deleted a client a day after its every connection ended (its own note: "ChatGPT and others are re-added"), so a ChatGPT
  connection that was disconnected, or reached its 90-day cap, and signed in again more than a day later was refused as an
  unknown app until the person re-created the plugin. Claude registers a new client on every connection and is not affected.
- **The rule.** A client whose every redirect URI is one of ChatGPT's own callbacks (`https://chatgpt.com/connector_platform_oauth_redirect`,
  `https://chatgpt.com/connector/oauth/<id>`) is not taken by 0147's branch for 30 days after a person's last (redeemed) connection
  with it ended, for at most 3 such clients per person, the ones that ended most recently. After that 0093's rules take it as
  before (an ended grant goes at 30 days, then a client with none). A Claude client, a mixed registration and a ChatGPT client
  nobody approved still go a day later. A kept client gives nobody a connection: its tokens stay dead and every sign-in shows
  the consent screen.
- **Rows.** The vendor class holds 60 000; registrations at their hourly ceiling hold 48 000 of them for a day, leaving about
  12 000 that must be filled with rows that outlive a day. Live connections dominate: an account holds 20 live plus those ended in
  the last day (about 40 rows, 0147's bound of roughly 300 accounts); 0161 adds at most 3 kept a person (about 43, roughly 280
  accounts). Kept clients alone would need about 4 000 accounts.
- **Cost.** The collector runs on every registration and code exchange. Measured (Breach on #744, then here) with 7 000 people
  holding 6 ended ChatGPT clients each, 42 000 rows: the first form (the helper called per grant, then an array test per
  candidate) took 0.5 to 1 s a collection; this form (the stored flag, a left anti-join) about 130 ms median, against 0147's about
  47 ms on the same data. What is left is the ranking window over the flood's own ChatGPT grants; with few ChatGPT grants it is
  near zero.
- **md5.** `oauth_gc` before `b5d0423a7df82812106021e05488d9ad` (0147), after `d9262c411e083e9f8d970224a6cad17c`;
  `oauth_chatgpt_callbacks_only` `2a5c8c75b77b0a59556852a93c6b9cb4` (drift guard, end state, rollback).
- **Without it.** Everything works as under 0147; only ChatGPT's reconnect after more than a day fails, and the consent page then
  tells the person to remove the app there and add it again.
- **Replay.** `create or replace` plus revoke: a replay changes nothing. Re-running 0147 after 0161 is refused by 0147's own drift
  guard (it knows only 0093's and its own collector): apply the 0161 rollback first, re-run 0147, then 0161. Re-running 0093 puts
  0093's collector back: re-apply 0147, then 0161.
- **Number.** 0161, assigned to this branch: 0158 (#731) and 0159 (#745) are merged before it, 0160 belongs to another branch.
  Needs 0093 and 0147; names nothing of 0149's to 0159's. The numbering tests of 0127, 0131 and 0133 list it as reviewed.
- **Undo.** `docs/sql/rollback_0161_mcp_chatgpt_client.sql` (owner-applied): refuses a collector that is not 0161's, puts 0147's
  body back verbatim, drops the index, the column and then the helper.
- **Tests.** `tests/test_mcp_chatgpt_client_migration.py` (0147's body plus the two hunks, byte for byte; the hashes; the
  rollback; the numbering), `tests/security/test_sec_mcp_chatgpt_client.py` (a real PostgreSQL: the same client id signs in again
  after a disconnect and after the 90-day cap, its old token stays dead, it goes at 30 days; Claude, mixed, ordinary and unapproved
  clients still go after a day; 50 approve-redeem-revoke cycles keep 3; a shared workspace client stays while anyone ranks it; no
  API role calls either function; replay, rollback and drift guard). `tests/security/test_sec_mcp_free_tier.py` undoes 0161 before
  it replays and rolls back 0147.

## The MCP Studio tools' model list and result files (0162)

0162 (`0162_api_creative_models.sql`) adds two read-only API functions and changes nothing else (no table, column, row, policy, or
existing function body). They exist because the MCP server calls the database the way every `/api/v1` route does — the ANON key and
the API key's hash, never a session or the service key — and two things the Studio tools need had no door for such a caller.

- **`api_creative_models(p_key_hash, p_capability, p_request_id)`.** The models an API key's organization can generate with through
  the API, optionally for one capability: `sellable_models(capability, 'api')` (the set `api_creative_model_ok` lets
  `api_creative_create` sell), narrowed by creative_price's own entitlement rule (0156: `any`, or `paid` once the organization bought
  credits or is credits-exempt). Every other entitlement is refused at create, so it is not listed; nor is a model with none of the
  API's capabilities (a SQL array twinned with `API_CREATIVE_CAPABILITIES` in `command-center/lib/api/operations.ts`). No price: the
  quote is the only price a caller may act on. Answers `{ capability, models: [{ id, name, capabilities, availability, spec }] }`.
  api_begin with `creative.quote` (scope `creative:quote`; api_endpoint_scope is not replaced): a call past api_begin is logged as
  `creative.models`, one refused inside it (key, scope, request limit) as `creative.quote`. An unknown capability is 400
  `invalid_params`.
- **`api_creative_job_files(p_key_hash, p_job_id, p_request_id)`.** `api_creative_get`'s answer for a generation THIS key started
  (0062's ownership rule, word for word) plus `files`: each result asset not deleted and stored `local` (the only storage the signed
  file route serves), as `{ asset_id, kind, mime, variants, width, height, duration_s }`, so the server can sign
  `/api/media/file/...` links. Files only for a `completed` job: the worker attaches a job's assets while it is still processing and
  settles it afterwards, so a job that then failed (hold released, nothing charged) still names them (Breach BR-0162-1); any other
  status answers `files: []`. api_begin with `creative.get` (scope `creative:read`).
- **Who may call them.** `anon` only (PostgREST with the anon key), like every api_* entry point; not authenticated, not service_role,
  not PUBLIC. A connected app's access token (0093) is refused by oauth_ctx (`not_available_for_connected_apps`): oauth_endpoint_scope
  has no entry for creative.quote or creative.get. The last block asserts grants, definer and search_path.
- **md5.** `api_creative_models` `fe49adb06e9344c925e14c1bfbe3330d`, `api_creative_job_files` `31afb0f38cd2bbe7fa69ae983ebc5c8c`
  (drift guard, rollback).
- **Without it.** The MCP tools `list_models` and `get_generation` answer 503 `api_unavailable` naming 0162; `quote_generation` and
  `create_generation` call 0062's functions and work either way.
- **Number.** 0162. Needs 0031, 0035, 0038, 0062, 0075 (`creative_route_quote`) and 0124 (`model_is_available`); names nothing of 0147's to 0161's. The numbering tests of 0127, 0131 and 0133
  list it as reviewed.
- **Undo.** `docs/sql/rollback_0162_api_creative_models.sql` (owner-applied): refuses a body that is not 0162's, drops both.
- **Tests.** `tests/test_api_creative_models_migration.py` (the text, the hashes, the rollback, the numbering),
  `tests/security/test_sec_mcp_studio_tools.py` and `tests/security/test_sec_breach_mcp_studio_0162.py` (a real PostgreSQL),
  `command-center/tests/mcp-studio-tools.test.ts` (the MCP layer).

## The site's live public counters (0164)

0164 (`0164_public_site_stats.sql`) is **live on apply and still invisible**: it adds one table, four functions and (where pg_cron
is installed) one cron job; it replaces nothing and alters no existing table. The switch starts OFF, and while it is off the
public read answers `{"visible": false}` and nothing else. The one command, the k rule and what each number counts:
`docs/PUBLIC_STATS.md`.

- **`site_settings`.** One row (`id` is the constant true): `public_stats_visible boolean not null default false`, the stored
  measurement (`stats`, `stats_at`) and who last changed the switch. RLS on, no policy, every grant revoked (the service key
  included); the end state asserts no SELECT, INSERT, UPDATE or DELETE for anon, authenticated or service_role. A missing row reads as
  hidden.
- **`public_site_stats()`.** anon and authenticated. `{"visible": false}` while the switch is off, while nothing is stored yet, or
  while fewer than 5 customer workspaces are counted (**the k rule**: otherwise a customer could subtract its own numbers from the
  totals and read another tenant's). Otherwise the stored `videos_rendered` (a lower bound), `videos_uploaded_private`,
  `videos_approved`, `studio_generations` (counts), `last_run_at` (the UTC hour, null when nothing finished), `visible`, `as_of`.
  Nothing else: no organization, user, channel, video, title, and not `counted_orgs`. Anon never measures when nothing is stored;
  once the stored one is older than 15 minutes, one caller (advisory lock) measures again, and a read-only transaction answers
  without storing (`read_only_sql_transaction` is caught). The SQL editor and a signed-in platform owner/admin get a fresh
  measurement with `counted_orgs` and `min_counted_orgs`, and `visible` says whether the site would show it.
- **`set_public_stats_visible(boolean)`.** A signed-in platform owner/admin through `owner_guard` (0107: 42501 before anything is
  read, the second factor, 10 calls per 10 minutes) or the SQL editor. The editor is an allow-list: no API claims, and the role the
  call runs as (the SET ROLE, else the login) is not an API role and is a member of `postgres`; a role that merely inherits
  `authenticated` is not it. Not anon, not the service key. A change writes one `security_events` row (`site.public_stats`,
  `{from, to, via}`) in the same transaction; a call that changes nothing writes no event. Turning it on stores the first
  measurement. Not `app_audit_log`: its browser-side allow list (`audit_action_allowed`, 0145's body) would have to be replaced,
  and the owner's Security page already lists `security_events`.
- **`public_site_stats_refresh()`.** Internal (no API role): while the switch is on, measure and store. pg_cron runs it every 10
  minutes (`nightshift-public-site-stats`, scheduled as 0111 schedules its sweep: only when `cron.schedule`, `cron.unschedule` and
  `cron.job` exist, unschedule-then-schedule, a notice otherwise).
- **`public_site_stats_measure()`.** Internal (no API role). Also returns `counted_orgs`: distinct customer organizations with at
  least one row in any count.
- **Left out.** `default_org_id()` and every organization one of whose members is a bound `app_members` account (by user id, never by
  e-mail). Rows with no organization are not counted.
- **Freshness.** The site keeps an answer 5 minutes; a number on the page was measured at most about 15 minutes earlier with pg_cron
  and about 20 without.
- **md5.** `public_site_stats_measure` `e1fa900daf83fb55af871d3e118f8a31`, `public_site_stats_refresh`
  `022ce0de3feaebde13aadd1432fcc626`, `public_site_stats` `fe0dfed7b1abb856b161b35d8cfd6abb`, `set_public_stats_visible`
  `0b1793721bf2bb7aaad4c0eb248704e6` (drift guard, end state, rollback). The end state also asserts each is owned by `postgres`.
- **Without it.** The site's reader (`command-center/lib/server/public-stats.ts`) treats the missing function as hidden: no strip.
- **Number.** 0164, assigned to this branch; 0163 is held by an unmerged branch (#736) and is not reused. Needs 0007, 0016, 0017,
  0018, 0036, 0107, 0112 and 0116; names nothing of 0147's to 0162's. The numbering tests of 0127, 0131 and 0133 list it as reviewed.
  `sec_db.ON_0124` lists it so that a lab sequence which leaves 0124 out and puts it back still ends on the newest file; the two lab
  tests that roll 0112 and 0116 back leave it out of their base (`sec_db.NEEDS_0112_0116`) and take it off and put it back around
  the rollbacks (`take_off_0164`, `put_back_0164`).
- **Undo.** `docs/sql/rollback_0164_public_site_stats.sql` (owner-applied): refuses a body that is not 0164's, unschedules the cron
  job, drops the four functions and the table.
- **Tests.** `tests/test_public_site_stats_migration.py` (the text, the hashes, the rollback, the numbering),
  `tests/security/test_sec_public_stats.py` (a real PostgreSQL: the switch refused for customers, anon, the service key and a role
  that inherits `authenticated`, with no audit row; one audit row per change by the admin and by the SQL editor; hidden answers
  `{"visible": false}`; hidden below 5 counted workspaces and shown at 5; the preview's `counted_orgs`; only the named keys; the
  operator's and staff workspaces left out; the last run to the hour; a null stays null; nothing stored means hidden; the 15-minute
  refresh; a read-only GET; replay, drift and rollback), `command-center/tests/public-stats.test.tsx` (the reader and the strip).

## The referral programme (0165)

0165 (`0165_referral_rewards.sql`) adds a referral reward that **pays nothing on apply**: it has its own switch,
`referral_enabled`, added OFF, which only a platform owner/admin can turn on (`set_referral_settings`, behind `owner_guard`).

- **What changes on apply.**
  1. `referral_enabled` is added off. 0092's `enabled` (true on live) only keeps links and joins working.
  2. 0092's sign-up milestone is switched **off**: `milestone_enabled` is added false, not copied. Sign-ups alone are farmable
     (`docs/security/LEDGER.md` BR-S-010). Live had 0 links and 0 joins, so nothing earned is lost.
  3. `referral_open_periods` starts empty: a join and a payment count only inside a period the reward was on (each on/off
     of `set_referral_settings` opens or closes one, in its audit). Nothing done while it was closed ever counts.
  4. `join_friend_invite` waits at most 2 s for its link lock (one hunk); the app retries once and keeps the cookie on a
     failure, and a password sign-in retries a kept cookie too.
  5. The lot trigger `credit_transactions_apply_lots` (0034) lets an `adjust` row name the lot it spends first
     (`nightshift.adjust_lot_first`, one hunk); only the referral clawback sets it.
  6. With pg_cron, `nightshift-referral-settle` runs `referral_settle_all(50)` every 5 minutes.
  No webhook, purchase, refund or reservation function, no policy and no existing row changes.
- **The rule.** A **payment** is a purchase or subscription row whose provider event (`transaction.completed` /
  `payment.succeeded`, processed) charged more than 0 **at full price**: paddle-webhook now appends ` · discounted (…)` to the
  event detail of any discounted or promo payment (an allowed promo books full credits at any paid share), and dodo-webhook
  credits no discounted payment. Rows that are not payments are skipped and use nothing up. A friend who joined under 0092's
  rules inside an open period qualifies with the **first payment ever** of a workspace they **created after their account
  was made** (anchored on the account, so a late-recorded join does not void it) and owned before paying, made inside an open
  period, within `referral_qualify_days` (60) of the account's creation, of at least `referral_min_credits` (1000), and, in
  USD, of at least `referral_min_credits / 2` cents (half the minimum's base price at 1 credit = 1 US cent).
  Void and recorded: a membership overlap (referrer in the paying workspace, friend in the link's) when it qualifies or when it
  is due (`member`; `org_members` has no history, so "was" is what those two moments saw), the same subscription customer on
  both sides (`same_payer`; one-time payments carry no payer identity and there is no device signal), a reversal during the hold
  (`refunded`). A reversal is a `credit_refunds` row, or the provider's own refund / chargeback / dispute event when a person
  must act (Paddle `adjustment.*` processed or rejected, Dodo `refund.succeeded`, `dispute.accepted|lost|expired`); the second
  kind is counted on the operator's panel (`reversed_by = 'event'`). The reward (`referral_credits`, 200, at most the minimum
  payment) is held `referral_hold_days` (30, at least 7), then paid as one `grant` row `referral-reward:<ref>` (an opaque uuid),
  at most `referral_monthly_cap` (10) per referrer per UTC month and `referral_daily_cap` (50) per UTC day; a capped reward waits.
  A reversal after the payout claws the reward back from its own lot first, as far as credits are available; the rest stays
  owed (`clawing`) and every later settle takes more (`referral-clawback:<ref>:<n>`, authored by the platform) until nothing is
  owed. The balance never goes negative.
- **A deleted referrer.** A link goes only with its owner's account (an operator step). Its referrals are then no longer
  settled (no payout to an account that is gone, a clawback still owed stays owed); `referral_admin` counts them as
  `orphaned` for the operator.
- **When it settles.** Under the referrer's link lock, in one order (link, advisory lock, account): `claim_referral_rewards()`
  (the Credits page, server-side, at most 60 an hour a person) and `referral_settle_all(n)` (service role and pg_cron; the n
  links settled longest ago, skip locked; one row in `referral_settle_runs` per call, kept 30 days). Joins older than the payment
  window plus two days are no longer looked at for a new referral.
- **Who may call what.** `my_referrals`, `claim_referral_rewards`: signed in, the caller's own only (counts, the link's
  workspace, the next hold's end as a day). `referral_terms`: anon and signed in. `referral_admin`: platform owner/admin (it also
  says whether the schedule exists, the last run and failures). `set_referral_settings`: `owner_guard('referral_settings', 10)`
  (second factor, rate limit), an `app_audit_log` row (`billing.settings`) and a `security_events` row (`referral.settings`, old
  and new values) in the same transaction. `referral_settle_all`: service role. `referral_settle_locked`,
  `referral_payment_reversed`, `referral_payment_paid`, `referral_was_open`: nobody. The three tables: RLS on, no policy,
  every privilege revoked, and the identity sequences' default grants revoked from the API roles.
- **md5.** Before: `friend_invite_pay_locked` `1cfc1f84f065d73e2cb7e84c18ca6ae2`, `my_friend_invite`
  `b26806d4fdc88a8453e939087d53184c`, `join_friend_invite` `549632bae0dbb002dc66200d7f6c0998`, `credit_transactions_apply_lots`
  `8ab35cff8ac8a145403b0e6eca735697`. After: `friend_invite_pay_locked` `eeae5e2f28b289aab7439beabede3a6f`, `my_friend_invite` `4717561b1b5c47f7e754118f15fa03ea`, `join_friend_invite` `8bc6fb874e4e65cf7378bddbfa3768d6`, `credit_transactions_apply_lots` `fcd28a68b841d8d539d3798f919a0d01`, `referral_payment_reversed` `c7ca11fcf4bf7e283ee77e43d7770a1b`, `referral_payment_paid` `0a53c4290c5046ccc3a6accdd46d9e9c`, `referral_was_open` `492d74b160d3bcf29d09a82d288e2a7e`, `referral_settle_locked` `aa1546a79a9a655bd278de1fad4d794a`, `my_referrals` `c0ff6ab6e0f6ee0df46c44ddb6b2df8f`, `claim_referral_rewards` `273fcc22a8e8116b86b57bcf03cf8ddb`, `referral_terms` `e2be2f76972e1e707e0ce4d52f47cf53`, `referral_admin` `6881c7fc37602e907793b0178bf5a73f`, `set_referral_settings` `c57ae2b4cd2d14bab35fbd85e9775cdf`, `referral_settle_all` `5e640e5905f7d7b974b47c4e4af5b748` (drift guard, rollback).
- **Without it.** The Credits page shows 0092's card and settings panel exactly as before; `/referral` says the programme is not
  available here; the pricing page does not mention it.
- **Number.** 0165 (assigned; 0163 and 0164 are other open pull requests). Needs 0018, 0020, 0021, 0034, 0042, 0092 and 0107;
  names nothing of 0108–0164. The numbering tests of 0127, 0131 and 0133 list it as reviewed.
- **Undo.** `docs/sql/rollback_0165_referral_rewards.sql` (owner-applied): locks `referral_rewards`, refuses while any row exists
  or a body is not 0165's; puts the four earlier bodies back byte for byte; unschedules the job; drops what 0165 added.
- **Tests.** `tests/test_referral_rewards_migration.py`, `tests/security/test_sec_referral_rewards.py` (a real PostgreSQL),
  `tests/security/test_sec_breach_referral_0165.py` (Breach: BR-0165-01..03), `tests/security/test_sec_friend_invites.py` (0092's
  milestone with its switch on), `command-center/tests/referrals.test.ts`, `command-center/tests/referral-ui.test.tsx`,
  `command-center/tests/friend-invites-routes.test.ts` (the join's retry), `command-center/tests/paddle-webhook.test.ts` (the
  discount mark), `command-center/tests/login-invite.test.ts` (a kept cookie retried after a password sign-in).

## Film Studio P1: films as drafts (0166)

0166 (`0166_films_core.sql`) adds five tables (`films`, `film_scenes`, `film_refs`, `film_takes`, `film_events`) and the four calls
a browser may make (`create_film_draft`, `save_film`, `archive_film`, `film_json`), plus internal helpers. It changes nothing that
exists: no existing table, column, row, policy, constraint or function body is touched. The plan and the data model are in
`docs/FILM_STUDIO.md`.

- **No spend.** No credit function is called and no creative or render job is created. A film stays `draft` (or `planned`) until
  0167 adds the quote and the start.
- **Who may call them.**
  - Writes: editors and above. Reads: any member, through column grants (never `request_hash`; a column a later migration adds
    is hidden until it is granted). The service key reads whole rows.
  - Another organization's film is P0002, exactly like a missing one.
  - Neither anon nor service_role calls any of the four.
  - No API role writes any of the five tables, the service key included.
  - `film_events` is append-only by trigger, even for the database owner. Its identity sequence is closed to every API role.
- **Limits** (`film_limits()`, repeated in the table checks):
  - 60 scenes, 3-30 s a scene, 1-3 shots, 1200 s in total;
  - a target of 60-1200 s;
  - a topic of 2,000 or a script of 40,000 characters;
  - 16 film-wide references and 8 per scene;
  - 50 open drafts and 500 films in all (archived ones included) an organization;
  - 5,000 recorded changes a film;
  - per person per hour, in the database: 30 creates, 240 saves, 60 archives (`take_web_rate`, buckets `db.film.*`; NS429
    `rate_limited`).
  - Erasure is the operator's, by a documented SQL-editor procedure (`docs/FILM_STUDIO.md`, "Storage and erasure"); nothing new
    is granted for it.
- **Models.** A model a person picks must be on sale for its role (`sellable_models`). A Seedance model (by id, a
  `video.seedance*` adapter, or a vendor model id naming Seedance) is refused as `model_not_offered`, under BytePlus §4.2.3. Other
  ByteDance models (Seedream) are judged like any other model: today they are terms-gated, so not on sale (`model_not_available`).
- **Text helpers.** `film_clean_text` and `film_text_ok` are 0131's `ads_clean_text` and `ads_text_ok`, byte for byte, under
  Film Studio's names. They are copies so that `rollback_0131` can still drop 0131's.
- **md5.** The replay guard pins every function body the file creates. The rollback pins the four browser calls.
- **Number.** 0166. 0163-0165 are taken by other open branches. It needs 0018, 0036, 0038, 0042/0087, 0047 and 0125. The numbering tests of
  0127, 0131 and 0133 list it as reviewed.
- **Undo.** `docs/sql/rollback_0166_films_core.sql` (owner-applied). It refuses a body that is not 0166's, a later Film Studio
  migration, and any existing films unless its override line is set. Then it drops everything 0166 made.
- **Tests.**
  - `tests/test_films_core_migration.py`: the text, the grants, the limits, the hashes and the rollback.
  - `tests/security/test_sec_films_core.py`: a real PostgreSQL. It covers tenancy, direct writes, draft-only, versions and the
    lock, events, limits, frame roles, models, idempotency, replay and rollback.
  - `tests/security/sec_films_0166.py`: the shared lab's contract and seed.

## A refund that met a hold collects when the hold is released (0167)

0167 (`0167_refund_hold_recovery.sql`) closes Breach BR-0034-01: a buyer could keep refunded credits by holding them first.
`refund_purchased_credits` (0021, body of 0034) takes back at most what is available (balance - reserved) and recorded the rest as a
shortfall for good, as if spent. A workspace owner or admin can call `reserve_credits` for everything from the browser, have the
payment refunded (the refund then takes 0), and three hours later the unstarted hold is released and the credits are back. In the
lab: a 1000-credit pack refunded in full left 1100 credits where 100 should have been.

- **Design.** The held part of a shortfall stays open and is collected when those holds are RELEASED; a CAPTURED hold is real
  spending and the shortfall stands as recorded. Chosen over "the refund releases unstarted holds first", which leaves started holds
  (a run that fails after it began, or never settles) giving the credits back the same way, and cancels a queued run nobody cancelled.
  No run is interrupted or refused by this file.
- **`credit_refund_recoveries`.** One row per refund whose shortfall met open holds: `holds` (the job ids open at that moment),
  `owed` = least(shortfall, reserved), `collected` (taken back by a ledger row) and `lapsed` (the refunded purchase's own credits that
  expired while on the hold: gone from the buyer as the refund meant, so counted without a collection). 0 <= collected + lapsed <=
  owed; both only go up (one subscription lot can carry two payments after a mid-period upgrade: `lapsed` still never exceeds what
  expired, and no row passes its owed); a guard trigger refuses any other change, a delete or a truncate. RLS on, no policy, select for the service
  role only, like `credit_refunds`. A recovery is still open only while one of its holds is open (the documented query checks that;
  one whose holds were all captured is spent).
- **`credit_refund_recover()`.** AFTER INSERT trigger `credit_transactions_recover_refunds` on `credit_transactions`, for `release`
  rows only (every release goes through one: `credit_release_locked` and the unused part of `capture_credits`). It fires after
  `credit_transactions_apply_lots` (same-event triggers fire in name order; the end state checks the catalog holds exactly those two
  row-level AFTER INSERT triggers, in that order), so the hold's lots are back, and the ones that ran out expired, before it looks.
  Per release it takes least(what is still owed, what THIS release gave back to lots that are still live, what is available), oldest
  refund first, only for holds that were open when the refund was recorded. "Gave back to live lots" is read from the release row's
  own `credit_lot_moves`: Lens (#766) showed that a cap on `available` alone let a refunded pack that expired while held be paid
  again from a pack bought afterwards. A later hold, on later credits, is never touched: a refund does not eat the next purchase.
  It spends FROM the lots that release gave back (the refunded purchase's own first, then spend order): one `refund` ledger row
  per lot, each naming its lot for the lot trigger, so a later purchase's lot never pays (Lens round 2). Each row is written with
  `created_by` null (the platform's act, also when the release ran inside the buyer's own `reserve_credits`). A release that meets
  no open recovery returns after one probe of `credit_refund_recoveries_open_idx`; the moves queries are narrowed by the hold's
  job (`credit_lot_moves_job_idx`), since `credit_lot_moves` has no index on `txn_id` (Lens measured 21.9 ms a release at 200k moves
  without it). Runs under the account lock the releasing function already holds, so it serialises with `reserve_credits` and the
  refund.
- **`credit_transactions_apply_lots`.** 0165's body (0034's plus the referral programme's `adjust` hunk) plus marked lines: a
  `refund` row's spend may name its first lot through `nightshift.refund_lot` (a lot id, this organization's lots only). Unset, which
  is every other caller, it is 0165's behaviour exactly. 0165's `nightshift.adjust_lot_first` is not reused: it names an external id
  for an `adjust` row, while a collection must name a lot id (a grant or carry-over lot has no external id) for a `refund` row. Each
  setting is read only in its own kind's branch, and each writer sets it transaction-local just before its insert and resets it
  right after, so the two cannot meet.
- **Known gap, by design.** A future path that refunds a CAPTURED run (credits given back after `capture_credits`) is not a release
  and would reopen the leak; it must consult `credit_refund_recoveries` or go through a release row. None exists today (0030's
  download refund restores a charge that had no hold).
- **Webhooks.** `supabase/functions/_shared/paddle.ts` and `dodo.ts` read `on_hold`: the log line and the event row say "N on hold, taken back
  if the hold is released and not spent" and only the rest "already spent"; without 0167 (no `on_hold`) the shortfall is one figure,
  not called spent.
- **`refund_purchased_credits`.** 0034's body, line for line, plus lines marked `-- 0167`: the recovery row, `on_hold` in the answer
  (and in a duplicate's), and a ledger note that says how much is on hold instead of calling it spent. Same signature, refusals,
  idempotency on refund_id and grants.
- **md5.** `refund_purchased_credits` before `766daf507d4e70711b8622aebbea7705` (0034), after `1024ac369b7a18830ac547e41c5ca89e`;
  `credit_transactions_apply_lots` before `fcd28a68b841d8d539d3798f919a0d01` (0165), after `6098f97a7630bed24807bb7c5ef6eefe`;
  `credit_refund_recover` `0c16bb426e63c1bc1d9fa2518f45b921` (drift guard, end state, rollback).
- **Not changed here.** `api_refund_topup` (0031, the API balance in cents) and `owner_reverse_grant` (0107) apply the same "available
  only" rule to their own tables; reported for their own ledger rows.
- **Number.** 0167 (provisional; 0163 is held by another open branch; 0164 to 0166 are merged). Needs 0020, 0021, 0034 and 0165 (the lot
  trigger's latest body); names nothing else of 0035 to 0166. The numbering tests of 0127, 0131 and 0133 list it as reviewed.
- **Undo.** `docs/sql/rollback_0167_refund_hold_recovery.sql` (owner-applied): refuses bodies that are not 0167's, drops the trigger
  and its function, puts 0034's `refund_purchased_credits` and 0165's `credit_transactions_apply_lots` back verbatim. The table stays as the
  record.
- **Tests.** `tests/test_refund_hold_recovery_migration.py` (the text, the hashes, the rollback, the numbering),
  `tests/security/test_sec_breach_refund_hold.py` (the attack) and `tests/security/test_sec_refund_hold_recovery.py` (partial holds,
  capture, two refunds, a later hold, lots expiring on the hold, a subscription payment, a never-settled started hold, a storyboard
  undo, created_by, the open query, the lot a collection spends, plan checks that no query scans `credit_lot_moves` and that a
  release with no recovery reads nothing, replay, concurrency with `reserve_credits`; a real PostgreSQL);
  `command-center/tests/paddle-webhook.test.ts` and `dodo-webhook.test.ts` (the wording).

## An API top-up refund that met a hold collects when the hold is released (0168)

0168 (`0168_api_refund_hold_recovery.sql`) closes BR-0031-01 (Lens, high): a customer could keep a refunded API top-up by holding it
first. `api_refund_topup` (0031, never redefined) takes back at most what is available (`balance_cents - reserved_cents`) and recorded
the rest in the ledger note as "already spent", for good. The customer's own API key makes the holds (`api_create_video`,
`api_request_download`) and can make the runs fail on purpose (a channel pointed at an unavailable voice stops before spending, rule
4); a failed job, a failed download and a hold that never starts or never settles in 24 hours are released in full. In the lab: a
5000-cent top-up refunded in full left a balance of 5000 where it should have been 0.

- **Design.** 0167's for site credits (BR-0034-01), carried over to the API balance. The held part of a shortfall stays open and is
  collected when those holds are RELEASED; a CAPTURED hold is real spending and the shortfall stands. No run is interrupted.
- **`api_refund_recoveries`.** One row per refund whose shortfall met open holds: the refund id and its ledger row, the top-up, the
  organization, the reason, `holds` (the refs open at that moment), `owed` = least(shortfall, reserved, the open holds' sum) and
  `collected` (0 <= collected <= owed, only goes up; a guard trigger refuses any other change, a delete or a truncate). RLS on, no
  policy, select for the service role only.
- **`api_refund_recover()`.** AFTER INSERT trigger `api_ledger_recover_refunds` on `api_ledger`, for `release` rows of a hold only
  (every release goes through `api_settle_locked`: the job trigger, the download trigger, the 24-hour expiry). It first checks the row
  is a real release (the hold says `released`, same amount). A release pays at most what it gave back, shared across the refunds that
  met that hold in the order they were recorded, and never more than is available: least(still owed, left of this release,
  available). API cents have no lots and never expire, and nothing can lower the balance under a hold, so a release gives back
  exactly its amount; this cap is what keeps a top-up made after the refund whole (the Lens finding on 0167). Only holds open when
  the refund was recorded pay. The collection is a `refund` row in `api_ledger` (`source_external_id` = the top-up, `hold_ref` = the
  hold, `requested_cents` null so later refunds of the same top-up still add up correctly) written with `created_by` NULL: a release
  can run inside the customer's own API call (the lazy expiry), and `api_log` would have stamped the customer's id on it.
- **`api_refund_topup`.** 0031's body, line for line, plus lines marked `-- 0168`: the recovery row, `on_hold_cents` in the answer
  (and in a duplicate's), and a ledger note that says how much is on hold instead of calling it spent. Same signature, refusals,
  idempotency on the refund id, `paid_total_cents` arithmetic and grants (service role only).
- **The webhook.** `supabase/functions/_shared/paddle.ts` reads `on_hold_cents` and words the shortfall as on hold or spent; when the
  database does not answer it (0168 not applied) it says it does not know which, rather than "spent" (rule 5). A duplicate delivery is
  not logged again: its on-hold figure is the one recorded when the refund first landed.
- **Still open.** The footer's query lists a recovery only while `collected < owed` AND one of its holds is still `open`; a
  refund whose holds were all captured keeps `collected < owed` for good and is a shortfall that stands, not an open one.
- **Locks.** First run: CREATE TRIGGER, SHARE ROW EXCLUSIVE on `api_ledger`. A re-run: DROP TRIGGER of the existing trigger,
  ACCESS EXCLUSIVE on `api_ledger` (reads wait too) until commit; `lock_timeout` 5s.
- **md5.** `api_refund_topup` before `a9d2287173b12b704808e7b3747b05e0` (0031), after `74ea95ec27564e57b7b989a906a15842`;
  `api_refund_recover` `785ca1a1df7d72192bd98dbfd9122a37` (drift guard, end state, rollback).
- **Not changed here.** `owner_reverse_grant` (0107, site credits) has the same "available only" rule (BR-0107-01, low); fixed by 0172,
  whose collection sits next to 0167's trigger on `credit_transactions` so that the two never both collect one release.
- **Number.** 0168 (provisional; 0163 to 0167 are held by other open branches). Needs 0031; names nothing of 0032 to 0167. The
  numbering tests of 0127, 0131 and 0133 list it as reviewed.
- **Undo.** `docs/sql/rollback_0168_api_refund_hold_recovery.sql` (owner-applied): refuses bodies that are not 0168's, drops the
  trigger and its function, puts 0031's body back verbatim. The table stays as the record.
- **Tests.** `tests/test_api_refund_hold_recovery_migration.py` (the text, the hashes, the rollback, the webhook wording, the
  numbering), `tests/security/test_sec_breach_api_refund_hold.py` (the attack) and `tests/security/test_sec_api_refund_hold_recovery.py`
  (partial holds, the 24-hour expiry, capture, two refunds, one hold met by two refunds with a later top-up, one refund over two
  holds, a later hold, a download hold, held cents not consumable, a forged release, replay, the record's guard, who wrote the
  collection, concurrency with `api_create_video` in both orders; a real PostgreSQL), `command-center/tests/api-topup-webhook.test.ts`.

## An HD download through the public API audits a name the audit list has (0170)

0170 (`0170_api_download_audit.sql`) is a **fix, live on apply**: from the moment it is applied, an API key's download request
(`api_request_download`, behind `POST /api/v1/videos/{id}/downloads`) can create a paid, redownload or exempt download again.

- **The failure.** `api_request_download` (0031, rebuilt by 0042 and 0147) audited itself as `video.download`. Since 0087,
  `app_audit_log_stamp` refuses an action that `audit_action_allowed()` does not list with 22023 for the anon and
  authenticated roles, which every API call runs as; the list has `video.download_request` and never had `video.download`.
  The function's own `exception when others` turned that into `500 internal_error` and undid its block: no request row, no
  hold, no ledger row, nothing charged. Only the "reused" answer (no audit row) worked. It failed closed, but the paid
  feature did not work at all.
- **The change.** One hunk in `api_request_download`: it audits `video.download_request`, the name the Command Center's own
  download route writes for the same act (`command-center/app/api/downloads/route.ts`). The row still carries `via=api` and
  the key's id. The audit list is not changed (nothing is widened); no reader expects `video.download` (the audit page
  prints the action as stored). Every other line, price, hold, refusal and grant is 0147's.
- **md5.** `api_request_download` before `055003f8a2fb5390bbd1b5f7820e6e2e` (0147), after `b59ca71d0e0379e217e47a6987c9ed0c`
  (drift guard, end state, Verify, rollback).
- **Number.** 0170, provisional (0169 is held by an open pull request, #750); it is changed at merge if another branch takes it.
  Needs 0031, 0042, 0087 and 0147; names nothing of 0148 to 0169. The numbering tests of 0127, 0131 and 0133 list it as reviewed.
- **Replay.** `create or replace`, then revoke and grant: a replay changes nothing. Re-running 0147 after 0170 is refused by
  0147's drift guard: apply the rollback first, re-run 0147, then 0170 again.
- **Undo.** `docs/sql/rollback_0170_api_download_audit.sql` (owner-applied): refuses unless the body is 0170's, puts 0147's back
  byte for byte with its grant (anon only). It brings the failure back.
- **Tests.** `tests/security/test_sec_api_download.py` (a real PostgreSQL: a paid download with its hold, ledger and audit row,
  the same request reused without a second hold, a redownload, the exempt organization, another organization's key, the list
  not widened, replay, rollback, drift guard), `tests/test_api_download_audit_migration.py` (0147's body plus one hunk),
  `tests/test_audit_actions.py` (every `api_audit(...)` action in a function's latest body is on the list).

## Film Studio P2: the price of a film, one hold, and the settle path (0171)

0171 (`0171_films_money.sql`) lets a film be priced and started, and gives P3's worker the calls that settle it. Nothing in it calls a
provider or creates a creative or render job, and no credit function body is replaced. The plan is in `docs/FILM_STUDIO.md`,
"Money (P2)".

- **Adds.**
  - `film_studio_settings`: the switch, OFF, set only by `set_film_studio_enabled` (owner_guard or the SQL editor; audited).
  - `film_quotes`: the stored quotes, 30 minutes each.
  - `film_segments`: one funding hold of a film, its assembly line with the captions, and the worker's lease.
  - `org_film_settings`: a per-film cap, none by default, and how many films run at once, 1 by default.
  - The money columns and the provider task id of `film_takes`.
  - `creative_jobs.film_take_id` with `payer = 'film'`, set exactly together and never with a hold of its own.
  - `'queued'` in `films_status_check`.
- **The browser's calls.**
  - `quote_film(film, version)`: editors and above.
  - `start_film(film, quote_id, idempotency_key)`: owners and admins; in the exempt organization a platform owner or admin.
  - Both are rate-limited in the database: 120 quotes and 10 starts a person an hour (`db.film.*`).
  - A start refused after it is counted is answered as `{ok: false, reason, code, detail}`, so it still counts (BR-0171-01).
- **The price.**
  - Key frames and clip shots are priced by `creative_price` (0159). A clip is priced against a library picture as a stand-in, the
    50 newest only, following 0073's rule.
  - Narration is the tts rate times every character, never less than its minimum once per 4,000-character call.
  - Assembly with captions is `film_assembly_minute` times the planned minutes. **No price row is seeded.**
  - Any line that cannot be priced makes the total and the quote id NULL and names the reason. A character counts as all of its
    pictures against the reference limit.
- **The hold.** One per segment: `reserve_credits(org, 'fm-<segment id>', total)`. Capture is once, at settle, never above the hold.
  0034 is unchanged, and the quote reports the run slot the film takes and for how long.
- **Charges (the Studio's rule).**
  - A take that delivers is charged its line. A clip delivers when its file's recorded length (`media_assets.duration_s`, written at
    registration) is at least 90% of the confirmed seconds; otherwise it counts as failed.
  - Each take gets one automatic retry within its line, charged once, on success.
  - A take that delivers nothing is 0, whatever the vendor did (a moderated or failed task, a partial narration, a lost worker); the
    platform absorbs the vendor's charge, and the basis records it.
  - The assembly is charged by its registered file's recorded length.
  - A result is kept only when accepted: a rejected or lost take's files are soft-deleted in the same transaction.
- **Safety.**
  - A segment that charged nothing and made nothing returns its film to `draft`, and its never-begun takes are removed.
  - No take begins once the hold is gone, or while a 0167 refund recovery waits on it.
  - The claim and the sweep isolate each segment in its own subtransaction, and a skipped one leaves a `segment_skipped` event.
  - A segment's leases are capped (3), and after that what it left in flight is ended as `worker_lost`.
  - Past the deadline plus 2 hours (22 h, inside 0020's 24) the sweep ends what is in flight and settles while the hold is open.
- **Replaced constraints.** `films_status_check` (0166's plus `'queued'`) and `creative_jobs_payer_check` (0036's plus `'film'`).
  The drift guard compares the exact set of quoted words with the earlier file's and 0171's. Replaying 0166 or 0036 after 0171 would
  put the narrower check back: replay 0171 after it (the lab's `sec_db.take_off_0171` / `put_back_0171`).
- **Locks while applying.** ACCESS EXCLUSIVE on `creative_jobs`, `films` and `film_takes` until commit, and one scan for each new
  check. `lock_timeout` is 5 s, so the file fails rather than queueing behind the creative worker. Apply it as one transaction.
- **md5.** The replay guard and the rollback pin every function body the file creates; the end state pins the money ones.
- **Number.** Provisionally 0171 (0169 is another open pull request; 0170 is the API download audit). It needs 0020, 0034, 0036,
  0052, 0094, 0107, 0159, 0166 and 0167. The numbering tests of 0127, 0131 and 0133 list it as reviewed. 0166's header says "0167"
  for this phase: that was the plan's number, and a merged file is never edited.
- **Undo.** `docs/sql/rollback_0171_films_money.sql` (owner-applied). It refuses in any of these cases:
  - a segment is live;
  - a `payer = 'film'` job exists;
  - a body is not 0171's, or a later function reads `film_segments`;
  - any segment exists and its override line is not set.

  The credit ledger keeps every movement either way.
- **Tests.**
  - `tests/test_films_money_migration.py`: the text, the grants, the hashes, the constraints, the rollback.
  - `tests/security/test_sec_films_money.py`: a real PostgreSQL.
  - `tests/security/test_sec_breach_films_money.py`: Breach, BR-0171-01 and the refused attacks.
  - `tests/security/sec_films_0171.py`: the shared lab's contract and seed.

## An owner's grant reversal that met a hold collects when the hold is released (0172)

0172 (`0172_grant_reversal_hold_recovery.sql`) closes BR-0107-01 (low): a grant reversed while part of it was on hold was reversed only
in part, for good. `owner_reverse_grant` (0107, never redefined) takes back at most the part of the grant's lot that is neither held
nor unavailable and records the rest as a shortfall under the one-per-grant external id `owner-reverse:<grant id>`, so a retry answers
duplicate. A hold is not spending: when the run never starts, fails or is cancelled, the hold is released and the workspace keeps those
credits. In the lab: 100 granted, a run holding all but 30, the reversal takes 30, the hold is released, the workspace kept 70. It
needs a platform owner or admin to make the grant and the reversal, hence low.

- **Design.** 0167's for refunds, carried over to reversals. The held part of the shortfall stays open and is collected when those
  holds are RELEASED (expired, failed, cancelled, the unused part of a capture); a CAPTURED hold is real spending and the shortfall
  stands. No run is interrupted.
- **`credit_grant_reversal_recoveries`.** One row per reversal whose shortfall met holds on the grant's own lot: the grant's ledger
  row (primary key), the reversal's ledger row, the grant's lot, the organization, `holds` (the jobs that had credits of that lot in
  `credit_hold_lots` at that moment), `owed` = least(shortfall, the lot's held credits, what those holds had of it), `collected` and
  `lapsed` (0 <= collected + lapsed <= owed, only go up; a guard trigger refuses any other change, a delete or a truncate). RLS on,
  no policy, select for the service role only.
- **`credit_grant_reversal_recover()`.** AFTER INSERT trigger `credit_transactions_recover_reversals` on `credit_transactions`, for
  `release` rows of a hold. By name it fires after the lot trigger and after 0167's `credit_transactions_recover_refunds`. It spends
  only the grant's own lot, and per release at most least(still owed, what THIS release gave back to that lot less what was spent from
  the lot since the release row (0167's collector, which may have taken some of it for a refund), what is free in the lot, what is
  available), so the two collectors never both collect one release's credits and a purchase made later is never eaten. Only holds
  on the lot when the reversal was recorded pay. The grant's own credits that expired on the hold count as `lapsed`, with no ledger
  row. The collection is an `adjust` row (no external id, a note naming the grant and the hold) written with `created_by` NULL: a
  release can run inside the member's own `reserve_credits` (the lazy expiry), and `credit_log` would have stamped their id on it.
- **`owner_reverse_grant`.** 0107's body, line for line, plus lines marked `-- 0172`: the recovery row, `on_hold` in the answer, in a
  duplicate's and in the audit entry (three of 0107's lines are replaced whole by marked lines that keep their text), and its own
  `adjust` row now spends the grant's own lot first (0107's "lot attribution" limit). Same signature, refusals, idempotency and grants.
  A grant that is ALL on hold still answers `nothing_to_reverse` and records nothing: nothing was made final, so the owner reverses it
  once the hold has settled.
- **`credit_transactions_apply_lots`.** 0167's body plus marked lines: an `adjust` row may name its first lot by id
  (`nightshift.reverse_lot`, this organization's lots only); unset, it is 0167's behaviour exactly.
- **Known residual.** When a refund (0167) and a reversal met the SAME hold, 0167's collector goes first and spends the release's lots
  in spend order, the grant's lot included; the reversal then collects only what is left of its lot in that release. Nothing is
  collected twice, but in that case the refund may take the grant's credits instead of its own pack's, and the workspace keeps up to
  the reversal's held part (pinned in `test_a_refund_and_a_reversal_that_met_one_hold_together_take_no_more_than_it_gave_back`). The
  fix would be in 0167's lot order; firing this collector first instead was rejected, because 0167's per-release cap does not see
  what this one took and could then collect one release twice.
- **The Command Center.** The reverse dialog words the shortfall as on hold or spent from `on_hold`, and says it does not know which
  when the answer has no `on_hold` (0172 not applied), rather than "spent" (rule 5).
- **Locks.** One new table; CREATE TRIGGER takes SHARE ROW EXCLUSIVE on `credit_transactions`, a re-run's DROP TRIGGER takes ACCESS
  EXCLUSIVE until commit; `lock_timeout` 5s.
- **md5.** `owner_reverse_grant` before `4c701e7930d213f6f1ba84485c366a36` (0107), after `de3893bbaba50d48edfa694baf39533f`;
  `credit_transactions_apply_lots` before `6098f97a7630bed24807bb7c5ef6eefe` (0167), after `aec752383dd2c5cf3621ee273a677fe0`;
  `credit_grant_reversal_recover` `e58362bc86d0b47c042f0bc8a2e15319` (drift guard, end state, rollback).
- **Number.** 0172 (0171 is held by an open branch that touches neither function). Needs 0020, 0034, 0107, 0165 and 0167. A replay of
  0167 after 0172 refuses (its guard and end state know only two collectors' worth of the ledger): take 0172 off first; the lab's
  `sec_db.take_off_0167` / `put_back_0167` do it through `take_off_0172` / `put_back_0172`. The numbering tests of 0127, 0131 and
  0133 list it as reviewed.
- **Undo.** `docs/sql/rollback_0172_grant_reversal_hold_recovery.sql` (owner-applied): refuses bodies that are not 0172's, drops the
  trigger and its function, puts 0107's `owner_reverse_grant` and 0167's lot trigger back verbatim. The table stays as the record.
- **Tests.** `tests/test_grant_reversal_hold_recovery_migration.py` (the text, the hashes, the rollback, the numbering, the ledger
  row), `tests/security/test_sec_breach_owner_reverse_hold.py` (the finding, now passing) and
  `tests/security/test_sec_grant_reversal_hold_recovery.py` (a partial hold from the grant's own lot, an expired lot, two holds with
  a later purchase, capture, a later hold, replay of the reversal / release / expiry / migration, the record's guard, the collection
  inside the member's own reserve written as the platform's, one release met by a refund and a reversal, credits restored into the
  lot not paid twice, concurrency with `reserve_credits` in both orders; a real PostgreSQL).

## The seven cleared models on sale (0173)

0173 (`0173_open_cleared_models.sql`) is **live on apply** and moves money: it writes 18 `credit_prices` rows and sets
`model_registry.availability = 'beta'` and `entitlement = NULL` for seven models. It replaces no function, policy, grant or constraint.

- **What opens.** Ideogram 3, 4 and 4.5; MiniMax H3, H3 Highspeed, H3 Lite and H3 Max: every registry entry with no `terms_gate`, a
  successful probe of its current call, a vendor figure for every priced variant, no shutdown date passed, no `blocked_countries`, and
  `api_exposure` `web_only` (so the API and MCP never list them), less the two below. The 68 terms-gated entries stay hidden; 0035's
  CHECK would refuse the file if it tried otherwise.
- **Not opened, by name: Runway gen4.5 and gen4_turbo.** They pass every gate above, but they wait for the likeness-consent step:
  Runway's terms want a photo-consent confirmation on an i2v upload, and the Studio has none yet (the owner's decision, 2026-11-14).
  No gate is loosened for that; the file simply does not name them. They stay hidden and unpriced, and `schemas/model_registry.json`
  keeps their plan tiers (`models_video:ultra`, `models_video:premium`) exactly as on main. A file of their own opens them, after the
  consent step and the export-embargo country decision.
- **Prices.** Priced from credit_prices; see the owner's private pricing notes. The repository's convention (`docs/sql/prices_2026_10_01.sql`,
  `prices_defaults_2026_10_03.sql`) applies: no unit sells below its registry vendor figure, rounded up per job. A model priced by variant has a row per
  variant (`model_<id>_<unit>_<768p|2k|480p|low|medium|high>`), which is all a quote of it reads; its base row (what `sellable_models`
  joins to list it) is the default variant's figure. The figures are the registry's own list prices (`confirmed: false`); the file
  compares each with the registry before it writes, and refuses if one moved.
- **ideogram-3 keeps its existing live row** (0173 never overwrites a row); the owner may change it via a docs/sql script. The other
  rows already live for these units (four, counted when the file still named nine models) sell at or above this file's price, so the
  never-below guard does not stop the apply.
- **Each probe proved one call only.** MiniMax H3 and H3 Highspeed i2v at 768p, H3 Lite and H3 Max i2v at 480p, Ideogram 3 and 4
  t2i, Ideogram 4.5 t2i at low. Not proven so far, yet sold at their own figures: every MiniMax t2v call, MiniMax H3 2k, H3 Highspeed 480p, H3 Lite 768p, H3 Max 768p, and Ideogram 4.5 medium and high.
- **Entitlement: the diagnosis.** `creative_price` refuses every entitlement except `any` (NULL) and `paid`, for every organization
  whatever its plan; 0034's `model_tier_allowed()` and its plan tiers are seeded but never called (`entitlement_keys` marks
  `models_*` `planned`). Availability alone would sell to nobody, and would take the models from the operator (0139's preview passes
  only a `hidden` model; a beta model's quote asks the entitlement even in the exempt organization). So the seven get NULL, here and in
  `schemas/model_registry.json`; the tiers they had are in the rollback. Enforcing tiers is its own change (creative_price, the
  entitlement keys and both Studio gates together), and with no plan purchasable yet it would open only the two `basic` models.
- **Free credits.** 100 welcome credits per mailbox (0042); every unit sells above its vendor figure (the exposure: Priced from credit_prices; see the owner's private pricing notes.). A failed or refused job returns its
  whole hold, so vendor money spent on a failed task (whether MiniMax bills one is not stated; not verified for Ideogram) is
  not bounded by those 100 credits. No cap is applied by this file.
- **Drift guards.** Each of the seven must be present, the same adapter / vendor model / credit unit / capabilities / variant set /
  default as written, with no `spec.vendor_model_by_capability` (a capability calling another vendor model would sell at this figure),
  verified, ungated, not disabled, not shut down, web only, and carry either its old tier or NULL. A price row that already exists is
  never overwritten: kept when it sells at or above this file's price (with a NOTICE), refused when below. An empty registry (a fresh
  deployment, the lab's build) writes nothing. The end state is asserted in the same block: every unit at or above its required price, the seven beta with NULL
  entitlement, listed by `sellable_models('web')` and not by `'api'` or `'mcp'`, nothing terms-gated on sale.
- **Not checked by SQL (owner).** The Privacy Policy now names Ideogram and MiniMax as Studio processors and says MiniMax may use
  inputs and outputs to improve its models (the registry's "before a sale" note); Runway is not named, since it is not opened. Still
  open: MiniMax's Uzbekistan billing.
- **Number.** 0173, first written as 0160, then 0163: renumbered each time so the files merged meanwhile land first, since the
  Supabase integration applies a file on merge only when its number is above the latest applied one, and this file waits for the
  owner's decision. Live and main end at 0170; 0171 and 0172 belong to open branches. None of 0158 to 0170 writes `model_registry` or
  `credit_prices` or replaces `sellable_models`, `model_is_available` or `model_past_shutdown`; 0159's `creative_price` refuses a clip
  length the model does not list, and the seven list theirs. Once it applies, 0166's Film Studio drafts can pick the seven (a draft
  spends nothing). The numbering tests of 0127, 0131 and 0133 list it as reviewed.
- **Undo.** `docs/sql/rollback_0173_open_cleared_models.sql` (owner-applied): the seven back to `hidden` with their tiers, and only the
  price rows 0173 wrote (note `0173:`) whose rate and margin nobody changed are deleted. The operator's preview works again as before.
- **Tests.** `tests/test_open_cleared_models_migration.py` (the seven are exactly the openable entries less Runway, Runway absent and
  still tiered, no gated id in the file, every price is the registry figure at the file's markup, every variant priced, base rows at the
  default, the file's entitlement NULL, the rollback's tiers and rates, rows only, the 100 welcome credits, the Privacy Policy row) and
  `tests/security/test_sec_open_cleared_models.py` (every variant quoted to a customer at the file's price and never below its vendor figure, a customer held at
  the quote, the catalog and not the API or MCP, Runway seeded verified and ungated yet left hidden, unpriced, unlisted and refused,
  gated models refused and un-openable, the operator exempt and not a preview, availability alone sells to nobody, the drift guards,
  replay, rollback and re-apply).

## Rights acknowledgement: a recorded "I take responsibility" before restricted models (0174)

0174 (`0174_rights_acknowledgement.sql`) puts an explicit, recorded acknowledgement in front of a model whose provider (or the law)
makes the person confirm their rights to an input (`docs/RIGHTS_ACKNOWLEDGEMENT.md`). It opens no model and changes no availability.

- **Evidence.** Runway's Terms §4.2 (registry `terms_notes`): no photograph of another person without their permission; the i2v
  upload needs a photo-consent confirmation. Our Terms §6.2. Nothing in the job start path knew a model needs a confirmation, so the
  only way to keep such a model honest was to keep it hidden.
- **Tables.** `rights_acknowledgement_kinds` (three kinds, each with its current text version). `rights_acknowledgements`
  (append-only: no API role writes it, a trigger refuses UPDATE / DELETE / TRUNCATE even for the owner; members read their
  organization's rows): who, which organization, kind, text version, **the language the words were read in** (`locale`, en / ru /
  uz, from the first row), the input asset and its sha256.
- **The requirement.** `model_registry.requires_acknowledgement text[]` (default empty; `{likeness_photo}` on `runway-gen4.5` and
  `runway-gen4-turbo`). A model requires the union of the column and `spec.requires_acknowledgement`. The column **only grows**:
  `model_registry_requirement_guard` (BEFORE INSERT OR UPDATE, not SECURITY DEFINER) copies every known kind the spec names into it,
  so a sync that later drops the spec list keeps the column, and refuses an UPDATE that removes a kind for every role but the
  table's owner (the service key has a table-level UPDATE since 0035). A spec value of any other shape, or an unknown kind, fails
  closed (a kind nobody can acknowledge).
- **The calls.** `acknowledge_rights(kind, text_version, subject, locale)`: the only write path; refuses an unknown kind or
  language, a stale version (NS409), another organization's file (as a missing one), and more than **60 new rows a person an hour**
  (NS429 `acknowledgement_limit`; a replay is answered first and counts nothing). `rights_acknowledgement_status(org, model,
  subjects)`.
- **The gates.** `create_creative_job` (0075 + two hunks): after the price (a model refused anyway never asks) and before the
  ceiling, the hold and the job row, `acknowledgement_required` (NS400 / HTTP 428) for an input (`source_asset_id`, `end_asset_id`)
  this person has not acknowledged in this organization at the current version. `workflow_quote_steps` and `start_workflow_run`
  (0073 + one hunk each): a workflow step whose model requires an acknowledgement and takes a media input is refused at the quote
  and at the start, before any hold (an earlier step's output cannot be acknowledged in advance, and a later step may run in another
  member's session). `api_creative_refusal` (0124 + one hunk): the API answers 428 `acknowledgement_required`, "confirm in the
  Studio". Covered: every `creative_jobs` row (the Studio, the API and MCP, region edit, workflow steps). Not covered here: the Film
  Studio's path (0171, open), handled in a follow-up.
- **md5.** `create_creative_job` 4c74918fd9d938c8fe4f5a3d26a09d84 → 88107b00b0a8c143606ed17f5898c98d; `workflow_quote_steps` 48250650e93a951c6b64cad1e73e8a24 → 8f9f42da9844571a18a285d87bcffc84;
  `start_workflow_run` c60ad7a487f7f11bf080ef92629c436e → 8b3c4b4afbc19e6f336c09b4692ad7ed; `api_creative_refusal` 2253296a9c1ac2e5de3c25a2a726398e → e6ec45d0d912389a05eb2d40261c2c2a (drift guard, end
  state, Verify, rollback). The new functions are pinned in the drift guard too (absent, or 0174's own).
- **Number.** 0174; 0171 to 0173 are held by open pull requests. It names nothing of them, but it auto-applies on merge, so it merges
  after them. Needs 0018, 0035, 0036, 0038, 0073, 0075 and 0124. The numbering tests of 0127, 0131 and 0133 list it as reviewed.
- **Replay.** 0174 replays onto itself and changes nothing. **The earlier files do not protect it**: 0075's guard is a `position()`
  check that 0174's body also passes, and 0073 has no guard, so re-running 0075 or 0073 over 0174 SILENTLY restores the old body
  and removes the gate (measured: `tests/security/test_sec_rights_acknowledgement.py`). Re-running 0075 also puts its own
  `api_creative_refusal` over 0124's, after which 0174 refuses to go back on by itself. Undo 0174 first (its rollback), and after
  any manual replay run 0174's Verify query: its `job_gate` column reads false when the gate is gone. 0124's drift guard does
  refuse 0174's `api_creative_refusal`, so the lab takes 0174 off (`sec_db.take_off_0174`) before replaying 0124 and puts it back
  after; `sec_db.ON_0124` leaves it out of every sequence that leaves 0124 out.
- **Undo.** `docs/sql/rollback_0174_rights_acknowledgement.sql` (owner-applied): refuses unless all four bodies are 0174's, puts
  the earlier four back byte for byte with their grants, drops the five 0174 functions and the requirement guard's trigger, and
  **keeps the record** (the tables with their rows and append-only triggers, the column). Apply it only while no model that
  requires a kind is on sale.
- **Tests.** `tests/security/test_sec_rights_acknowledgement.py` (a real PostgreSQL: refusal without, success with, one file each,
  another person's and another organization's do not count, an old version does not count, refusal before any hold, the language
  recorded, the hourly cap, the service key cannot lower the requirement, a sync that drops the spec keeps the column, a wrong
  shape fails closed, workflows refused before any hold, the API's answer, replay, rollback keeping the record, and the 0075
  replay hazard), the lab's isolation suite (`sec_rights_acknowledgement_0174.py`), `tests/test_rights_acknowledgement_migration.py`
  (each body is the earlier one plus inserted 0174 blocks only; pins), `command-center/tests/rights-acknowledgement*.test.ts(x)`.

## Owner analytics hub: owner-only reads of money, people, activity and jobs (0182)

0182 (`0182_owner_analytics.sql`) gives the platform owner's analytics hub (`/{channel}/owner-analytics`, `docs/OWNER_ANALYTICS.md`)
its reads. Read-only over existing tables, plus one log of its own.

- **Who.** Every function checks `owner_analytics_is_owner()` (signed in and `platform_role() = 'owner'`) before it reads or looks
  at an argument, and raises 42501 otherwise — a platform **admin** is refused too. Execute is granted to `authenticated` only.
  `owner_analytics_sales_all()` is internal (no API role may execute it).
- **Money.** `owner_analytics_money(from, to)`: each credited sale (one row per payment, a webhook retry is not a second sale),
  classified plan / pack / api_topup / unknown, initial / renewal when the record says (else null), and each refund and dispute.
  Amounts as the provider reported them; null stays null. `fee_minor` is always null: no webhook stores a provider fee. The
  operator's own workspace is returned with `internal = true`.
- **People.** `owner_analytics_people()`: opaque ids only (no e-mail, no name), signup, last sign-in, locale, acquisition when
  recorded (referral / invite), the funnel milestones and the first plan.
- **Activity and jobs.** `owner_analytics_activity(from, to)` (distinct Tashkent day × person, ≤ 400 days, the roster left out) and
  `owner_analytics_jobs(from, to)` (grouped counts, credits charged, timed seconds).
- **Export log.** `owner_analytics_exports` (RLS on, no policy, no grant), written only by `owner_analytics_record_export()` with the
  actor pinned to `auth.uid()`, read by `owner_analytics_export_log()`. The export route records before it builds the file.
- **Internal / test workspaces.** `owner_analytics_internal_orgs` (closed like the log), set by the owner through
  `owner_analytics_set_internal(org, on, reason)` and listed by `owner_analytics_internal_list()`. Internal = the default workspace,
  any workspace owned by a roster account, and any flagged one. Every function returns `internal`; the hub leaves those rows out
  by default, with a toggle. No workspace id is written in the migration. Granted credits are never revenue.
- **Without it.** The hub says it needs 0182 and shows no figure; exports are refused.
- Lab: `tests/security/sec_owner_analytics_0182.py`, `tests/security/test_sec_owner_analytics.py`. Rollback:
  `docs/sql/rollback_0182_owner_analytics.sql`.

## Trend templates: ready formats for the Trends gallery (0183)

0183 (`0183_creative_templates.sql`) gives the Trends gallery (`/{channel}/trends`, `GET /api/templates`) its table: ready
short-form formats that open Create prefilled. Additive: one table, its updated_at trigger, and a ten-row seed.

- **Who.** RLS on. `anon` and `authenticated` may read **published** rows only. No API role may insert, update or delete; the
  service key and the SQL editor write.
- **What a row is.** A format, not content: a prompt with `{placeholders}`, the model it was written for (`model_id`, a foreign key
  to `model_registry`), the shape (16:9 / 9:16 / 1:1), the length for video (5 or 10 s), a quality tier, director notes, and
  titles and descriptions in en / ru / uz. A slug must contain a hyphen, so it can never be read as a Studio starter id (those
  use underscores and share `?template=`).
- **Availability is never stored.** Whether the template's model is on sale is asked of `sellable_models()` on every request. The
  API returns `model_status` available / unavailable / unknown, and never names a substitute model.
- **Media is not in the database.** Preview clips and posters are app files under `command-center/public/templates/<slug>/`,
  listed in `command-center/lib/templates/media-manifest.json`. A test holds the manifest and the files in step.
- **Seed.** Ten formats on models on sale when it was written (the MiniMax H3 family, Ideogram). A row is inserted only when its
  model exists in `model_registry`, and `on conflict (slug) do nothing`, so re-applying never undoes an edit.
- **Without it.** `/api/templates` answers 503 `not_enabled` and the Trends page says Trends are not available here.
- Lab: `tests/security/sec_creative_templates_0183.py`, `tests/security/test_sec_creative_templates.py`,
  `tests/security/test_sec_breach_creative_templates.py`. Rollback: `docs/sql/rollback_0183_creative_templates.sql`.

## Owner analytics: costs, balances and the owner's monthly costs (0184)

0184 (`0184_owner_costs.sql`) gives the hub's Costs & profit tab its reads and the owner's two inputs. No value is in the file.

- **Provider spend.** `owner_analytics_provider_spend(from, to)`: `creative_job_costs` (0037) and the pipeline's `video_costs` (0002)
  by Tashkent day, provider and model — rows, the sum of the priced ones, and how many were unpriced (unknown, never 0). Internal
  workspaces (0182) and the pipeline are flagged internal.
- **Balances.** `owner_analytics_balances()`: the newest `provider_balances` row per provider and metric, with `source` (api /
  manual). `owner_analytics_balance_enter()` stores an owner-typed balance in its own closed table `owner_manual_balances`, never in
  `provider_balances` (the operator bot's stale/zero alerts and Billing read that as the provider's own word). Nothing calls a provider.
- **Writes** go through `owner_costs_write_guard()`: owner, 0107's second factor, and 60 writes per 10 minutes (`take_web_rate`).
- **Monthly costs.** `owner_cost_entries` (closed), written by `owner_analytics_cost_add / _delete`, read by `owner_analytics_costs`.
- **Provider runway.** `owner_analytics_model_activity(from, to)` (at most 200 days): creative jobs per model and unit — counts by
  outcome, units, first and last time, and how the newest job ended (status, error_code). Every workspace counts: all spend the
  provider's balance. Counts only, no amount and no customer.
- **Who.** Owner only (0182's gate), writes also need 0107's second factor when it is on (NS401). Granted to `authenticated` only.
- Lab: `tests/security/sec_owner_costs_0184.py`, `tests/security/test_sec_owner_costs.py`. Rollback: `docs/sql/rollback_0184_owner_costs.sql`.

- Lab: `tests/security/sec_owner_costs_0184.py`, `tests/security/test_sec_owner_costs.py`. Rollback: `docs/sql/rollback_0184_owner_costs.sql`.

## Owner analytics: frozen exchange rates for the income register (0185)

0185 (`0185_owner_fx_rates.sql`) stores the exchange rates the owner freezes for the hub's Tax register. No rate is in the file,
and nothing fetches one.

- **Table.** `owner_fx_rates`: one rate per day and currency (UZS per unit, numeric(18,4)), the source the owner names, who
  entered it and when. RLS on, no policy, closed to every API role.
- **Functions.** `owner_analytics_fx_set(day, currency, uzs, source)` (setting it again replaces it), `owner_analytics_fx_delete`,
  `owner_analytics_fx_rates(from, to)` (at most 1100 days). Writes go through 0183's `owner_costs_write_guard()` (owner, 0107's
  second factor, the shared rate limit). Granted to `authenticated` only.
- **Without it** the register lists payments in their own currency and every UZS cell reads "no rate stored".
- **Requires** 0182 and 0184. Lab: `tests/security/sec_owner_fx_0185.py`, `test_sec_owner_fx.py`, `test_sec_breach_owner_fx.py`.
- **Rollback:** `docs/sql/rollback_0185_owner_fx_rates.sql`. It drops the table and its functions: every frozen rate is lost
  (files already exported keep the rate they were made with).

## Trend templates, second set: the "viral" category (0186)

0186 (`0186_viral_templates.sql`) widens `creative_templates.category` to include `'viral'` and seeds ten more formats: seven
"Trending effects" (treasure strike, object morph, giant-hand makeover, scale shock, water revival, language-duo podcast and its
cover), a holiday sale ad and a sale story poster (business), and a 3D family moment (story). Additive: the CHECK is dropped and
re-added with every old value kept; no table, function or grant changes.

- **Why these.** Chosen from an outlier search on 2026-11-20 (AI-made Reels/TikTok posts far above their own account's median)
  and a language-duo series the owner collected. Formats only: nothing from those posts is copied, and no view count is shown.
- **Seed rules as 0183.** A row lands only if its model is in `model_registry`; `on conflict (slug) do nothing`, so re-applying
  never undoes an owner's edit. Media are static files under `public/templates/<slug>/`, listed in the manifest.
- Rollback: `docs/sql/rollback_0186_viral_templates.sql` (deletes the ten seed rows, restores the four-value CHECK).

## Rights acknowledgement asks about every file a job sends (0187)

`0187_rights_acknowledgement_inputs.sql` closes the four latent paths Breach found past 0174 (tests/security/test_sec_breach_rights_ack_bypass.py,
test_sec_breach_rights_ack_films.py): an auto-mode failover onto a model that requires an acknowledgement, a style kit's reference
pictures, an @character's pictures, and a film clip's uploaded first frame.

- **Change.** `rights_acknowledgement_missing` keeps 0174's signature and now asks about every file the job sends
  (`rights_acknowledgement_subjects`: source, end, the kit's live pictures, every mentioned character's live pictures, with the worker's
  own @name rule). `reroute_creative_job` (0088's body, one marked hunk) skips a candidate the requester has not acknowledged for.
  `start_film` (0171's body, one marked hunk) returns `acknowledgement_required` after the re-pricing and before the hold
  (`film_acknowledgement_missing`, which also reads each scene's visual prompt for @names); the Timeline names the remedy.
  `workflow_quote_steps` (0174's body, one marked hunk) refuses a step that sends kit or character pictures, before any hold.
  `creative_job_style` (0048's body, one marked hunk) asks again when the job runs, so a picture added to a kit or character
  after the job was created is never handed out unacknowledged. Three new internal functions; no API role may call them.
- **Not changed.** Which models require an acknowledgement, every availability and price, quote_film (a quote holds nothing).
  Latent today: no model on sale requires one.
- **Replay.** Replays onto itself. Re-running 0174 after it fails loudly; re-running 0088, 0171 or 0048 after it silently restores the old
  body: apply 0187 again and run its Verify query.
- **Undo.** `docs/sql/rollback_0187_rights_acknowledgement_inputs.sql` (owner-applied): the five earlier bodies back verbatim, the
  three new functions dropped. Roll 0187 back BEFORE 0174: rollback_0174 now refuses while 0187 is on.

## Recraft: the web and our MCP connector, never the public API (0188)

`0188_recraft_web_mcp.sql` adds a third registry exposure, `web_mcp`. A model with it is sold on the web and to the `mcp` surface (our own
signed-in connector), never to `api` (the public developer API). Recraft V4.1 and V4.1 Flash carry it after Recraft support's written
confirmation (email of 2026-11-17/18), which covers the web studio and our MCP connector but not /api/v1.

- **Change.** `sellable_models` (0125's body): only `any` opens `api`; `web_mcp` opens `mcp`; any other value opens the web alone (fail
  closed). `api_creative_model_ok` (0124's body): the "temporarily off" word is for `any` models only.
- **Beta is guarded.** Both Recraft rows go hidden → beta only where the verified probe is a passed run of the vendor model the registry
  names now (Flash is `recraftv4_1_flash_v2`). Without one nothing changes: dispatch `.github/workflows/probe_models.yml` with the model
  id, then apply 0188 again. A sale still needs the owner's `credit_prices` rows.
- **Not yet reachable over MCP.** No MCP tool asks for the `mcp` surface until the connector's creative tools land (a separate PR).
- **Undo.** `docs/sql/rollback_0188_recraft_web_mcp.sql`: refuses while a model is `web_mcp` (it would reopen the API).

## get_job_status names the video; list_videos lists newest first (0189)

`0189_job_video_and_list_order.sql`: through the MCP connector a new video could not be found. `get_job_status` named no video, and
`api_list_videos` (0042) sorted held runs (no `published_at`) by id after every upload, while a video made through MCP is held for review.

- **Change.** `render_jobs.result_slug` (written once by the queue worker, from the run's result file, when the run succeeded; a
  browser's insert must leave it empty). `api_get_job` and `oauth_get_job` (0111's bodies, one marked hunk each) answer `video_id`: that
  slug's video in the job's own channel (an uploaded row before a held one), NULL until recorded. `api_list_videos` (0042's body) orders
  by `video_listed_at(published_at, held_at)` desc: an unreadable `published_at` is unknown and sorts last, never a guessed date.
- **Not changed.** Who may see a job or a video, every price, hold and publish rule.
- **Undo.** `docs/sql/rollback_0189_job_video_and_list_order.sql` (owner-applied): the three earlier bodies back verbatim; the
  `result_slug` column and its values stay.

## The probe log names a refused plan (0190)

0190 (`0190_probe_error_plan_required.sql`) is **live on apply**: it replaces ONE check constraint, `model_probe_runs_error_code_check`
(0035 / 0143), with the same rule plus one word, `plan_required`. No table, column, row, function or grant changes.

- **Why.** A real ElevenLabs call on 2026-11-20 was answered HTTP 402 `paid_plan_required`: a library voice on a free plan. 402 is also
  ElevenLabs' status for an empty balance, which needs the opposite fix, so the adapter now reads ElevenLabs' own code and raises
  `E_PLAN_REQUIRED` (`modules/capabilities/base.py` `ERROR_CODES`); `record_model_probe` inserts the code as given, so without 0190 such a
  probe could not be recorded. Job rows (0036) already take any `^[a-z0-9_]{1,64}$` word; the Studio shows it as its own reason, not
  "busy". The router's failover (0075 / 0088) does not list it: a plan refusal is never failed over.
- **Safe to apply.** The new rule accepts every row the old one did. Apply as ONE transaction (`set local lock_timeout`); the last block
  compares the whole constraint, as Postgres prints it back, to the expected rule.
- **Undo.** `docs/sql/rollback_0190_probe_error_plan_required.sql` (owner-applied): refuses while the log holds a `plan_required` row, then
  puts 0143's words back and checks the printed rule the same way.
- **Numbering.** 0190, assigned at merge after 0189; 0175-0181 are left to the work that reserved them. The numbering tests of 0127, 0131 and 0133 list it as
  reviewed (it names nothing they pin).
- **Tests.** `tests/test_probe_error_plan_required_migration.py`; `tests/test_probe_error_vendor_tool_migration.py` now pins the newest
  check, not 0143, to `ERROR_CODES`.

## The Studio for a connected assistant (0191)

0191 (`0191_mcp_oauth_creative.sql`) lets an AI assistant the person connected with OAuth (0093) quote and start Studio generations,
charged to the workspace's credits exactly as in the Studio, with every model off until its vendor's terms allow it (the first on: Recraft V4.1 / Flash). The consent page offers Studio
spending as its own unticked choice; a connection gets it only when the person ticks it.

- **A new permission, `studio:create`.** Shown on the consent screen on its own line. Not folded into `videos:create`: a person who
  allowed "make videos" agreed to nothing else, so no existing connection gains generation. `oauth_scopes_supported()` lists it and
  `oauth_grants_scopes_check` accepts 1-4 of the four (the one constraint change; every existing row passes it).
- **A per-model switch, off.** `spec.mcp_oauth_exposure` (the registry file's `mcp_oauth_exposure`): only JSON `true` turns a model on;
  separate from `api_exposure` (a developer's own code). `oauth_creative_model_state(capability, model)` is the one judgement the
  list, the quote and the create share: on sale and allowed for our connector (`sellable_models(cap, 'mcp')`, 0188), one of the
  API's capabilities (never captions), switched on, no `blocked_countries`, no rights acknowledgement (0174's spec key or column;
  0187's per-file check runs again inside `create_creative_job`). The list returns only a model's shape (output, sizes, ratios,
  durations, inputs, prompt length), never its pricing or terms notes. `tests/test_mcp_oauth_creative_migration.py` lists the models that may be on (Recraft V4.1 / Flash, written permission of 2026-11-17/18).
- **Records.** `oauth_creative_quotes` (one connection's price for one exact generation, 15 minutes, used once), `oauth_creative_jobs`
  (which connection started which generation from which quote, under which key, holding what), `oauth_creative_rate_counters` (30
  quotes and 10 creates a minute per connection, on top of 120 requests). RLS on, no policy, no API role.
- **Five doors** (anon, a token hash), each opening with `oauth_ctx` directly so an API key's hash is unknown to them:
  `oauth_creative_models`, `oauth_media_list`, `oauth_creative_quote`, `oauth_creative_create(token, quote_id, idem_key)`,
  `oauth_creative_get`. Create takes nothing but the quote and the key: it refuses another connection's quote (404, same as unknown),
  a used one, an expired one and a price that is not exactly the quote (`price_changed`), checks the connection's monthly limit under
  the credit account's lock, then calls `create_creative_job` (not replaced) with the quote as `max_credits`, and refuses (undoing the
  hold) if the job holds anything else. It writes an `api_requests` row and an `app_audit_log` `creative.generate` row (via `mcp_oauth`).
- **Replaces** 0093's `oauth_scopes_supported` (`b1cdcf01…` → `3ef7e315…`), `oauth_endpoint_scope` (`ade9dedd…` → `39be9da5…`, five
  endpoints added, still no `else`) and `oauth_grant_month_credits` (`6329f5ed…` → `6d345abd…`, generations' holds counted), and
  0147's `oauth_begin_authorization` (`1d77b561…` → `c385018b…`: a client that asks for nothing still gets 0093's three).
  Adds `oauth_drop_requested_scope`: an unticked Studio choice takes `studio:create` off the request; a request that holds
  nothing else is refused by name (`studio_only`, the consent page says: tick it or deny). Ends with `notify pgrst`.
- **Without it.** The five MCP tools answer 503 `api_unavailable` naming 0191; nothing else changes.
- **Number.** 0191, assigned at merge after 0190. Needs 0038, 0062, 0075, 0093, 0124, 0147, 0174 and 0188.
- **Undo.** `docs/sql/rollback_0191_mcp_oauth_creative.sql` (owner-applied): refuses while a connection holds `studio:create`, drops
  the doors, puts 0093's three bodies, 0147's begin and the check back, deletes pending requests that hold `studio:create`
  (minutes-long), keeps the record tables.
- **Tests.** `tests/test_mcp_oauth_creative_migration.py`, `tests/security/test_sec_mcp_oauth_creative.py` (a real PostgreSQL),
  `command-center/tests/mcp-oauth-creative.test.ts` (the MCP layer).
- **Order.** Applied after 0188, whose `mcp` surface (`web_mcp` or `any` only) is the one it asks `sellable_models` about.

## OpenAI GPT Image on sale once verified and priced (0194)

0194 (`0194_open_openai_image.sql`) is **live on apply** and writes no price. It sets `availability = beta` (entitlement NULL) for each
of `openai-gpt-image-2`, `-2.5-flare`, `-2.5-sunburst`, `-2.6-flare`, `-2.6-sunburst` only when ALL hold: the adapter, vendor model
and unit it was written for, exactly `t2i` + `edit`, a successful probe (`verified_at`), no terms gate, `web_only`, not past shutdown,
not disabled, no blocked countries, and a `credit_prices` row for the base unit and each quality (`_low`, `_medium`, `_high`). A model
that fails one is left as it is, with a NOTICE naming the fix. Order: probe (Actions -> Probe models), the owner's price rows, then
0194. Rollback: `docs/sql/rollback_0194_open_openai_image.sql`.

## Describe on Claude Sonnet 5.5 and GPT-6 Luna (0195)

0195 (`0195_open_llm_describe.sql`) is the same shape for the two `describe` models (`anthropic-claude-sonnet-5-5`,
`openai-gpt-6-luna`; adapters in `modules/capabilities/describe_llm.py`): beta only when verified, priced, terms-clear and `web_only`.
No price is written. Keys: GitHub secrets `ANTHROPIC_API_KEY` / `OPENAI_API_KEY`, shipped to the worker by `deploy_web.yml`.
Rollback: `docs/sql/rollback_0195_open_llm_describe.sql`.

## The adult (18+) attestation and its gates (0192)

0192 (`0192_adult_attestation.sql`) records each person's own answer to "are you 18 or older?" once, and refuses paid work on it in the
database. Some vendors' terms are 18+ (the Gemini API's among them): the registry says so per model (`requires_adult`).

- **The record.** `adult_attestations`: one row per person, the first answer stands (a trigger refuses UPDATE, DELETE and TRUNCATE for
  every role), written only by `record_adult_attestation(adult, terms_version, method)` for the session. The session decides the
  method (`google` only for a Google sign-in), and only the app's current terms version is accepted (`AGE_TERMS_VERSION`,
  `command-center/lib/age.ts`, coupled by a test). `my_adult_attestation()` answers `adult | minor | none`.
- **The rule.** Someone who said they are under 18 gets nothing paid (`adult_only_service`, 403 on the API). A `requires_adult`
  model needs an adult answer (`adult_attestation_required`, 428, with the remedy: confirm on Create).
- **Where it is asked.** The Studio's quote, router and job; films (`quote_film` names the refusal, `start_film` raises it first);
  workflows (Run now up front; each later step is made as the member who confirmed the run); `creative_platform_reserve`; a hold
  gate on `credit_reservations`, a run gate on `render_jobs`, a download gate on `download_requests`; the video API, the MCP
  connection's video, the connector's Studio quote and list (adults-only models stay listed, marked), the API's download. The 0192
  header lists every path and what is not covered; the open items are LEDGER BR-832-01…05.
- **Replaces** fifteen bodies (each with marked hunks; the header names each before/after md5). Replaying 0036, 0073, 0074, 0075,
  0083, 0093, 0094 or 0191 over it silently removes a gate: undo 0192 first, re-run, apply it again, run its Verify query.
- **Undo.** `docs/sql/rollback_0192_adult_attestation.sql` (owner-applied): the fifteen earlier bodies, the three triggers dropped,
  the record kept.

## A video run on Google needs an adult answer (0196)

0196 (`0196_adult_attestation_google_runs.sql`; 0194 and 0195 are held by #821). A video run never names a registry model: the
pipeline calls Gemini by vendor id for every text stage (`modules/gemini_client.py`, `config.GEMINI_MODEL`), and optionally Veo and
Nano Banana for footage. So 0192's model check never saw it, and a member who never answered could spend on Google through Run now.

- **The rule.** `render_run_google_stages(kind, params)`: `text` on every daily run and series plan; `video` for `video_provider`
  `veo`; `image` for `image_provider` `nano-banana`; a repair, an unknown kind or an odd provider shape counts as Google (fail
  closed). `command-center/lib/runBackend.ts` `runGoogleStages()` is the same rule for the Actions dispatch (a test compares them).
- **Where.** The run gate on `render_jobs` now refuses `adult_attestation_required` to a person in whose session the row is written
  who has no adult answer (a minor still gets `adult_only_service`); the scheduler, the dispatcher and the worker write with no
  session and pass. `/api/agent/run` asks before it holds or dispatches. The video API and the MCP connection's video answer a typed
  428 (after the request's own checks, before the price and the hold). The router's answer, and the routed quote a person reads
  (`creative_route_quote`), carry `adult_skipped`; a failover (`reroute_creative_job`) skips an adults-only candidate the requester
  has no adult answer for.
- **Replaces** 0192's `route_model`, `api_create_video`, `oauth_create_video`, 0187's `reroute_creative_job` and 0075's
  `creative_route_quote` (one marked hunk each), and points 0192's run gate at its own function. Replaying 0075 over it silently
  puts the old `creative_route_quote` back.
- **Undo.** `docs/sql/rollback_0196_adult_attestation_google_runs.sql` (owner-applied): the five earlier bodies and 0192's run gate.

## Owner Brain facts: people and plans, system health (0197)

0197 (`0197_owner_brain_facts.sql`) gives the owner's Nightshift AI and the Owner Console two read-only, owner-only summaries,
each one JSON object. No table, no write, no value in the file.

- `owner_brain_people()`: confirmed signups (1/7/30 days), last sign-ins (a floor), paying workspaces by plan, past due,
  cancelling, canceled in 30 days, and the 20 newest plan changes by workspace name. Internal and owner-flagged workspaces
  (0182) are excluded.
- `owner_brain_health()`: per channel the newest run evidence, failures in 24 h / 7 days, held videos and the YouTube token's
  stored/verified state (never token bytes); creative and render queues (queued, oldest, running, stuck, failed); workers and
  their staleness; the doctor's verdict; alerts; the nightly mirror's time; provider readings' times. CI and deploys are not in
  the database, and the JSON says so.
- **Who.** Platform owner only (0182's gate) and 0107's second factor when it is on (NS401): unlike the hub's reads, these are
  what the owner's AI hands a model. Execute granted to `authenticated` only.
- Revenue and providers are not repeated: the app reads 0182's `owner_analytics_money` and 0184 / the Billing ledger.
- Lab: `tests/security/sec_owner_brain_0197.py`, `tests/security/test_sec_owner_brain.py`. Rollback:
  `docs/sql/rollback_0197_owner_brain_facts.sql` (nothing stored, nothing lost).

## Film Studio P3: a switch per organization, and the take's creative job (0198)

0198 (`0198_film_studio_org_switch.sql`, provisional number) adds `org_film_settings.film_studio_enabled` (**off** by default). A
film starts, and a segment is handed to a worker, only while the platform's switch (`film_studio_settings`, 0171) **and** the
organization's are on (`film_studio_on_for(org)`): `start_film` refuses `film_studio_disabled`, `quote_film` lists it in
`blocked_by`, and `film_claim_segment` skips the segment (the unchanged `film_expire_segments` settles it while its hold is open).

- **Who switches it.** `set_org_film_studio_enabled(org, on)`: a platform owner or admin (owner_guard: second factor, a rate
  limit) or the SQL editor. Every change writes `security_events` (`film_studio.org_enabled`). This file never touches the platform
  switch, which stays off.
- **The take's job.** `film_take_job(take, worker)` (service role only) writes the running take's creative job for the worker
  holding the segment's lease: `payer = 'film'`, `film_take_id`, no hold, quoted 0, already `running` under that worker (the
  credit-paid creative worker never claims it), `requested_by` = the person who started the film (0187, 0117). The database decides
  the inputs (key frame, previous last frame, end frame, references) and records them on the take. One job a take, ever.
- **10-second films.** `film_limits().target_seconds_min` 60 -> 10 and `films_format_check` 10-1200 s, so a 15-30 s advert of 1-3
  scenes is a film. The scene rule (3-30 s, 1-3 shots) is unchanged. The check is replaced only when it is 0166's or 0198's.
- **A film take's job is the film worker's alone** (Breach/Lens/Sentinel on #853). `claim_creative_job` (0036) never sweeps nor
  picks payer `film`; `cancel_creative_job` (0036) answers `not_found` for it; a lease that changes hands takes the live jobs of the
  segment's running takes with it (the `film_claim_segment` hunk); ending a take ends its job (`film_fail_locked`, 0171) and a
  settled segment leaves none live (`film_settle_locked`); the `creative_jobs_notify` trigger (0064) skips payer `film`.
- **Off means nothing new begins.** `film_begin_take` (0171) and `film_take_job` refuse `film_studio_disabled` while either switch
  is off; a job already at the vendor may still be resumed, and a running segment of an org switched off may still be re-claimed so
  it is polled. Only a queued one is skipped by the claim.
- **Replaced bodies.** `quote_film` and `start_film` (0192's), `film_claim_segment`, `film_fail_locked`, `film_begin_take` and
  `film_settle_locked` (0171's), `claim_creative_job` and `cancel_creative_job` (0036's) and `film_limits` (0166's), with marked hunks,
  under an md5 drift guard. Re-running 0192, 0171 or 0166 over it fails loudly; re-running 0036 or 0064 SILENTLY puts the old queue,
  cancel or trigger back: apply 0198 again after either.
- **Without it.** `tools/film_worker.py` cannot make a take (`film_take_job` is missing): it refuses to start.
- **Undo.** `docs/sql/rollback_0198_film_studio_org_switch.sql` (owner-applied): the nine earlier bodies, 0064's trigger and 0166's
  check back (refused while any film targets less than 60 s), the four functions dropped, the column kept.

## Nightshift AI: the Studio's assistant (0199)

0199 (`0199_studio_ai_chat.sql`) is the database half of Nightshift AI and the Nightshift Brain. The product contract is in docs/studio/NIGHTSHIFT_AI.md, and operating notes are in docs/studio/AI_CHAT.md.

- **Tables.** RLS is on for all six.
  - `ai_chat_sessions`: slots, step, BRIEF, card and handoff. Readable by its author only.
  - `ai_chat_messages`: readable by its author only.
  - `ai_chat_settings`: the owner's model and limits. Closed.
  - `ai_chat_plan_caps`: creator 30, pro 100, studio 300. Free has no row. Closed.
  - `ai_chat_calls`: metering, with no text. Closed. It also counts a free workspace's lifetime trial (`trial_messages`, 3).
  - `ai_chat_pilot_orgs`: workspaces the owner pilots, at Business's cap. Closed.
- **Functions.**
  - `ai_chat_start(org, channel?)`: editor or above, on a plan with a cap or with trial messages left, at most 50 a day per person.
  - `ai_chat_reserve_turn(session, text, retry)`: the plan cap, a per-person cap and a platform cap, under locks, before any vendor call. A refusal writes nothing.
  - `ai_chat_finish_turn(…)`: once per call, by its caller; unreported tokens stay NULL, and counts are bounded.
  - `ai_chat_save_brief`: the author's own draft.
  - `ai_chat_record_handoff`: a film or channel of the workspace's own. It starts nothing, and it closes the conversation. It reads a run's `credit_ref` from the job and a film's `scene_map` from its scenes; nothing the browser sends for them is kept.
  - `ai_chat_quota`.
  - Owner-only: `ai_chat_set_model`, `ai_chat_set_plan_cap`, `ai_chat_set_limits`, `ai_chat_set_pilot`, `ai_chat_owner_settings` and `ai_chat_usage`.
- **Not changed.** Every price, hold, credit, create, film and publish rule. A long plan opens Run now. A short plan is a film draft (`create_film_draft`/`save_film`), started only by the person through `/api/films/<id>/start`.
- **Without it.** The panel says "not set up on this database".
- **Lab.** `tests/security/sec_ai_chat_0199.py`, `test_sec_ai_chat.py` and `test_sec_breach_0199.py`.
- **Rollback.** `docs/sql/rollback_0199_studio_ai_chat.sql`.

## Nightshift Brain: one organization's own facts (0201)

0201 (`0201_brain_org_facts.sql`) gives the customer's Nightshift Brain dashboard (`/{channel}/brain`) and the customer's
Nightshift AI one read-only JSON answer about ONE organization. No table, no write.

- `brain_org_facts(p_org)`: credits charged to this organization (ledger captures net of a refund of the same job) by tool over
  14 and 30 days, per UTC day for 14 days (quiet days included), the window and when this org could first have spent in it,
  `usage_summary(p_org)` unchanged (0094: plan, renewal, spendable); the org's video count and 12 newest videos with their latest
  snapshot; counts of saved characters, style kits and brand domains.
- **Never in it.** Another organization's rows, a vendor cost, a price list or a margin: only what this organization was already
  shown on its Credits page. A lab test pins the keys.
- **Who.** A member of `p_org` (viewer and up) through `is_org_member` (0018), which also lets a platform owner/admin through as
  RLS does. Anyone else gets null, the same answer as an organization that does not exist. Execute granted to `authenticated`
  only; `anon` and `service_role` have none. Callers pass the session's own open organization, never one from a request.
- **Without it.** The Brain dashboard says Nightshift Brain is not switched on for this workspace yet (credits, projects and
  memory); the channel card reads S10's research functions and is unaffected. `GET /api/brain/facts` answers 503.
- Lab: `tests/security/sec_brain_org_facts_0201.py`, `tests/security/test_sec_brain_org_facts.py`,
  `tests/security/test_sec_brain_org_facts_breach.py`. Rollback: `docs/sql/rollback_0201_brain_org_facts.sql` (nothing stored,
  nothing lost).

## Channel research on our own YouTube data (0202)

0202 (`0202_channel_research.sql`) backs the page `/{channel}/research` and the Studio chat's research tools
(`docs/studio/RESEARCH_TOOLS.md`). It is built on our own YouTube Data API calls, never on vidIQ (whose terms forbid redistribution).
It adds six closed tables (RLS on, no policy, no grant, the service key included): `research_competitors` (up to 20 per channel,
`pending` until the worker resolves the reference with `channels.list`, then `resolved` or `not_found`), `research_channel_cache` and
`research_video_cache` (the API's numbers as returned; a hidden subscriber count is `subscribers_hidden` with a NULL count),
`research_topic_results` (per organization), `research_own_analytics` (the customer's own YouTube Analytics totals) and
`research_requests` (the queue: one open request per channel, kind and topic). Readers (`research_own_channel`,
`research_competitors_view`, `research_topic_channels`, `research_comment_themes`) and writers (`research_request_refresh`,
`research_add_competitor`, `research_remove_competitor`) are member-scoped security-definer functions; the worker's functions are the
service key's only. YouTube's 30-day limit on non-authorized data: every reader ignores a row older than 30 days and
`research_purge_stale()` (called by the worker every cycle) deletes it. `youtube_quota_ledger`'s source CHECK is extended (dropped and
re-added) with `research` and `research_search`, and a six-argument `youtube_quota_take(..., p_source)` writes only those; 0116's
five-argument one is untouched. Nothing runs until the worker has `YOUTUBE_DATA_API_KEY` (a GitHub secret, shipped by
`deploy_web.yml`); without it a request ends `failed` / `not_configured` and the page names the secret.
Fix round (PR #851): a seventh closed table, `research_own_videos`, holds a channel's own uploads read with its own token
(private and unlisted included), readable only through `research_own_channel`; only a video YouTube reports public also reaches
the shared `research_video_cache`, and a public lookup's complete batch removes cached videos that went private. Writers refuse a
draft channel (never confirmed against YouTube) and readers answer `not_connected` for it; youtube-sourced answers carry
`untrusted_strings: true`; flagged comments are never sampled; resolved competitors are re-resolved after 30 days; a disconnected
channel's own analytics and uploads are hidden and purged; competitor status gains `own_channel`. One organization may spend at
most 300 of the 1,500 daily units (the worker's constant), and `RESEARCH_SEARCH_SHARED_UNITS` (default 0) makes each search also
take shared units.
Second fix round: the claim ends a request whose channel is no longer confirmed `not_connected` before anything is spent, and no
follow-up is queued for such a channel; a follow-up compares the competitors the claim handed out (`research_requests.
claimed_competitor_ids`) and is asked for by whoever added the late one; every `channels.list` answer refreshes a resolved
competitor's `resolved_at`, and the 30-day reset queues one competitors request per affected confirmed channel; a complete batch
removes only rows older than its fetch's start, and an empty own playlist clears the stored list; own numbers read from another
YouTube account than the channel's current one are not shown (`channel_mismatch`); the competitors status CHECK is swapped in
place (guarded), so a database that ran an earlier draft gains `own_channel`.
Third fix round: a forHandle lookup that YouTube refuses with an HTTP 400 is recorded on that competitor (new columns
`last_error`, `last_error_at`, `lookup_failures`; worker function `research_competitor_lookup_failed`) and the refresh goes on; three
in a row make it `invalid_ref` (the status CHECK is swapped again, guarded). Handles are parsed with YouTube's alphabet only. A
`channels.list` answer re-confirms an @handle competitor only while it still carries that handle; the 30-day reset skips a channel
with a running competitors request; the claim returns the request's `started_at`, the cutoff a complete batch uses.
Rollback: `docs/sql/rollback_0202_channel_research.sql`.

## The owner's Nightshift AI: turn log and daily cap (0203, provisional)

0203 (`0203_owner_ai_turns.sql`) meters the owner's Nightshift AI (`/owner/ai`, `POST /api/brain/owner/turn`).

- **Table.** `owner_ai_turns`: who asked, when, the model, the outcome (reserved / answered / failed with a fixed code), the
  question's length and the token counts. Never the question, the answer or the facts. RLS on, no policy, no grant.
- **Functions.** `owner_ai_reserve_turn(chars, model)` reserves a turn before the vendor is called: platform owner only (42501),
  0107's second factor (NS401), 200 per rolling 24 hours under one advisory lock (NS429 `owner_ai_daily_cap`).
  `owner_ai_finish_turn(turn, ok, error, tokens_in, tokens_out)` records the end once.
- **Requires** 0182, 0107, 0036 (`creative_refuse`); the route also needs 0199 (`ai_chat_owner_settings`, the owner's model).
- Lab: `tests/security/sec_owner_ai_0203.py`, `tests/security/test_sec_owner_ai.py`. Rollback:
  `docs/sql/rollback_0203_owner_ai_turns.sql` (drops the log).

## The owner's Nightshift AI: conversation history (0209, provisional)

0209 (`0209_owner_ai_history.sql`) keeps the owner's Nightshift AI conversations in the database so they are the same on every
device (owner decision, 2026-11-21). 0203's turn log is unchanged and still holds no text; the history is a separate store.

- **What is stored, plainly.** The owner's questions and the AI's answers ARE stored as plain text, owner-only, until the owner
  deletes the chat. Answers are written from the live figures, so they can contain revenue and other business figures and customer
  names or emails. The facts document behind an answer, secrets and vendor costs are never stored.
- **Tables.** `owner_ai_sessions` (id, user_id, title 1..60 characters without control or bidi-override characters, created_at,
  updated_at) and `owner_ai_messages` (session_id, turn_id, role `owner` | `ai`, text <= 2000 / <= 12000 characters, as_of, model,
  created_at; unique (turn_id, role); a question carries no as_of or model). Both RLS on, no policy, no grant to anon,
  authenticated or service_role (checked at the end of the file for every table privilege and the messages sequence).
- **Bounded, atomic writes.** History is written only by `owner_ai_turn_save(turn, session, question, answer, as_of, model)`, and
  only for a 0203 turn of the caller that ended `answered` and was not saved before (P0002 `turn_not_answered`, 23505
  `turn_already_saved`); as_of must be within a day of now and the model must be the turn's. The question and the answer are
  inserted in one transaction, so storage grows by at most one pair per paid turn (0203's 200 per 24 hours). A null session, or
  one that is gone or not the caller's, starts a new session (title = the question, control/bidi characters removed, 60
  characters) — the paid turn is kept and nothing is written into another person's conversation. There is no free append or
  create function.
- **Other functions** (execute to `authenticated` only; each checks `owner_analytics_is_owner()` (42501), then 0107's second
  factor (NS401), then that the session is the caller's (P0002 `not_found` otherwise, the same as a missing id):
  `owner_ai_session_list(limit, before, before_id)` (newest activity first, keyset by (updated_at, id), 1..100),
  `owner_ai_session_messages(session)` (last 400, oldest first), `owner_ai_session_rename(session, title)` (does not reorder),
  `owner_ai_session_delete(session)` (a real DELETE; the messages go by `on delete cascade`; a second delete is P0002).
- **Route.** `POST /api/brain/owner/turn` takes an optional `session_id`; after the turn is recorded as answered it makes one
  `owner_ai_turn_save` call (texts cut by code points, U+0000 removed). It answers `session_id` and
  `history: saved | not_saved | needs_migration`, and the chat shows that state under each answer in en/ru/uz. A failed save never
  fails the paid answer; it is logged by code (`history_save_failed`, `history_needs_0209`), never with the text.
  `GET /api/brain/owner/history?before=<updated_at>|<id>` pages the list.
- **Before it is applied** the owner AI answers as before and reports `history: "needs_migration"`.
- **Requires** 0182, 0107, 0203 (`owner_ai_turns`), 0036 (`creative_refuse`). A database holding the earlier, never-merged draft
  of 0209 (no `turn_id`) is refused with the remedy: run the rollback, then apply 0209 again.
- Lab: `tests/security/sec_owner_ai_history_0209.py`, `tests/security/test_sec_owner_ai_history.py`. Rollback:
  `docs/sql/rollback_0209_owner_ai_history.sql` (drops both tables: the stored conversations are lost).

## Instagram through Unified Login (0204)

0204 (`0204_instagram_unified_login.sql`). Instagram now connects through Meta's "Instagram API with Unified Login": the
Facebook login dialog with a configuration id (`INSTAGRAM_CONFIG_ID`), one code exchange at graph.facebook.com, a Business
Integration System User token that does not expire by default, and publishing on graph.facebook.com. The old Instagram Login
tokens do not work there.

- **Adds** `social_accounts.auth_flow` (`unified_login`, or NULL), `client_business_id` and `config_id` (ids, not secrets; readable
  by the organization's members like `external_id`). No token column; tokens stay in Vault exactly as 0028.
- **Old connections are kept.** No row is updated or deleted. An Instagram row whose `auth_flow` is not `unified_login` is an old
  Instagram Login connection: the Command Center shows "reconnect needed" and does not offer it as a publish target, and the
  queue worker refuses it as `instagram_reconnect`. Reconnecting the same account through Unified Login updates that row.
- **Replaces** 0028's `store_social_account` (marked hunks only): an Instagram connect must carry `auth_flow = 'unified_login'` and
  its `config_id`; the three keys are refused for TikTok. The binding is unchanged: the unique key is (org, platform, account), so
  another organization connecting the same IG account gets its own row and token and never touches the first.
- **Replaces** 0042's `api_list_connected_accounts` (one marked hunk, md5-guarded; only where the public API is applied): the public
  API and the MCP tools report an old Instagram Login row as `connected: false`, like the Command Center.
- **Before it is applied** the Command Center still lists accounts (every Instagram row then reads "reconnect needed") and an
  Instagram connect answers "needs a database update (0204)"; nothing is stored.
- **Undo.** `docs/sql/rollback_0204_instagram_unified_login.sql` (owner-applied): 0028's `store_social_account` and 0042's
  `api_list_connected_accounts`; the columns stay.

## Publish to platforms: a missing gate verdict refuses (0205)

0205 (`0205_publish_refusal_gate_verdict.sql`, provisional number) replaces only `publish_request_refusal` (0029). That function
is the check the `publish_requests` insert trigger and the queue worker's re-check (modules/social_publish.py) both ask before a
video is cross-posted.

- **Why.** Its gate check looked for `publish.allowed` / `publish.blocked` events by `video_id`, but the pipeline emits those
  events with the channel only. Nothing ever matched: a blocked verdict did not refuse, and a video with no verdict passed
  (ledger BR-LIVE-04).
- **What.** It now also reads `videos.gate_verdict` (0112), with 0112's meaning:
  - blocked → `gate_blocked`;
  - missing or not `allowed: true` → `gate_unknown`, never a pass.
  Every other reason and its order is unchanged.
- **Effect.** Videos uploaded before 0112 have no stored verdict and are now refused `gate_unknown` for cross-posting. Count them
  first: `select count(*) from public.videos where published_at is not null and gate_verdict is null;`.
- **Requires** 0029 and 0112. The body is replaced only if it is 0029's or 0205's (md5 guard).
- **Undo.** `docs/sql/rollback_0205_publish_refusal_gate_verdict.sql` puts 0029's body back exactly.

## Film voice: does the voice model speak the film's language (0214)

0214 (`0214_voice_language_check.sql`, provisional number) adds one helper, `public.voice_language_problem(model, language)`. It
reads `model_registry.spec -> 'languages'`, which `schemas/model_registry.json` now lists for every `tts` entry (equal to
`modules/tts_languages.MODEL_LANGUAGES`, held by `tests/test_tts_registry_languages.py`).

- **Why.** `quote_film` (0171) quotes and holds credits for an Uzbek film whose voice is Eleven Multilingual v2, which does not
  speak Uzbek; the take then fails in the TTS adapter after the clips were paid (docs/studio/S6_GAPS.md, G1).
- **What.** NULL when the model lists the language. Otherwise `{priced: false, reason, detail}`:
  - `voice_language_unsupported` when the model's list does not hold it. For Uzbek the detail says "choose Eleven v3, a voice
    model that lists Uzbek" (v3 only, like `tts_languages.UZBEK_FIX`: v4 is untried);
  - `voice_language_unknown` when there is no row, no list, no language, or a language outside en/ru/uz. The lists cover only
    the three languages that were checked, so unknown is never "speaks" and never "does not speak".
- **Who.** No role may execute it (revoked from public, anon, authenticated and service_role, like `film_model_problem`);
  `quote_film` runs as its owner and calls it from inside.
- **Not done here.** No money function changes. S2 adds the call to `quote_film`'s narration branch, second in its
  `coalesce`: after `film_model_problem` (so a hidden or unavailable model is answered `model_not_available`, never with a
  language detail naming a row the member cannot see) and before `film_try_price`. The line is in the migration's header.
- **The sync un-verifies the voice models.** `model_registry_guard` (0100) treats a change of `spec.languages` as a new claim:
  a TTS row that is verified today loses its verification, and one on sale (beta/ga) goes back to hidden. A row that is not
  verified today is not changed. The Probe models workflow always passes `--sync`, so ANY probe run, of any model, is that
  sync. Check first: `select id, availability, verified_at from public.model_registry where 'tts' = any(capabilities);`.
- **Deploy order.**
  1. Apply 0214 and run its Verify block.
  2. Sync the registry (any probe run does it).
  3. Probe each voice model by name. `--all` skips terms-gated entries and all four are gated, so name them, with a voice id
     from the account's list (`--voice-id` or `ELEVENLABS_VOICE_ID`): `python tools/probe_models.py --sync --model
     elevenlabs-v4 --model elevenlabs-v3 --model elevenlabs-multilingual-v2 --model elevenlabs-flash-v2.5 --voice-id <id>`,
     or one Probe models workflow run per id. Each probe is a real, paid call.
  4. The owner puts the re-verified models back on sale.
  5. Only then S2 wires `quote_film`.
- **Requires** 0035. **Undo.** `docs/sql/rollback_0214_voice_language_check.sql` (refuses while any function still calls it).
- Lab: `tests/security/sec_voice_language_0214.py`, `tests/security/test_sec_voice_language.py`. Static:
  `tests/test_voice_language_check_migration.py`.

## Film Studio: archive and resume a project that stopped, re-run a failed assembly, and only a member spends (0215)

0215 (`0215_film_archive_resume.sql`, provisional number) closes switch-on gate G1 (`docs/FILM_STUDIO.md`, "Resume";
`docs/studio/S2_GAPS.md`). Before it, a film that paused (something was charged and the run stopped short) or was cancelled after a
charge could neither be archived (0166's `archive_film` takes draft / planned only) nor go on (`start_film` takes draft / planned
only). It also narrows a low-severity leak S3 found (the film worker's id, by default the host name and process id, in
`segment_claimed` events): `film_read` no longer hands it to a member and new claim events record a reference instead. It does
not close the leak entirely (below: BR-0036-01/02 and BR-0215-01 are open in the security ledger).

- **Archive.** `archive_film` (0166's body, one hunk) also takes a `paused` or `cancelled` film, editors and above as before. It is
  refused while a segment of the film is open (`NS409 segment_open`) or a refund waits to collect from one of its holds
  (`NS409 refund_pending`). It moves no money and deletes no take or file; the `archived` event keeps `from_status` and the pause
  reason.
- **Resume** (owners and admins, `start_film`'s caller rules): `quote_film_resume(film, version)` prices only the lines the newest
  segment did not complete, at today's rates, through 0171's `film_price` (no pricing of its own), with each line's earlier
  confirmed price, `original_remaining`, `delta` and `changed`; one unpriced line makes the total and the quote id null.
  `start_film_resume(film, quote_id, idempotency_key)` follows `start_film`'s refusal order, takes one new segment (`purpose
  'resume'`, `resumed_from`) and one new hold `fm-…` of the resume total only, carries every completed take into it at 0
  (`charge_basis carried_not_charged`; `film_takes_carried_check` refuses any charge on such a take), and queues the film. A completed
  take whose file was deleted since is not carried; its line is priced and made again (`film_resume_done`). New
  words: `film_not_resumable`, `nothing_to_resume` (NS409). A cancelled film is not resumable (0171 keeps `cancelled` only for a
  cancel after a charge, which `start_film` never restarts); archive it.
- **The cap is the whole film's.** `max_credits_per_film` is asked of what the film's segments already captured plus the resume
  total, in the start and in the quote's `blocked_by` (Breach hole 1), and so is `start_film`'s (and `quote_film`'s) for a film
  back at draft after a paid segment (BR-0215-R2-01). One helper, `film_captured(film)`, says what the film already cost.
- **Settling** (0198's `film_settle_locked`, two marked hunks): a segment whose assembly is recorded completed settles `completed`
  (the film `ready`) whatever reason reaches it, the sweep's deadline included; a resume segment that captured 0 and made nothing new
  puts the film back to `paused` (after a cancel, with the earlier pause reason), never `cancelled` (Breach hole 2).
- **Only a member spends** (the owner's decision, 22 Nov): `start_film`, `start_film_resume` and `rerun_film_assembly` need an owner
  or admin seat in `org_members` (`is_org_spender(org, role)`, standalone so later spend paths reuse it), never only 0043's `accessible_org_ids`; a platform owner or admin who is not
  one gets `NS400 not_a_member` ("ask the workspace's owner to add you as a member") with who may call, before anything is counted.
  `quote_film` (0198's body, one hunk) and `quote_film_resume` still answer them (no hold) and say `not_a_member` in `blocked_by`.
  The exempt organization's credits are the platform's own: its platform owner or admin starts and resumes there as before.
- **A failed assembly, made again** (agreed with the coordinator; no separate migration): `rerun_film_assembly(film, quote_id,
  idempotency_key)` for a film whose every take is made and whose assembly failed with one of S4's retryable words
  (`film_assembly_retryable`), or whose word was lost (the settle reason is `deadline`, `worker_lost` or `assembly_failed`:
  an unknown cause, re-run at the cost of the assembly line only; after two such re-runs in a row the third is refused
  `assembly_not_retryable` with `word=<last> reruns=2`, and the remedy is support, a person: `film_lost_reruns`); `not_assembly_failure`, `assembly_not_retryable` (with the word), `film_changed`; the event is
  `assembly_rerun`. A resume quote also stores what it carries (`film_quotes.carried`), and the start refuses `film_changed` when
  any of it moved since.
- **The worker** is unchanged: the carried takes are completed, so it makes only what is left and assembles; 0171 settles the new
  segment and captures at most its hold. A resume that makes nothing new leaves the film paused (never draft).
- **The leak, what 0215 closes.** `film_claim_segment` and `claim_creative_job` (0198's bodies, one hunk each) record `worker_ref`
  (the first 12 hex of md5 of the worker id) instead of the id in every event written from now on; `film_read` (0166's, one hunk)
  drops `detail.worker` from every event a member reads through `film_json`, `save_film` and `archive_film`, old rows included; a
  `start_film` replay no longer answers `worker_id`.
- **The leak, what stays open** (in the security ledger, each with its own fix): `worker_ref` is an unsalted md5, so a member who
  guesses the host name can recover the id (BR-0215-01, info; pinned as a strict xfail). And BR-0036-01/02: 0036 grants the whole `creative_jobs` table to members, so `creative_jobs.worker_id` (the
  creative worker's and, for a film take's job, the film worker's id) is still readable by a member's direct select, and so is
  `detail.worker` in `film_events` / `creative_job_events` rows written before 0215 (both tables are append-only). The app reads
  neither (`lib/creative/operations.ts` `JOB_COLUMNS` names no worker). To redact the old rows, the owner may run once, as the table
  owner (it lifts each append-only trigger inside this one transaction only, as the erasure runbook in `docs/FILM_STUDIO.md` does):

  ```sql
  begin;
  set local lock_timeout = '5s';
  alter table public.film_events disable trigger film_events_append_only;
  update public.film_events
     set detail = (detail - 'worker') || jsonb_build_object('worker_ref', left(md5(detail ->> 'worker'), 12))
   where event = 'segment_claimed' and detail ? 'worker';
  alter table public.film_events enable trigger film_events_append_only;
  alter table public.creative_job_events disable trigger creative_job_events_append_only;
  update public.creative_job_events
     set detail = (detail - 'worker') || jsonb_build_object('worker_ref', left(md5(detail ->> 'worker'), 12))
   where event = 'claimed' and detail ? 'worker';
  alter table public.creative_job_events enable trigger creative_job_events_append_only;
  -- Both read 'O' before commit:
  select tgrelid::regclass, tgenabled from pg_trigger
   where tgname in ('film_events_append_only', 'creative_job_events_append_only');
  commit;
  ```
- **Requires** 0166, 0167, 0171, 0187, 0192, 0198. Each replaced body is replaced only if it is the earlier file's or 0215's (md5
  guard); 0166's and 0198's replays and rollbacks refuse while 0215 is on (take it out first).
- **Browser routes** for archive of a paused film (the existing `POST /api/films/{id}/archive` already calls `archive_film`) and for
  the two resume calls are a follow-up; no UI changes here.
- **Undo.** `docs/sql/rollback_0215_film_archive_resume.sql` (owner-applied): the seven earlier bodies back, the ten functions
  dropped; the columns and record checks kept, 0171's state check back only when no segment ever resumed. Refused while a resume
  segment is open.

## The database's own country gate, and the price by picture size (0208, provisional)

0208 (`0208_geo_gate_and_image_size_price.sql`) changes no answer for a model on sale today (0142 keeps every model with a country
list off sale, and every model priced by size carries a terms gate). Post-event: it prepares Google's models, it does not open them.

- **Country gate.** `creative_jobs_geo_gate` (BEFORE INSERT OR UPDATE OF routed_model on `creative_jobs`): a job on a model whose
  `spec.blocked_countries` is not empty needs a country the web server signed for this person in the last seconds
  (`x-nightshift-geo`, an HMAC-SHA256 checked by `geo_claim_country()` against the Vault secret `nightshift_geo_claim_key`);
  none = NS400 `country_unverified`, a listed country = NS400 `country_blocked`. Neither function is callable by an API role.
- **Before it is useful:** `select vault.create_secret('<value>', 'nightshift_geo_claim_key');` once, and the same value as
  `NIGHTSHIFT_GEO_CLAIM_KEY` in the web's environment (32+ characters). Until then every job on a gated model is refused.
- **Price by picture size.** `creative_params_problem` accepts `image_size` (t2i, edit; 512 / 1K / 2K / 4K); `creative_price`
  prices a model whose `pricing.variants.by` is `image_size` by `<credit_unit>_<size>`, refuses one with no size, a size it does not
  list, or a size on a model not priced by size, and names the size in the quote. A size without a row is `unpriced`.
- **Replaces** 0156's `creative_params_problem` and 0159's `creative_price` (md5 guards). The lab's `take_off_0159` takes 0208 off first.
- **Also replaces** 0126's `creative_regions_problem` (a region edit may name `image_size`, so a model sold by size can run one; the
  web's region editor sends the model's smallest listed size) and 0196's `reroute_creative_job` (a failover candidate the country gate
  refuses is skipped; before, the gate's NS400 aborted the whole failover). Both md5-guarded; the rollback puts each back only where
  it is 0208's body, and the lab's `take_off_0196` takes 0208 off first.
- **Before it is useful, in order:** the registry sync (`python tools/probe_models.py --sync`; 0208 raises a NOTICE while any
  `provider = 'google'` row has no `blocked_countries`), the Vault key, then the web's key.
- Lab: `tests/security/test_sec_geo_gate_0208.py`; pins: `tests/test_geo_gate_image_size_migration.py`. Rollback:
  `docs/sql/rollback_0208_geo_gate_and_image_size_price.sql`. Docs: `docs/GEO_BLOCK.md`.

## A quote refuses a prompt longer than the model takes, and settings its adapter would drop (0218)

0218 (`0218_creative_prompt_limits.sql`) is **live on apply** and writes no row. It replaces THREE functions: `creative_params_problem`
(0208's body plus two hunks), `creative_price` (0208's body plus two hunks; 0208's size checks and its country gate, a trigger, are kept
exactly) and `film_price` (0171's body plus four hunks). Apply order: 0208, then 0218, then 0219.

- **Evidence.** Breach's pins (`tests/security/test_sec_breach_s9_prompt_limits.py`): a model's own `limits.max_prompt_chars` was read
  only by the worker (`ModelEntry.problems`, UTF-16 units), after the hold, while the database checked 4000 code points; a prompt of 301
  characters on a 300-character model was quoted and held through MCP. A `negative_prompt` or a `seed` was quoted and charged for every
  model, and dropped by every adapter that does not send it (Recraft V4.1 among them; `CapabilityRequest` has no seed at all).
  `creative_params_problem` repeated an unknown key verbatim (`unknown parameter <key>`), so a key carrying a newline and "SYSTEM: ..."
  reached a connected assistant inside the server's own refusal.
- **The rule.** `seed` is refused for every model (`seed_not_supported`) by `creative_params_problem`, before any model is read, so a
  routed quote (auto / cheap / fast / quality) names it too. In `creative_price`, after the model row is read and before any rate: a
  `negative_prompt` that is not only white space (what Python's `str.strip()` removes, the worker's test) is refused unless `spec.takes_negative_prompt` is JSON true
  (`negative_prompt_not_supported`); the prompt is counted in UTF-16 code units (the worker's `prompt_units`: an emoji counts two)
  against `spec.limits.max_prompt_chars`, and a negative prompt in code points against `spec.limits.max_negative_prompt_chars` (Krea's
  adapter limit, 1024), refused `prompt_too_long` with "<N> character(s) over this model's limit of <M>; shorten the prompt". A spec with
  no positive limit is held to the 4000 only (every registry entry states one). Each is `creative_refuse(word, detail, 'NS400')`: the
  router skips the model, `film_try_price` puts the word on the line, the API and MCP answer 400 `invalid_params` with the detail, and
  the Studio's routes answer the word itself (a sentence in en / ru / uz).
- **The registry side.** New field `takes_negative_prompt` (default false), synced into `spec` (always stated), and checked against the
  adapter's `TAKES_NEGATIVE_PROMPT` in `_cross_errors`. True only where the adapter's `submit` puts the field in the vendor body, proved
  per model by `tests/test_negative_prompt_wiring.py`: Veo 3.1 (all three), Kling 2.6 and 3, Wan 2.7 and 3.0, Pika 2.5 and Pikaframes,
  Krea 3 and Krea 3 Regional. The worker refuses a negative prompt the entry does not take (`ModelEntry.problems`) as a backstop.
- **Unknown keys.** `creative_params_problem` answers `unknown parameter (<count>); allowed: <the keys it knows>` (0208's `image_size`
  included, `seed` left out), never the key.
- **Film behaviour change.** `film_price` now prices the words each take sends (0198): the key frame carries the scene's negative
  prompt, each clip shot its visual prompt and negative prompt. A scene with a negative prompt on a model that does not take one, or a
  visual prompt longer than the clip model takes, is refused on that scene's lines at `quote_film` / `start_film`; the scene is never
  altered. The lines' own params (what `start_film` copies into a take and what the quote id hashes) leave the words out as before.
- **Residuals.** The style kit's and characters' descriptions (0048) are appended by the worker, which still refuses the composed prompt
  over the limit after the hold; a routed quote with a negative prompt and no model of the capability that takes one answers
  `no_model_available` (naming it would mean replacing `route_model`); region edits' words are capped at 1000 code points (0126), not in UTF-16 units; `creative_regions_problem`
  still names an unknown field inside a region; Film's narration line checks one sample.
- **Before you apply (enforced).** Run Actions -> Probe models with `--sync` FROM A REF THAT CONTAINS 0218 (merge first, then sync from
  main). The file refuses to apply while `model_registry` has rows and none states `takes_negative_prompt`. A later sync from an older ref
  removes the key again; every negative prompt is then refused (never dropped) until a sync from a current ref.
- **Drift guard and end state.** Live bodies must be 0208's (`creative_params_problem` `7ccde072309a637d9b07e59f1be45d20`,
  `creative_price` `f61aaddd5686045961addd6f14a02c32`) and 0171's (`film_price` `5de6c9bb2a74079e2078cad2d91b3c34`), or this file's
  (`cb7ad6cd459f31259445bedd1a4a0c88`, `59c5c289009a874af043c534b29934ee`, `3c22f87be736c073d17d93e040e914e1`); 0208 must be applied.
  Where stream S10's 0224 was applied first (0208's `creative_price` plus its one dated-price line, `d5bc7c5ef1c3d823ece05b9d00274042`),
  the file creates its own body plus that line (`ea2b58e88fe34ae18b261e5a0fbef435`, by EXECUTE), and its rollback puts 0208's body plus
  the line back. The base is read from a durable fact (`credits_per_unit_now(text)` exists), never a session setting, so a
  statement-by-statement run ends in the same place; any other body is refused. The rollback asserts its own end state too. The last block asserts
  the three bodies, no API role grant, the pinned search_path, the volatility, every guard of `creative_price`, and that an unknown key
  never comes back in the refusal. Apply as ONE transaction.
- **Order.** 0208's and 0171's replays and rollbacks refuse 0218's bodies: run `docs/sql/rollback_0218_creative_prompt_limits.sql`
  first (it puts the three bodies back byte for byte). The lab: `sec_db.take_off_0218`, called by `take_off_0208` and `take_off_0171`;
  `rollback_0208_body` (and so `rollback_0159_body`) starts with 0218's rollback where 0218 is on; `ON_0156`, `ON_0139` and `ON_0124`
  list it right after 0208, so every sequence that leaves 0208 out leaves it out too.
- **Tests.** `tests/test_creative_prompt_limits_migration.py` (the hunks, the count is the worker's, the hashes, the rollback, the lab
  chain, every synced row states a limit), `tests/test_negative_prompt_wiring.py` (the flag is what each adapter sends),
  `tests/security/test_sec_creative_prompt_limits.py` (the Studio's create and quote, the real rows, Film's lines, the file on a scratch
  database), and `tests/security/test_sec_breach_s9_prompt_limits.py` (MCP: the limit, the boundary, a stored quote after the limit was
  lowered, the unknown key never echoed).

## Retire gemini-omni-1.1-flash (0222)

0222 (`0222_retire_gemini_omni_1_1.sql`, number from Atlas, stream S10) sets `model_registry.availability = 'disabled'` for
`gemini-omni-1.1-flash`. It writes nothing else.

- **Why.** Google's deprecations page (read 2026-11-22; S10's `docs/studio/S10_GOOGLE_MODELS.md`, PR #917) says this endpoint is routed to
  `gemini-omni-1.2-flash` from 2026-12-03 and billed at 1.2's rates. Selling "Omni 1.1" after that would be a substitute the vendor
  makes silently (CLAUDE.md rule 4).
- **Why not just the shutdown date.** The registry's `shutdown.on` (2026-12-03) already stops the sale that day (0125). But the
  schema keeps it the vendor's date, never ours. `disabled` is the state nothing automatic undoes: every open migration refuses
  to touch it, the registry sync skips it, `sellable_models` and `creative_price` never offer it, and an operator preview needs
  `hidden`. A person can still move it: the owner's rollback, or a platform admin on the model board (audited as
  `model.availability`). Neither can sell it while its `terms_gate` is set.
- **Not added.** `gemini-omni-1.2-flash` waits for the owner's terms decisions and a real probe.
- **Before the sync.** A missing row is only a NOTICE; apply the file again after the registry sync.
- **Undo.** `docs/sql/rollback_0222_retire_gemini_omni_1_1.sql` (owner-applied) sets the row back to `hidden`. That is still not sold.
- **Not covered.** The queue worker does not re-check availability before it submits a job (a follow-up). None can be queued on
  this model today, because it is terms-gated and not a preview; the file names any job that is not finished.
- **Tests.** `tests/test_retire_omni_1_1_migration.py`, `tests/security/test_sec_retire_omni_1_1.py`.

## Film Studio: the sweep runs without the worker, and every run is recorded (0212)

0212 (`0212_film_sweep.sql`, provisional number; `docs/studio/S2_GAPS.md` also pencils 0212 in for the archive branch, and
whichever merges second renumbers) closes switch-on gate G2 (`docs/FILM_STUDIO.md`). Before it, 0171's `film_expire_segments` ran
only on a thread of `tools/film_worker.py`: no worker, no sweep, and no record that one ever ran. It changes no existing function,
table or grant; `film_expire_segments` is called, never replaced. It spends nothing.

- **The record.** `film_sweep_runs`: one row per runner (`pg_cron`, `server`, `worker`, and `actions`, which nothing schedules any
  more); `last_at` / `last_settled` for the last completed sweep, `last_error` / `last_error_at` (a SQLSTATE only, never a
  message) for the last failed one. RLS on, no policy; no API role writes it, the service role reads it.
- **The sweep.** `film_sweep(runner)` (service role only): `film_expire_segments()`, then the record. `{ok:true, settled, at}`, or
  `{ok:false, error, at}` when the sweep itself failed. It answers instead of raising because a raise would roll the record of the
  failure back with it; every caller treats `ok:false` as a failure. An unknown runner is refused (22023 `unknown_runner`).
- **What is not recorded.** PL/pgSQL's `when others` does not catch `query_canceled` (57014: a statement timeout, PostgREST's
  included) or `assert_failure`. Such a call raises and records nothing: the service logs it, pg_cron marks the run failed, and
  `overdue` trips once the last completed sweep is older than the line. `last_at` is "the last sweep that completed", not "every
  attempt". A bounded per-pass sweep is the follow-up G2b (`docs/studio/S2_GAPS.md`), open.
- **The measurement.** `film_sweep_status()` (service role only; counts and times, never an id):
  `{runners: {worker|actions|pg_cron|server: {last_at, last_settled, last_error, last_error_at} | null}, last_at, open_segments,
  stuck_segments, oldest_stuck_minutes, overdue_after_minutes: 30, overdue, at}`. `stuck_segments` counts open segments already
  past 0171's settle point, from 0171's own `film_money_limits()` (a hold no longer open, queued past `unclaimed_hours`, past
  deadline + `grace_hours`); a sweep that "completes" while 0171 skips such a segment is not a settled segment (Breach on 0212).
  `overdue` is true when a segment has been stuck longer than the line, or one is open and no runner completed a sweep within it;
  **null when nothing was ever recorded and nothing is stuck** (unknown is not fine); false otherwise. The line (30 minutes) is
  declared once in the function and returned as `overdue_after_minutes`.
- **Who sweeps.** Any one is enough, several at once are safe (the sweep takes rows `for update skip locked`; lab test: two at the
  same moment settle a segment once):
  - **pg_cron, the primary**: job `nightshift-film-sweep`, every 5 minutes, runner `pg_cron`, where pg_cron is installed
    (unscheduled first, so a replay leaves one). With pg_cron present a schedule that did not land fails the file, and the end
    state asserts the job;
  - **the film-sweep service, the fallback**: `deploy/docker-compose.yml` service `film-sweep` (the worker image,
    `tools/film_sweep.py --loop`, a pass every 300 s, runner `server`, stops on SIGTERM), the service key from the worker env
    file. Switched by `NIGHTSHIFT_FILM_SWEEP=on` (a repository variable that rides in the worker section, so it needs
    `NIGHTSHIFT_WORKER=on`), **independent of `NIGHTSHIFT_FILM_WORKER`**: the sweep runs with the film worker off;
  - the film worker's own thread (runner `worker`), while it runs.
- **Actions does not sweep.** A 10-minute schedule would cost about 4,300 runner-minutes a month on a private repository.
  `.github/workflows/film_sweep_watchdog.yml` runs `tools/film_sweep.py --check` at minute 17 of every hour and only READS
  `film_sweep_status()`: red with `::error::` (stuck_segments, oldest_stuck_minutes) when `overdue` is true or the status cannot be
  read; green with a `::notice::` when it is false or unknown; one neutral `::notice title=0212 not applied::` before 0212 is
  applied; a `::warning::` when its secrets are unset.
- **pg_cron and a failed sweep.** pg_cron marks a run succeeded whenever its command returns, and `film_sweep` returns `ok:false`,
  so the job's command raises on it (`'film_sweep failed with SQLSTATE <code>'` cast to integer): the run shows as failed in
  `cron.job_run_details` with the SQLSTATE in its message. The raise rolls back `film_sweep`'s own `last_error` row, so for the
  `pg_cron` runner the failure is read from `cron.job_run_details`.
- **pg_cron is not installed on the live project**, so applying 0212 there prints a NOTICE that says so and creates no job. To turn
  the primary schedule on, the owner enables pg_cron in the Supabase dashboard (**Database -> Extensions -> pg_cron**), then
  applies 0212 again, or runs this once in the SQL editor (the same command 0212 schedules; a bare `film_sweep('pg_cron')` would
  let pg_cron mark a failed sweep succeeded):
  `select cron.schedule('nightshift-film-sweep', '*/5 * * * *', 'select case when (r ->> ''ok'')::boolean then 1 else (''film_sweep failed with SQLSTATE '' || coalesce(r ->> ''error'', ''none''))::integer end from (select public.film_sweep(''pg_cron'') as r) s');`
- **Owner steps.** Apply 0212. Then either enable pg_cron as above, or set the repository variable `NIGHTSHIFT_FILM_SWEEP=on`
  (with `NIGHTSHIFT_WORKER=on`) and deploy, or both. Within about 5 minutes `select public.film_sweep_status();` shows `pg_cron` or
  `server` with a `last_at`. The watchdog uses the `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` Actions secrets that
  operator_alerts.yml already uses.
- **Without it.** The watchdog says "0212 not applied" and stays green; the film-sweep service logs that 0212 is missing on every
  pass and sweeps nothing (it never sweeps unrecorded); the worker calls `film_expire_segments` directly, unrecorded, and says so
  once.
- **Is it working?** The verify block at the bottom of the file, then `select public.film_sweep_status();` and, if pg_cron is on,
  `select jobname, schedule, command from cron.job where jobname = 'nightshift-film-sweep';`.
- **Undo.** `docs/sql/rollback_0212_film_sweep.sql` (owner-applied): unschedules the job, drops the two functions and the table
  (the record is lost; no money is), and leaves `film_expire_segments`. Refused while either body is not 0212's; if pg_cron's
  unschedule fails it fails too and changes nothing (no job is left calling a dropped function). 0212 also refuses to apply over a
  `film_sweep_runs` of another shape (columns, the SQLSTATE check, the runner check). Set `NIGHTSHIFT_FILM_SWEEP` off first, or
  the service logs a missing function every 5 minutes; the watchdog goes back to "0212 not applied".
## Creative jobs: members read named columns, never a worker id (0225, provisional)

0225 (`0225_creative_jobs_member_columns.sql`) closes ledger BR-0036-01, BR-0036-02 and BR-S-031 (all low).

- **Grant.** `authenticated` loses 0036's SELECT on the whole of `creative_jobs` and gets SELECT on 38 named columns: every column
  except `worker_id` (the worker's host name and process id by default) and `provider_task_id` (the vendor's task id, which 0171
  already withholds on `film_takes`). `anon` holds nothing. A guard stops the file when the table has a column it does not list
  (or lacks one it lists): a new column is decided on deliberately. A member's `select *`, a whole-row reference or either
  withheld column answers 42501.
- **Readers checked** (the file's header lists them): the Command Center's `JOB_COLUMNS` reads, `jobDurations` and the workflow
  step read; 0037's `creative_economics` view; 0072's `caption_tracks_select` policy. None reads a withheld column. The worker,
  the operator bot and the showcase export use the service key, whose table grant is unchanged.
- **History redaction (BR-0036-02).** Rows written before 0215 carry `detail.worker` in `creative_job_events` and `film_events`.
  Each such row's `worker` key becomes `worker_ref = left(md5(worker), 12)`, the reference 0215 writes on new rows. As 0088 did,
  the append-only trigger is disabled for the update and enabled again in the same transaction; the file counts and checksums the
  rows and stops if anything other than that key changed. Idempotent: a second run finds nothing.
- **Requires** 0036, 0166. Meant to follow 0215; applied earlier it says so (NOTICE), and running it again after 0215 redacts
  what the old functions wrote in between.
- Lab: `tests/security/test_sec_worker_identity_reads.py`. Rollback: `docs/sql/rollback_0225_creative_jobs_member_columns.sql`
  restores the table grant only; the redaction is not undone (the worker ids are not stored anywhere else).
- **After 0273.** 0273 adds `creative_jobs.vendor_balance_state` (withheld from members), so 0225's column guard stops a re-run.
  To run 0225 again, take 0273 off first with its rollback, then apply 0273 again. Do the same before 0225's rollback, which would
  otherwise give members the table-wide grant back, and with it the new column (BR-L-232).

## The operator's own assistant may use the Studio's web models; no ByteDance model for any assistant (0219)

0219 (`0219_oauth_creative_operator_models.sql`) lets a connected assistant (0191) in the operator's own workspace generate with the
models the Studio sells on the web, for first-party marketing samples made by the owner through our own MCP connection (S9,
`docs/studio/S9_MCP_CREATIVE.md`, decision of 2026-11-22). Every other workspace gets 0191/0192's answers.

- **Who.** `oauth_creative_operator_org(org)` is `credits_exempt(org)`, which is exactly `org = default_org_id()` (0020), under a name
  that says what is asked. Not callable by any API role.
- **The judgement.** `oauth_creative_org_model_state(org, capability, model)`, shared by the list, the quote and the create:
  - a ByteDance / BytePlus model (`oauth_creative_bytedance`: id `seedance` / `seedream`, provider `bytedance` / `byteplus`, adapter
    `video.seedance*` / `image.seedream*`, or the vendor's model id) is `not_offered` for every workspace, the operator's included:
    BytePlus's service terms §4.2.3 forbid re-integrating its video API into an AI content-creation tool (`docs/FILM_STUDIO.md`);
    ByteDance models stay hidden on every surface, the web Studio included, until a terms review says otherwise (BytePlus service
    terms §4.2.3);
  - otherwise 0191's `oauth_creative_model_state(capability, model)`, called unchanged (its body is guarded, not replaced);
  - only in the operator's workspace, where that answer is `not_offered`: 0191's gates again without the two third-party ones
    (`spec.mcp_oauth_exposure` and the `mcp` surface). Still required: one of the API's capabilities (never captions), no
    `blocked_countries`, no rights acknowledgement (`acknowledgement_required`), the owner's switch (`model_temporarily_off`), and on
    sale in the Studio (`sellable_models(cap, 'web')`). That is `ok_operator`.
- **The list.** The operator's workspace lists from `sellable_models(cap, 'web')`; every model carries `operator_only` (true only for a
  model reached by the operator route, with `availability_note` "Operator workspace only (first-party use)."). No price, no terms
  notes, as before.
- **The record.** `exposure text not null default 'mcp' check (exposure in ('mcp', 'operator'))` on `oauth_creative_quotes` and
  `oauth_creative_jobs` (additive; every existing row is `mcp`). The quote stores it (an operator quote also answers
  `operator_only: true`); create asks the judgement again and refuses a quote whose route no longer holds (409
  `quote_exposure_changed`, nothing held); the job row and the `creative.generate` audit row record it. Create still runs exactly the
  quoted capability, model, params and credits.
- **Replaces** `oauth_creative_models` (0192's, `beafb530…` → `3c19fec2…`), `oauth_creative_quote` (0192's, `e3340606…` →
  `13c96006…`) and `oauth_creative_create` (0191's, `527ce668…` → `86e36ace…`), each with marked hunks, grants unchanged (anon only).
  Guards `oauth_creative_model_state` at 0191's `45811a3b…`. Ends with `notify pgrst`.
- **Registry.** `seedance-1.5-pro` becomes `api_exposure: web_only` in `schemas/model_registry.json` (the registry sync applies it;
  the migration writes no model data), and `modules/model_registry.py` refuses any ByteDance model that is not `web_only` or has
  `mcp_oauth_exposure`.
- **Without it.** Everything works as under 0192; the operator's assistant sees only the models switched on for assistants.
- **Replay.** `create or replace` plus `if not exists`: a replay changes nothing. Replaying 0191 or 0192 over it is refused by 0192's
  guard (or, for 0191, silently restores 0191's create): apply this file's rollback first, re-run, then 0219 again.
- **Number.** 0219, assigned by the S9 lead. Apply order 0208 -> 0218 -> 0219 -> 0224. Needs 0191, 0192 and 0218 (its guard reads
  0218's `prompt_too_long` in `creative_price`); replaces nothing 0208 or 0218 replaces.
- **Undo.** `docs/sql/rollback_0219_oauth_creative_operator_models.sql` (owner-applied): refuses a door that is not 0219's, puts
  0192's two and 0191's create back verbatim, drops the three helpers, keeps the exposure columns (the record). An open operator
  quote is then refused at create by 0191's judgement.
- **Tests.** `tests/test_oauth_creative_operator_models_migration.py`, `tests/test_no_bytedance_assistant.py`,
  `tests/security/test_sec_oauth_creative_operator.py` (a real PostgreSQL), `command-center/tests/mcp-oauth-creative.test.ts`.

## Owner model terms acceptance (0227)

0227 (`0227_owner_model_terms_acceptance.sql`) adds an owner-only approval for a model's exact vendor terms gate.
Applying it leaves existing model rows untouched. Owners confirm the model ID and use the existing availability control
to offer a model after approval. The probe and pricing requirements still apply. ByteDance terms cannot be approved.

The registry preserves approvals for matching gates. A changed gate on a model with an earlier approval hides the model
if it is on sale. Revoking an approval hides it if it is on sale and restores the recorded gate when there is no newer gate.
The audit allow-list adds `model.terms_accept` and `model.terms_revoke`.

Apply as one transaction after 0018 (platform role), 0035 (registry), 0107 (operator MFA) and 0145 (audit allow-list).
The owner-applied rollback is `docs/sql/rollback_0227_owner_model_terms_acceptance.sql`.
## One storyboard plan per film, its turns reserved when it begins (0232, provisional)

0232 (`0232_ai_chat_film_plan_leases.sql`) closes Breach BR-FILM-01/02/03 on #953. 0211's lease is per conversation, so two
conversations planning one film (one person's racing presses, two editors, the chat's draft and the film editor's button) both
ran, and the up-front cap check was a read that reserved nothing, so two plans at the cap both started and the second stopped
halfway with its turns spent. Its fix round closes Breach BR-LEASE-01/02/03 on 0232 itself (Sentinel's list).

- **`ai_chat_film_plan_leases`**: one row per film (which conversation and 0211 attempt plans it, `reserved` 1 to 15, `taken`,
  `released`, running | failed | done, the same `expires_at` as 0211's lease). RLS on, an author-only SELECT policy as a second
  wall, no grant to any API role. A partial unique index keeps one running film plan per conversation; full indexes on
  `session_id` and `org_id` (the cascading keys); the end state asserts its columns and indexes.
- **`ai_chat_film_plan_begin(session, film, at_most)`** (new, `authenticated`): called by both routes right after 0211's
  `ai_chat_plan_begin` and before the first turn. The caller is the conversation's author, an editor with a seat
  (`is_org_spender`, else `not_a_member`); the film of the conversation's own workspace (any channel: save_film may move it; else
  `film_not_found`) and one a plan could write into (editable, not archived, no scene; else `film_not_plannable`, NS409); 0211's
  lease running (else `plan_not_current`). Another running plan of the film: `plan_running` (detail: its end). The same attempt
  asking again gets the reservation it holds. `at_most` is bounded by the film: `ai_chat_film_plan_max_turns(target_seconds)` =
  `least(15, 1 + 2 x ceil(t / 24))` (60 s 7, 90 s 9, 180 s and longer 15); above it `plan_too_long` (NS409, "at most N turns for
  this film": the length changed while the plan was set up; the routes answer 409 `plan_too_long` with "check again"), never cut.
  Then, under the workspace's advisory lock (`ai_chat_reserve_turn`'s) and last the person's, on CHARGED numbers in a turn's
  order: `chat_plan_required`, `chat_daily_cap` (used=N limit=M), and when short of `at_most`: `chat_reserved` (used=N reserved=R
  limit=M until=T scope=workspace|trial|person) if it would fit once the other holds end, else `plan_over_cap` (left=N needed=M
  scope=workspace|trial|person). Nothing is written by a refusal. The platform's global limit is not reserved.
- **A new function, not a new argument on `ai_chat_plan_begin`**: a new argument is a new signature (two PostgREST overloads, or
  the old one dropped under a running app). Riding on 0211's attempt lets 0211's own `plan_end` close both with one added
  statement.
- **"Used" means charged.** `ai_chat_used` and `ai_chat_trial_left` keep 0199's bodies. What running plans hold is
  `ai_chat_reserved(org)` (internal; a lease counts only while running, unexpired, with something left, and while its author is
  still an editor or above of the workspace, or the workspace is the exempt one, where every running lease counts), with
  `ai_chat_reserved_until(org)`, `ai_chat_reserved_by(user)` and `ai_chat_reserved_by_until(user)`.
- **Three bodies replaced** (md5 guard: the earlier body or 0232's own; a body 0226 replaces is refused with "apply 0226 first",
  anything else as "an unknown body ... changed by hand? compare with 0226 before applying"):
  `ai_chat_reserve_turn` e105fa93… (0226) -> 3a54f4b6… (a turn of a conversation whose film plan runs is taken out of its
  reservation before the caps are read, so it is counted once; a turn that finds the rest held is `chat_reserved`; the person's
  limit, held only by their own storyboard, is `chat_reserved` scope=person with `ai_chat_reserved_by_until`, and charged at it
  stays `chat_daily_cap`; the answer adds `reserved`), `ai_chat_plan_end` 4df6a1c4… (0226) -> 71c2feb9… (the
  film lease of the attempt ends with it; `released` = what was not taken), `ai_chat_quota` 7c17f974… (0199) -> 09b69b04… (adds
  `reserved` and `reserved_until`; `used` stays charged). Relied on unchanged and guarded: `ai_chat_plan_session` 75c67929…,
  `ai_chat_plan_begin` 2002d73e… (0226), `ai_chat_plan_state` c2aede96… (0211).
- **Release.** At `plan_end`, done or failed. At expiry, at once: an expired lease is not counted, so a crashed plan's unused
  turns come back without anything being run; the next film begin in the workspace sweeps it (failed / expired, `released`) and
  closes its own pending calls as `vendor_error` with unknown tokens (0211's rule: the vendor may have been paid, they stay counted).
- **Locks**, in one order everywhere: the workspace's advisory lock, the conversation's row, 0211's lease, the film lease, calls
  (another transaction's lease or call SKIP LOCKED), and the person's advisory lock last. `ai_chat_reserve_turn` now locks the
  conversation's row right after the workspace's lock, because `plan_end` takes the conversation and then the film lease.
- **Known, not closed** (0232's header, docs/studio/NIGHTSHIFT_AI.md): a forgiven plan turn goes to the workspace's pool (F); the
  chat's stored-storyboard save takes no film lease (G); an expired lease skipped by the SKIP LOCKED sweep and then overwritten
  keeps its pending calls pending (I); a person's holds across films are bounded only by their own daily limit.
- **The app** degrades honestly: before 0232 the function is missing (PGRST202 / 42883) and both routes plan as with #953 (the
  per-person yield, the read-only cap check), the film route's answer claims no `reserved`, and `ai_chat_quota` has no `reserved`
  (read as none held). The prechecks subtract `reserved` from what is left. The panel shows the held part in the meter, says
  `chat_reserved` with its time (Retry, no plans link), and `plan_over_cap` on the trial with a plan as its remedy (en / ru / uz,
  never "24 hours" for a hold). `film_not_plannable` reads as `film_not_editable`.
- **No backslash** in the file or its rollback: `ai_chat_reserve_turn`'s two `E''` lists go through EXECUTE with a token, as in
  0226; the fold is `regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')`.
- **Publishing and privacy**: untouched (CLAUDE.md rule 2). A lease spends no credit, starts and publishes nothing.
- **Replay.** The file replays onto itself. Re-running 0199 or 0211 applies silently and puts the older bodies back (apply 0226
  and then 0232 again after). Re-running 0226 fails loudly (its guard refuses 0232's `ai_chat_reserve_turn` and `ai_chat_plan_end`):
  take 0232 out with its rollback first, then 0226, then 0232. The lab's `take_off_0226` takes 0232 off first and `put_back_0226`
  puts it back (`tests/security/test_sec_film_lease_0232.py`).
- **Requires** 0166 (films, `film_is_editable`, `film_scenes`), 0199, 0211, 0215 (`is_org_spender`) and 0226.
- **Undo.** `docs/sql/rollback_0232_ai_chat_film_plan_leases.sql` (owner-applied): the three earlier bodies back verbatim with
  their grants; the new function, the five helpers and the table dropped (which plans held which film; it references films, so a
  kept one would stop 0166's rollback, and nothing else depends on it). Plans running at that moment lose their lease and
  reservation at once. Turns, calls and conversations are 0199's and stay.

## Only a member spends a workspace's credits, on every path (0226, provisional)

0226 (`0226_org_spender_everywhere.sql`) applies the owner's decision of 22 Nov, which 0215 applied to the film paths, to every other
path that spends a workspace's credits. 0043's `accessible_org_ids` makes a platform owner or admin an admin of every organization;
that stays read-only support access. Spending takes a seat in `org_members` (0215's `is_org_spender(org, role)`); in the exempt
organization, whose credits are the platform's own, a platform owner or admin may, as before. A read-only check before this file
found no non-member staff activity on any of these paths in production.

- **Twenty-eight bodies, one marked hunk each, nothing else changed** (md5 guard: the earlier body or 0226's own). Sixteen spend paths
  ask `is_org_spender` right after their own who-may-call check, with the role they already asked of a member, and refuse
  `not_a_member` (NS400; `api_err` 403 for the API and connected apps) before anything is counted, priced, held or written:
  `reserve_credits` (admin; the platform's own caller is still trusted), `create_creative_job` (any member), `start_workflow_run`
  and `advance_workflow_run` (editor), `approve_storyboard`, `request_scene_regenerate`, `request_repurpose`,
  `start_series_episode` (admin), the paid four-argument `request_editor_export`, `request_brand_scan`, `request_character_swap`,
  `request_download` (editor; its exempt organization is not asked, as it has no platform-admin rule there),
  `render_jobs_payment_guard` (a signed-in browser's row, admin), `create_api_key` (admin; `create_scoped_api_key` calls it first),
  and at use time `api_begin` (the key's maker) and `oauth_ctx` (the connected app's person), both before the request is counted.
- **Row locks.** Two paths take a row lock first, to ask who may call: `approve_storyboard` (`storyboard_lock_for_runner`'s FOR
  UPDATE on the storyboard) and the paid `request_editor_export` (0054's FOR UPDATE on the project). The refusal is an exception,
  so it aborts the transaction: the lock goes with it and nothing persists.
- **The API doors** (`api_begin`, `oauth_ctx`) ask `is_org_spender` first, so a seated member pays one index probe and passes;
  `is_org_member` is asked only to tell a refusal from the old one. The check sits in its own `begin … exception when others`
  block (an unexpected error answers `internal_error` 500, like the block after it, never a raw SQL error), before the rate
  counter.
- **The confirmer** (Breach 0226-1). `workflow_confirmer_may_spend` (0074), which a workflow's later step asks of the member who
  pressed Run now, answered yes from the platform role in every organization: a platform admin with only a viewer seat kept spending
  on later steps. Its non-exempt branch now asks only for a seat of editor or above (0074's platform arm and its dead
  `p_org = default_org_id()` arm go); the exempt branch keeps its platform owner or admin arm. Such a step stops with
  `confirmation_revoked` and holds nothing.
- **The owner's five** (27 Nov). `ai_chat_start` and `ai_chat_reserve_turn` (Nightshift AI: the workspace's trial and daily cap)
  ask `is_org_spender(org, 'editor')` before the cap or the trial is read or counted; `set_api_key_access`, `set_api_key_limit`
  and `api_activate` ask `is_org_spender(org, 'admin')` before anything is written. A platform owner or admin without a seat no
  longer chats on a customer's trial, widens a key or accepts the API terms. The chat route and the Developer console name the
  refusal (en / ru / uz, `tests/not-a-member-chat-api.test.ts`). `api_set_monthly_limit` (the workspace's own API limit) was not in
  the owner's list and is unchanged.
- **Round three** (owner and Atlas, 27 Nov). Nightshift AI's plan step (0211): `ai_chat_plan_session` (the helper both plan calls
  open with, after its row lock on the conversation), `ai_chat_plan_begin` and `ai_chat_plan_end` ask `is_org_spender(org,
  'editor')`: a refused call writes no lease and closes no call. `ai_chat_plan_state` is a stable read that moves no counter:
  unchanged. `api_set_monthly_limit` (the workspace's API limit) and `oauth_decide_authorization` (a connected app's consent, the
  counterpart of `create_api_key`; it answers `{ok: false, error: not_a_member}`, its own refusal shape, after taking the pending
  request as every answer does) ask `is_org_spender(org, 'admin')`. Platform staff may restrict, never widen: `cancel_workflow_run`
  stays open to them and now writes its `workflow.cancel` audit row (the actor, the run's organization) in the database for every
  caller (the route no longer writes a second one); `revoke_api_key` already recorded `revoked_by` and its `api_key.revoke` row
  and is unchanged.
- **No backslash** in the file or its rollback (an apply tool can rewrite escape sequences): the md5 fold is
  `regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')`, which the lab compares with the `\s+` shorthand on every body. The two
  earlier bodies that hold a backslash, at three sites (`request_brand_scan`'s position test, `ai_chat_reserve_turn`'s two `E''`
  character lists), are written as an EXECUTE whose backslashes are a token that `replace()` turns back into `chr(92)`: each source, and its md5, is
  the earlier text plus the hunk.
- **Refused as before**: a member of another organization, a viewer where an editor is asked, a key whose maker is no admin at all
  (`key_owner_not_admin`), a connection whose person lost access (`workspace_access_lost`). The new check never answers first.
- **Covered without a body of their own**: every API endpoint (through `api_begin`) and MCP tool (through `oauth_ctx`);
  `request_reply_draft` already asks `inbox_real_member`. Free paths (the free editor exports, `request_series_plan`) and every
  quote are not asked.
- **Accepted, not changed** (DB review): a `not_a_member` answer of `api_begin` / `oauth_ctx` is not logged through `api_finish`
  (L4: the request context is not built yet, as for `api_not_activated`), and the review's I1, both left as they are.
- **The app** reads `not_a_member` as its own word (403) in each path's map, with en / ru / uz copy (`tests/not-a-member.test.ts`):
  the run's hold, downloads, storyboard approval, scene repair, repurpose, series start, paid export, brand scan, character swap,
  generations and workflows, the Developer console's key creation, the API spec and the connected assistant's sentence.
- **Publishing and privacy**: untouched (CLAUDE.md rule 2). No browser path gains anything; each may only refuse more.
- **Replay.** The file replays onto itself. Any earlier file that defines one of these twenty-eight functions restores its older body
  when it is re-run, unless it carries an md5 guard that refuses a body it was not written on. Measured on the lab with 0226 applied
  (`tests/security/test_sec_org_spender_0226.py` pins both lists): re-running 0120, 0122, 0129, 0132, 0133, 0136, 0137, 0147, 0174
  or 0192 fails loudly (take 0226, and whatever else sits on that file, out first), and so does 0020 on a database that holds
  ledger rows of a later kind; re-running 0030, 0031, 0036, 0040, 0041, 0042, 0057, 0060, 0062, 0070, 0073, 0074, 0075, 0076, 0080,
  0085, 0093, 0094, 0111, 0199 or 0211 applies silently and puts an older body back (apply 0226 again after).
- **Requires** 0215 (`is_org_spender`) and the files above.
- **Undo.** `docs/sql/rollback_0226_org_spender_everywhere.sql` (owner-applied): the twenty-eight earlier bodies back, verbatim, with
  their grants. It adds nothing else, so nothing else is undone.

## Dated credit prices (0224)

0224 (`0224_dated_credit_price.sql`) lets a credit price change at an exact moment, so our price rises when a vendor's does, not
when someone remembers (owner decision D7, 2026-11-22). By itself it changes no quote: the table starts empty and no price is
inserted. Prices are the owner's. Apply order: 0208, then 0218, then 0224.

- **`credit_price_schedule`** (unit, credits_per_unit, effective_at, reason, created_by, created_at). Append-only: update, delete
  and truncate are refused by trigger, so a mistake is corrected by a new row (the same `effective_at`: the later row wins).
  `credits_per_unit > 0`, never NaN or Infinity, and never below a tenth of the rate in force (a slipped decimal point: 0.0000004
  for 0.4 would quote 0 credits; a cut that deep is a list-price decision, made before scheduling). `created_by` / `created_at`
  are stamped by the database. RLS on, no policy, no privilege for anon,
  authenticated or service_role: written in the SQL editor only. A row is accepted only for a model's credit unit (or a variant of
  it) that already has a `credit_prices` row. Refused, each with the reason:
  - any other unit (job_minimum, video_minute, downloads, reply_draft …), because nothing reads a dated price for it;
  - the **base** unit of a model sold by variant (`pricing.variants.by` quality, image_size, upscale_target, audio or
    resolution_audio, or resolution on a model that pins a `default_resolution`: the same test `creative_price` uses). Such a model
    is quoted at `<credit_unit>_<variant>`, so a dated base row would change no quote. Schedule each variant unit instead.
- **`credits_per_unit_now(unit)`**: the latest row with `effective_at <= now()`, else `credit_prices.credits_per_unit`, else null
  (never 0). No API role may call it.
- **`credit_prices_dated_guard`** (BEFORE INSERT OR UPDATE on `credit_prices`): once a unit has a dated row, in force or pending, a
  change of its `credits_per_unit` is refused NS428 `dated_price_scheduled`: "add a credit_price_schedule row (effective_at =
  now()) instead of editing the list price". A margin or note edit is allowed. Deleting the list row is allowed (an admin may take
  a model off sale; it is then unpriced, never cheaper), and the row comes back only at the rate it had when it was deleted (the
  unit's newest `credit_price_history` row, which the delete writes): the Credits page's restore does exactly that. A delete and an
  insert at another rate, in one statement or two, are refused. The Credits
  page shows that refusal in the owner's language (`dated_price_scheduled` in `lib/i18n/owner-rpc`), through the server route and
  the direct editor both.
- **`creative_price`**: 0218's body plus one line, `rate.credits_per_unit := public.credits_per_unit_now(rate.unit);`, right after
  it reads the `credit_prices` row. The margin, the job minimum and every refusal are unchanged. md5 guard: 0218's
  `59c5c289009a874af043c534b29934ee` → `ea2b58e88fe34ae18b261e5a0fbef435`, the same body 0218's own 0224 branch writes.
  A job held before `effective_at` keeps its hold.
- Lab: `tests/security/test_sec_dated_price_0224.py`; pins: `tests/test_dated_credit_price_migration.py`; registry check:
  `tests/test_dated_vendor_prices.py`. Rollback: `docs/sql/rollback_0224_dated_credit_price.sql`. It puts 0218's `creative_price`
  back and drops the reader and the list guard. The table and its rows are kept, and they change no quote afterwards. After an
  `effective_at` has passed, set `credit_prices` to the rate in force right after rolling back (the guard is gone by then).
  Applying 0224 again later never lowers a price by itself. While 0224 was off nothing read the schedule (and the tenth rule, which
  asks 0224's reader, was not asked), so before it is on again:
  - a unit whose dated row in force differs from its list rate (the list moved while 0224 was off) gets a dated row at the list
    rate, effective at once, with a NOTICE. If that list rate is below a tenth of the dated one, the file stops and says so: check
    the list price, or, if it is meant, insert that dated row yourself (accepted while 0224 is off), then apply again;
  - a pending row below a tenth of the rate it would replace (a slipped decimal point) is kept at the replaced rate by a row at the
    same moment, with a NOTICE; schedule a deliberate cut again once 0224 is on;
  - a pending row below the list rate as it is then is kept and named in a NOTICE: read it before its moment.
- **No backslash in either file.** The live apply path (Supabase MCP `apply_migration`) rewrote backslash escapes in SQL text when
  0218 went live. The md5 folds use `[[:space:]]+` (the same class as the backslash-s form in Postgres' regular expressions; the lab
  checks both give one md5 on every function), and `creative_price` (0218's prompt regexes carry backslashes) is built as text with
  each backslash written `@@0224_BACKSLASH@@`, turned back by `replace(..., chr(92))` and executed. The end state checks the md5.
- **Not covered** (follow-ups):
  - `credit_rates()` and `sellable_models()` still show the list rate after a dated row is in force: the catalog's per-unit figure
    is the earlier rate while the quote the person confirms, and the hold, are the dated one (a CLAUDE.md #5 display gap). One line
    in each body, in a later migration.
  - A film's takes are paid from the hold `start_film` made for the whole film, and a film may run up to about 20 hours
    (`film_money_limits`: the 20-hour deadline plus its grace). A film started just before a rise on a scheduled unit its takes use
    (an i2v or a voice unit) keeps the earlier rate for every take. D7 (describe) is not a film unit and is unaffected.
  - `created_by` reads `postgres` for a row written in the SQL editor: it says which database role wrote it, not which person. The
    `reason` text is the record of who decided and why.

### D7: gemini-3.6-flash doubles on 2027-01-01

Google's paid tier (aistudio.google.com/docs/pricing, read 2026-11-22), per 1M tokens: input $0.75 → $1.50, output (thinking
included) $3.75 → $7.50. The registry records this as `pricing.changes` on `gemini-3.6-flash`. The Studio's describe tool on that
model is quoted from `model_gemini_3_6_flash_request`, one request per job. The Studio's Nightshift AI chat (0199) runs on the same
model but is not charged per turn (plan daily caps only), so nothing here prices it.

The formula (1 credit = 1 US cent, the convention of `docs/sql/prices_2026_10_01.sql`):

    vendor cost per request (credits) = 100 × (T_in × P_in + T_out × P_out) / 1,000,000
    customer price per request        = max(job_minimum, round_up(credits_per_unit × (1 + margin)))

T_in and T_out are a request's tokens. P_in and P_out are the vendor's prices per 1M tokens. Both P_in and P_out double, so the cost
doubles whatever the token mix (2 = 1.50/0.75 = 7.50/3.75). So **new credits_per_unit = live credits_per_unit × 2**, with the margin
unchanged, keeps price/cost exactly as it is today: if the live rate covers today's cost, the new one covers the new cost. The SQL
below computes the new rate from the live row, pinned to the figure you read, so it does not depend on a number typed into this
document. `tests/test_dated_vendor_prices.py` fails if the factor written here is ever smaller than the largest to/from ratio in the
registry, or if the moment is after the vendor's.

**The moment: 2026-12-31T22:00:00Z, two hours before Google's date.** A creative job's hold lives for two hours
(`creative_jobs.expires_at`, 0036), so a job held just before the vendor's change, and called after it, is already held at the new
price. Google's page names a date, not a time zone (not verified), and early is the safe side: for two hours a describe costs the
customer the new price while the vendor still bills the old one. A workflow that is mid-run when that instant passes is refused
`price_changed` (NS409) on its next step, as on any price change (`create_creative_job` refuses a step priced above the quote the
person confirmed), and is run again at the new price.

Read the live row first. The note on the row written by `docs/sql/prices_corrections_2026_10_01.sql` says its 0.4 was already
sized to the 2027 cost of an estimated 1.5K-input + 200-output request: 100 × (1500 × 1.50 + 200 × 7.50) / 10⁶ = 0.375 credits.
If that is the live row, today's rate already covers the 2027 cost estimate (an estimate: those token counts are not measured), and
doubling keeps today's margin over cost instead of restoring a lost one. D7 says raise it, so the row below doubles the rate.

Step 2 is safe to run twice and never compounds: it schedules from the rate you read in step 1 (type that figure in place of
`<RATE_FROM_STEP_1>`; left as it is, the statement does not run), and only when no row is scheduled for that unit at that moment.
**INSERT 0 1** is the row. **INSERT 0 0** means it is already scheduled, or the live rate is not the one you read: stop, and run
step 1 again. Do not edit `credit_prices` for this unit afterwards: the list guard refuses it (add a dated row instead).

```sql
-- 1. Read first: the live rate and margin, and what one describe is sold at today.
select unit, credits_per_unit, margin, credits_per_unit * (1 + margin) as sold_per_request, note
  from public.credit_prices where unit = 'model_gemini_3_6_flash_request';

-- 2. The dated rise, from the rate read in step 1. INSERT 0 1 = scheduled; INSERT 0 0 = already scheduled, or the live rate is not
--    the one you read: stop and re-read.
insert into public.credit_price_schedule (unit, credits_per_unit, effective_at, reason)
select cp.unit, cp.credits_per_unit * (1.50 / 0.75), '2026-12-31T22:00:00Z',
       'D7: Google doubles gemini-3.6-flash on 2027-01-01 (input $0.75->$1.50, output $3.75->$7.50 per 1M tokens; aistudio.google.com/docs/pricing, read 2026-11-22); 2 h early = the hold lifetime'
  from public.credit_prices cp
 where cp.unit = 'model_gemini_3_6_flash_request'
   and cp.credits_per_unit = <RATE_FROM_STEP_1>
   and not exists (select 1 from public.credit_price_schedule s
                    where s.unit = cp.unit and s.effective_at = '2026-12-31T22:00:00Z');

-- 3. Check: the list rate, the rate in force now (until 2026-12-31T22:00:00Z the same), and what is scheduled.
select s.unit, cp.credits_per_unit as list_rate, public.credits_per_unit_now(s.unit) as rate_now,
       s.credits_per_unit as scheduled_rate, s.effective_at
  from public.credit_price_schedule s join public.credit_prices cp using (unit)
 where s.unit = 'model_gemini_3_6_flash_request';
```

## The country gate reads an allow-list vendor's own list (0230)

0230 (`0230_geo_gate_allow_list.sql`, BR-S6-04 and BR-S6-05 in `docs/security/LEDGER.md`) changes no answer for a model on sale
today (every Google model carries `blocked_countries`, and 0142 keeps every such model off sale). It closes the database half of
BR-S6-03; the web half is PR #951.

- **The finding.** Google's terms are an allow-list, but the registry carried only its complement (`blocked_countries` = every ISO
  code Google does not list), and 0208's `creative_jobs_geo_gate` refused a signed claim only when its code was on that list. A code
  on neither list (EU, AP, ZZ, any two capital letters) started a job on a Google model (BR-S6-04). Breach then found that 0208's
  early return, which asks `blocked_countries` alone whether a model has a country list, ran before the allow-list: a row with
  `available_countries` and no (or an empty) `blocked_countries`, which 0142 lets go on sale, took any code and no claim at all
  (BR-S6-05).
- **Registry.** Every `provider = 'google'` row in `schemas/model_registry.json` carries `available_countries`, Google's own list
  (ISO codes plus XK), equal to `GOOGLE_AVAILABLE_REGIONS` in `command-center/lib/geo/blocked.ts` (`tests/geo-block.test.ts`). The
  schema adds the optional key; `modules/model_registry.py` refuses it without `blocked_countries`, a code on both lists, and a
  Google row with `blocked_countries` but no `available_countries`. The registry sync copies it into `spec` unchanged (no change to
  `sync_rows` or `sync_model_registry`).
- **The gate.** 0208's body with 0230's lines marked. A model is left unasked only when its spec has no deny-list AND no key
  `available_countries` (any value; a JSON null fails closed below). 0208's two refusals stay in order: no claim is
  `country_unverified`, and a code on a non-empty deny-list (or a deny-list that is not an array) is `country_blocked`, asked only of
  a row that has a deny-list. Then a row whose spec carries `available_countries`, or any `provider = 'google'` row with a country
  list, refuses a code not on `available_countries` (or a list that is missing or not an array) as NS400 `country_unverified`, the
  chat gate's word. So a row with an allow-list alone is answered by it. A non-Google deny-list-only model (grounded-image-1.0) and a
  model with no list are unchanged. No model id is written in the SQL.
- **Replaces** `creative_jobs_geo_gate()`: 0208's `1715dc38085e3a98cc21ceba95f85d5f` -> 0230's
  `6a7b6f2b075c4775ee83808932f88bd0`, and checks `geo_claim_country()` is 0208's `6cb8abcd7ab3dff8fb2a4ce33afa58d6`. These are md5s
  of prosrc with `--` comments cut to the end of the line (chr(10) / chr(13)) and then white space folded with `[[:space:]]+`:
  folding alone, as 0208's and 0218's guards do, hashes a line of code and the same line swallowed by the comment above it alike
  (BR-S6-05; those merged guards are not edited). Folded only, as 0208 pins them: gate `71468a6f60d2659cd44199a3c834dc69` ->
  `6d28388da6b6b927b0da500524fe0325`, claim reader `add85b6752c03be6882a59a0ff8017ba`. Refuses any other body, and refuses without
  0208. No backslash in the file. Grants unchanged (no API role); the trigger is not recreated.
- **Owner step: the registry sync** (`python tools/probe_models.py --sync`, which spends nothing) writes `available_countries` into
  each Google row's spec. It may run before or after applying 0230; syncing first avoids a window in which every job on a Google
  model is refused `country_unverified` (that window fails closed, and none is on sale). The file raises a NOTICE while an enabled
  Google row is not yet synced, and its Verify block has a `google_rows_synced` column; both leave out `disabled` rows (removed from
  the registry file), which the sync never rewrites.
- **Replay.** `create or replace` on a guarded body: a replay changes nothing. Replaying 0208 over it puts 0208's body back (0208
  does not guard the gate); apply 0230 again after it (the lab's `put_back_0208` does).
- **Number.** 0230, assigned by the S6 lead. Needs 0208 and 0036. Independent of 0218, 0219, 0224, 0227 and 0228.
- **Undo.** `docs/sql/rollback_0230_geo_gate_allow_list.sql` (owner-applied): refuses a gate that is neither 0230's nor 0208's
  (same fingerprint), puts 0208's body back verbatim and asserts it; keeps `available_countries` in the registry rows (0208's body
  never reads it). BR-S6-04 and BR-S6-05's gate half are then open again.
- **Tests.** `tests/test_geo_gate_allow_list_migration.py`, `tests/security/test_sec_geo_allowlist_0230.py` and
  `tests/security/test_sec_geo_allowlist_0230_breach.py` (a real PostgreSQL; contract `tests/security/sec_geo_allowlist_0230.py`),
  `command-center/tests/geo-block.test.ts`.

## The Agent Builder draft functions serve platform operators only (0234)

0234 (`0234_agent_drafts_operator_only.sql`, BR-S8-01 in `docs/security/LEDGER.md`) is the database half of the owner's decision of
28 Nov that the Agent Builder is operators-only until launch; the web half (the page's `guardOperatorPage`, the four routes'
`requireOperator`) is PR #960. Live on apply: a signed-in person who is not a platform owner or admin can no longer save or delete a
draft through the database. No draft is deleted, and owners still read what they saved (0130's policies are not touched), but a non-operator can no
longer delete a draft saved before 0234.

- **The finding.** Both 0130 functions check only sign-in, so any authenticated non-admin saved and deleted drafts straight through
  PostgREST with the browser key, whatever the web gate said (Breach, in the lab). Revoking EXECUTE from `authenticated` is not the
  fix: both bind to `auth.uid()`, and the operator's own route calls them with the browser key.
- **The change.** Both bodies, 0130's verbatim, with one marked check right after the sign-in check: unless
  `public.is_platform_admin()` (0018; the function the Command Center's `isOperator()` asks) is true, `operator_only` with SQLSTATE
  42501 (0130's code for `not_authenticated`). NULL is no; an error inside the lookup aborts the call. Refusal order:
  `not_authenticated` -> `operator_only` -> 0130's own checks. `draftRpcFailure` answers `operator_only` as 403 `forbidden`.
- **Grants unchanged.** EXECUTE for `authenticated` only, exactly 0130's, stated again and asserted by the end state.
- **Replaces** `save_agent_workflow_draft(uuid, integer, jsonb)`: 0130's `c5175b042a9118080b0d4f12906c202d` -> 0234's
  `a95607774a410e65ccdefb1989557946`; `delete_agent_workflow_draft(uuid)`: 0130's `7b72f3679d8e9de439d753738f8b66bc` -> 0234's
  `5a506ee8e5b1fd93419b2fce831e3093` (0230's fingerprint: `--` comments cut, then white space folded). Folded only, as
  `rollback_0130` pins them: save `7fe9d1359748e6e311f95678843a6b2e` -> `3ec1e1922060eb771bf57be879d5bfb2`, delete
  `ef7540b121198f0b79cde9f8975a5c95` -> `2f7e029a513675feeed6aded38622c63`. Refuses any other body, and refuses without 0130 or
  0018's `is_platform_admin()`. No backslash in the file.
- **Replay.** The guard accepts 0234's own bodies: a second run writes the same bodies. Replaying 0130 is not possible (it is not
  idempotent: it stops at its first CREATE TABLE).
- **`rollback_0130` now refuses** (its guard pins 0130's bodies): apply `rollback_0234` first. The lab's `take_off_0234` /
  `put_back_0234` (`tests/security/sec_db.py`) do that around the 0130 rollback test.
- **Number.** 0234, assigned by Atlas (0233 is taken). Needs 0130 and 0018. Independent of 0230.
- **Undo.** `docs/sql/rollback_0234_agent_drafts_operator_only.sql` (owner-applied): refuses a body that is neither 0234's nor
  0130's, puts 0130's bodies back verbatim and asserts them and the grants. BR-S8-01 is then open again (the routes still refuse
  non-operators).
- **Tests.** `tests/test_agent_drafts_operator_only_migration.py`, `tests/security/test_sec_agent_drafts_operator_only_0234.py` (a
  real PostgreSQL), `tests/security/test_sec_agent_workflow_drafts.py` (0130's guards, each caller made a platform admin for its
  rolled-back transaction), `command-center/tests/agent-builder-operator-gate.test.tsx`, `agent-drafts-route.test.ts` and
  `security-agent-builder-gate-breach.test.tsx`.

## Only a member spends a workspace's credits, on every path (0226, provisional)

0226 (`0226_org_spender_everywhere.sql`) applies the owner's decision of 22 Nov, which 0215 applied to the film paths, to every other
path that spends a workspace's credits. 0043's `accessible_org_ids` makes a platform owner or admin an admin of every organization;
that stays read-only support access. Spending takes a seat in `org_members` (0215's `is_org_spender(org, role)`); in the exempt
organization, whose credits are the platform's own, a platform owner or admin may, as before. A read-only check before this file
found no non-member staff activity on any of these paths in production.

- **Twenty-eight bodies, one marked hunk each, nothing else changed** (md5 guard: the earlier body or 0226's own). Sixteen spend paths
  ask `is_org_spender` right after their own who-may-call check, with the role they already asked of a member, and refuse
  `not_a_member` (NS400; `api_err` 403 for the API and connected apps) before anything is counted, priced, held or written:
  `reserve_credits` (admin; the platform's own caller is still trusted), `create_creative_job` (any member), `start_workflow_run`
  and `advance_workflow_run` (editor), `approve_storyboard`, `request_scene_regenerate`, `request_repurpose`,
  `start_series_episode` (admin), the paid four-argument `request_editor_export`, `request_brand_scan`, `request_character_swap`,
  `request_download` (editor; its exempt organization is not asked, as it has no platform-admin rule there),
  `render_jobs_payment_guard` (a signed-in browser's row, admin), `create_api_key` (admin; `create_scoped_api_key` calls it first),
  and at use time `api_begin` (the key's maker) and `oauth_ctx` (the connected app's person), both before the request is counted.
- **Row locks.** Two paths take a row lock first, to ask who may call: `approve_storyboard` (`storyboard_lock_for_runner`'s FOR
  UPDATE on the storyboard) and the paid `request_editor_export` (0054's FOR UPDATE on the project). The refusal is an exception,
  so it aborts the transaction: the lock goes with it and nothing persists.
- **The API doors** (`api_begin`, `oauth_ctx`) ask `is_org_spender` first, so a seated member pays one index probe and passes;
  `is_org_member` is asked only to tell a refusal from the old one. The check sits in its own `begin … exception when others`
  block (an unexpected error answers `internal_error` 500, like the block after it, never a raw SQL error), before the rate
  counter.
- **The confirmer** (Breach 0226-1). `workflow_confirmer_may_spend` (0074), which a workflow's later step asks of the member who
  pressed Run now, answered yes from the platform role in every organization: a platform admin with only a viewer seat kept spending
  on later steps. Its non-exempt branch now asks only for a seat of editor or above (0074's platform arm and its dead
  `p_org = default_org_id()` arm go); the exempt branch keeps its platform owner or admin arm. Such a step stops with
  `confirmation_revoked` and holds nothing.
- **The owner's five** (27 Nov). `ai_chat_start` and `ai_chat_reserve_turn` (Nightshift AI: the workspace's trial and daily cap)
  ask `is_org_spender(org, 'editor')` before the cap or the trial is read or counted; `set_api_key_access`, `set_api_key_limit`
  and `api_activate` ask `is_org_spender(org, 'admin')` before anything is written. A platform owner or admin without a seat no
  longer chats on a customer's trial, widens a key or accepts the API terms. The chat route and the Developer console name the
  refusal (en / ru / uz, `tests/not-a-member-chat-api.test.ts`). `api_set_monthly_limit` (the workspace's own API limit) was not in
  the owner's list and is unchanged.
- **Round three** (owner and Atlas, 27 Nov). Nightshift AI's plan step (0211): `ai_chat_plan_session` (the helper both plan calls
  open with, after its row lock on the conversation), `ai_chat_plan_begin` and `ai_chat_plan_end` ask `is_org_spender(org,
  'editor')`: a refused call writes no lease and closes no call. `ai_chat_plan_state` is a stable read that moves no counter:
  unchanged. `api_set_monthly_limit` (the workspace's API limit) and `oauth_decide_authorization` (a connected app's consent, the
  counterpart of `create_api_key`; it answers `{ok: false, error: not_a_member}`, its own refusal shape, after taking the pending
  request as every answer does) ask `is_org_spender(org, 'admin')`. Platform staff may restrict, never widen: `cancel_workflow_run`
  stays open to them and now writes its `workflow.cancel` audit row (the actor, the run's organization) in the database for every
  caller (the route no longer writes a second one); `revoke_api_key` already recorded `revoked_by` and its `api_key.revoke` row
  and is unchanged.
- **No backslash** in the file or its rollback (an apply tool can rewrite escape sequences): the md5 fold is
  `regexp_replace(p.prosrc, '[[:space:]]+', ' ', 'g')`, which the lab compares with the `\s+` shorthand on every body. The two
  earlier bodies that hold a backslash, at three sites (`request_brand_scan`'s position test, `ai_chat_reserve_turn`'s two `E''`
  character lists), are written as an EXECUTE whose backslashes are a token that `replace()` turns back into `chr(92)`: each source, and its md5, is
  the earlier text plus the hunk.
- **Refused as before**: a member of another organization, a viewer where an editor is asked, a key whose maker is no admin at all
  (`key_owner_not_admin`), a connection whose person lost access (`workspace_access_lost`). The new check never answers first.
- **Covered without a body of their own**: every API endpoint (through `api_begin`) and MCP tool (through `oauth_ctx`);
  `request_reply_draft` already asks `inbox_real_member`. Free paths (the free editor exports, `request_series_plan`) and every
  quote are not asked.
- **Accepted, not changed** (DB review): a `not_a_member` answer of `api_begin` / `oauth_ctx` is not logged through `api_finish`
  (L4: the request context is not built yet, as for `api_not_activated`), and the review's I1, both left as they are.
- **The app** reads `not_a_member` as its own word (403) in each path's map, with en / ru / uz copy (`tests/not-a-member.test.ts`):
  the run's hold, downloads, storyboard approval, scene repair, repurpose, series start, paid export, brand scan, character swap,
  generations and workflows, the Developer console's key creation, the API spec and the connected assistant's sentence.
- **Publishing and privacy**: untouched (CLAUDE.md rule 2). No browser path gains anything; each may only refuse more.
- **Replay.** The file replays onto itself. Any earlier file that defines one of these twenty-eight functions restores its older body
  when it is re-run, unless it carries an md5 guard that refuses a body it was not written on. Measured on the lab with 0226 applied
  (`tests/security/test_sec_org_spender_0226.py` pins both lists): re-running 0120, 0122, 0129, 0132, 0133, 0136, 0137, 0147, 0174
  or 0192 fails loudly (take 0226, and whatever else sits on that file, out first), and so does 0020 on a database that holds
  ledger rows of a later kind; re-running 0030, 0031, 0036, 0040, 0041, 0042, 0057, 0060, 0062, 0070, 0073, 0074, 0075, 0076, 0080,
  0085, 0093, 0094, 0111, 0199 or 0211 applies silently and puts an older body back (apply 0226 again after).
- **Requires** 0215 (`is_org_spender`) and the files above.
- **Undo.** `docs/sql/rollback_0226_org_spender_everywhere.sql` (owner-applied): the twenty-eight earlier bodies back, verbatim, with
  their grants. It adds nothing else, so nothing else is undone.

## Stopping something is recorded, and a workflow run is stopped only by its own rule (0231, provisional)

0231 (`0231_cancel_audit.sql`) closes Breach 0226-R3-1 (BR-0226-31, medium, pre-existing since 0073/0198), 0226-R3-2
(BR-0226-32, low), both found attacking 0226's "the database records who stopped a run", and 0231-R4-1 (BR-0226-33, medium,
pre-existing since 0073) and 0231-R4-2 (BR-0226-34, low), found attacking 0231 itself (`docs/security/LEDGER.md`). Four bodies
are replaced, each with marked 0231 hunks, and one policy is added.

- **`cancel_creative_job`** (0198's body). A job that is a workflow run's step asks an editor of the organization,
  the rule `cancel_workflow_run` uses: before 0231 any seat (a viewer's) cancelled it, and the run ended at its next advance. Platform
  staff pass it, as they pass `cancel_workflow_run`'s (they may restrict a customer's run, never widen it). Any other job keeps
  0036's rule: a viewer still cancels an ordinary job. The refusal (`forbidden`, 42501) comes before the account lock, the job's row
  lock or anything written.
- **The record.** Every cancel that happened writes a `creative.cancel` row in `app_audit_log`: the signed-in person (the stamp
  trigger writes the confirmed e-mail), the job and its organization. A job that had already ended answers as before and writes
  nothing. `cancel_workflow_run` calls it for the run's running step, so stopping a run writes both rows, by the same person. The
  creative job route no longer writes its own row (it had no channel, so 0087's policy refused it for every customer).
- **`cancel_workflow_run`** (0226's body). Its `workflow.cancel` row is written only when the run was running: a call on a run that
  had already ended answers as before and writes nothing (before, each repeat added a row for a stop that never happened).
- **A workflow step's key is the run's.** Step N's job is made under `wf:<run>:<N>`, and a key is unique per organization, so a viewer
  could take a later step's key first and fail the step (`idempotency_conflict`), ending the run. `create_creative_job` (0226's body)
  now refuses any key beginning `wf:` with NS400 `invalid_idempotency_key` (the detail says to choose another key), unless it is the
  exact key `workflow_advance_locked` (0192's body) names in the transaction-local setting `nightshift.workflow_step_key` right
  before its call and clears right after. A browser cannot set that setting: `set_config` is pg_catalog's, which PostgREST does not
  expose, and every function a browser may call that uses it names a fixed setting. The API and connected apps derive their own
  keys (`api-...`, `oa-...`), so their callers' keys never reach the refusal. A key such as `wf-...` or `WF:...` is unaffected.
- **No browser-written cancel row.** A restrictive insert policy, `app_audit_log_no_cancel_rows`, refuses `workflow.cancel` and
  `creative.cancel` to a browser's own insert. The two functions write as the table's owner, which row security does not ask (the
  table does not force it), so their rows land; every other action keeps 0087's rule. The actions stay on 0087's list, because
  `app_audit_log_stamp` checks it for the definer's insert too, and the file refuses to apply when either is missing from it (a
  later drop would make every cancel fail, swallowed inside `cancel_workflow_run`). No other app code writes either action.
- **Requires** 0226 (its `create_creative_job` and `cancel_workflow_run`; the guard asks for their md5s), 0192
  (`workflow_advance_locked`), 0198 (`cancel_creative_job`), 0087.
- **Bodies** (md5, whitespace runs read as one space; earlier -> 0231): `cancel_creative_job` 2720d62c17ae26bce439a28280964575 (0198)
  -> c210f8e4684e154d40f7029b5c94b893; `create_creative_job` ab939bb64ef626e30c1438c6030d8801 (0226) ->
  88c83aa87050731c96ce8a0a5bb28b0a; `workflow_advance_locked` 553dd9f65b62541fd3653ed55288ae46 (0192) ->
  37fda6dc6caf182483f10314d166579c; `cancel_workflow_run` 427ead0896b4881c0739b944997c6b50 (0226) -> c09c0dbdd8207bab0fc6d3175276fbf2.
- **Replay** (measured). The file replays onto itself. Re-running 0036, 0060, 0070, 0073, 0074, 0075 or 0083 after it silently puts
  an older body back (apply 0231 again after); re-running 0174, 0192, 0198 or 0226 fails loudly and changes nothing. Their rollbacks
  refuse while 0231 is on (`sec_db.take_off_0226` takes 0231 off first).
- **Undo.** `docs/sql/rollback_0231_cancel_audit.sql` (owner-applied): the four earlier bodies back, verbatim, and the policy
  dropped. The rows written stay: they are the record of who cancelled.
- **Lab.** `tests/security/test_sec_cancel_audit_0231.py` (Breach's round-3 and round-4 pins, the four callers, the reserved key
  namespace, the migration's guard, replay and rollback, sec_db's chain).

## The database knows `music`, and a model priced per request is quoted for one request (0228)

0228 (`0228_music_per_request_price.sql`, stream S6) is **live on apply**. It writes no row and grants nothing, and it puts nothing
on sale.

- **What it changes.**
  - `music` is added to 0100's `model_registry_capabilities_check` and `model_probe_runs_capability_check`. That is the only value
    added.
  - `creative_params_problem` is 0218's body plus one hunk: music may come without `duration_s`. A duration that is given is still
    held to 1..60.
  - `creative_price` is 0224's body plus one hunk, right after the quantity is read, for **music only**:
    - a music model whose `spec.pricing.unit` is `request` is quoted for a quantity of 1;
    - **hunk 3**: a music quote with no duration on any other music model is refused with the word `invalid_params` and the detail
      "<model> is sold by the second: duration_s (a whole number of seconds from 1 to 60) is required". The Studio shows the
      `invalid_params` copy in en/ru/uz (`lib/i18n/{en,ru,uz}.ts`, the quote refusal reasons); the API and MCP pass the detail.
  - Every other capability is quoted exactly as 0224 quotes it. BR-0228-01/02: a first build applied the quantity of 1 to every
    per-request model, before the longest-input checks. A per-request video op would then have skipped `max_source_seconds`, and
    a 3-region edit would have been quoted as one request (the worker calls the vendor 3 times, and `finish_creative_job` then
    charges 0). The registry validator also allows `pricing.unit = "request"` only for music and describe.
- **Why.** Google Lyria 3.5 is "$0.08 per song" and has no duration field (docs/research/lyria-3-5.md). Before 0228, music could only
  be asked a duration and billed by the second.
- **Order (enforced).** Apply after S10's 0224 (#945). The drift guard accepts only:
  - `creative_price` `ea2b58e88fe34ae18b261e5a0fbef435` (0218 plus 0224's line) and `creative_params_problem`
    `cb7ad6cd459f31259445bedd1a4a0c88` (0218);
  - or its own bodies on a replay: `33bb0ea77aedd1ffc3df339034adc6d3` and `0570bb5a1f749b7e3d556c87443bf17b`.

  On 0218's `creative_price` alone it refuses and names 0224.
- **Nothing on sale.**
  - No credit price is seeded: a music quote is `unpriced` until the owner sets one, after a passing probe and the legal sign-off.
  - The code kept `music` in `REGISTRY_ONLY_CAPABILITIES` until this file was confirmed live, so no sync wrote a music row before
    it. Since then (branch `claude/nsai-s6-music-on`) the music entries sync dark: a new row is `hidden` (0035's default; the sync
    never writes availability), and 0035's CHECKs refuse beta/ga while the spec carries a `terms_gate` or no probe verified it.
    The owner can clear the gate in the app (0227), so the credit price is the last hard barrier (plus 0142 and the entitlement for
    Lyria). The vocal-activity check, Sonilo's written answer and the legal sign-off are not enforced by code: no price before them.
  - Lyria's registry entry also carries `terms_gate`, `web_only` and `requires_adult`. A vocal-activity check on the returned MP3
    is a condition of sale that does not exist yet.
- **Backslash-free.** The `creative_price` body is written with `@@0228_BACKSLASH@@` and put back with `chr(92)`, which is 0224's
  technique. The end state checks the md5 of what results.
- **Rollback.** `docs/sql/rollback_0228_music_per_request_price.sql` (owner-applied):
  - it puts 0218's `creative_params_problem` and 0224's `creative_price` back byte for byte, and takes `music` out of both checks;
  - it refuses while a `model_registry` row or a `model_probe_runs` row names music. Probe results are append-only, so after a
    music probe has been recorded the value cannot be taken out again; that is the owner's decision, never the rollback's;
  - it is harmless where 0228 is not on.
- **Lab.**
  - `tests/security/test_sec_music_per_request_0228.py`, with the contract in `tests/security/sec_music_per_request_0228.py`;
  - `sec_db.take_off_0228` and `put_back_0228` run inside the 0218 chain: `take_off_0224` (and `rollback_0224_body`) take 0228
    off first, and `put_back_0224` puts it back last.
  - Static: `tests/test_music_per_request_migration.py`.
- **Verify** (the SQL editor): the query at the end of the file. Every column should read true.

## Nobody changes the platform roster from a browser (0233)

0233 (`0233_platform_roster_closed.sql`, BR-L-213 in `docs/security/LEDGER.md`) follows the owner's decision that the site has two
kinds of people, the owner/operator and users, each user owning their own workspace. 0091 closed the workspace side
(`org_members`). The Command Center's Team page (`/members`, the operator's roster) is gone in the same PR, and this file closes the
database doors it used.

- **The finding.** In the security lab with every migration up to 0230, `authenticated` could execute `owner_add_member`,
  `owner_set_member_role` and `owner_remove_member` (0107) and had INSERT, UPDATE and DELETE on `app_members`, with 0007's write
  policies and 0018's empty-roster bootstrap policy deciding. A signed-in platform owner or admin could still mint an admin or an
  owner, change a role or remove a person with one REST call, and the direct writes skipped 0107's last-owner, self-change and
  owner-only checks (BR-S-024, BR-S-029).
- **Change.** Privileges only. EXECUTE on the three functions is revoked from public, anon and authenticated (0107 had already
  revoked it from service_role); INSERT, UPDATE and DELETE on `app_members` from anon and authenticated. SELECT stays
  (`platform_role`, Approvals). Nothing is dropped or replaced: the policies stay and decide nothing without the privilege, RLS stays
  on, `bind_current_member()` still links a confirmed account to a row the operator added, and every role check in RLS and SQL is
  unchanged (every user is the owner of their own workspace). Credits, spend and publishing are untouched; friend invites (0092) and
  referrals are a credits program, not membership, and are untouched.
- **End state.** The file refuses its whole transaction when any API role can still execute a roster function or write
  `app_members`, when `authenticated` lost SELECT, when RLS is off, and when 0091's half is open again (org_members writes, or the
  four invite functions): that message says "apply 0091 again, then this file". It refuses to apply without 0007 or 0107.
- **Owner step.** None in the app. The operator's roster is changed in the SQL editor from now on
  (`insert into public.app_members (email, role) values (...)`; keep at least one bound owner with a confirmed address). A fresh
  project's first owner inserts their own row as `'owner'`, bound to their auth user:
  `insert into public.app_members (user_id, email, role) select id, email, 'owner' from auth.users where lower(email) = lower('<address>');`
  (an email-only row binds only once the address is confirmed, 0043; the first row ends the empty-roster owner fallback).
- **Replay.** Revokes and a read-only check: replay-twice safe. Re-applying 0007, 0018 or 0107 alone re-grants what it revokes;
  apply 0233 again after them (the lab's `put_back_0233`).
- **Number.** 0233, assigned for this PR. Needs 0007, 0091 and 0107. Independent of 0224, 0226, 0227, 0230, 0231 and 0232.
- **Undo.** `docs/sql/rollback_0233_platform_roster_closed.sql` (owner-applied) re-grants exactly what 0233 revoked and asserts it.
  BR-L-213 is then open again.
- **Tests.** `tests/test_platform_roster_closed_migration.py`, `tests/security/test_sec_roster_closed_0233.py` (a real PostgreSQL;
  contract `tests/security/sec_platform_roster_0233.py`). The 0107 tests of the roster functions' own checks
  (`tests/security/test_sec_owner_safety.py`) take 0233 off inside their rolled-back transaction, since those checks are what a later
  re-grant would rely on. `tests/security/test_sec_friend_invites.py` pins that a counted friend-invite join adds nobody to a
  workspace or the roster.

## A model with a country list may go on sale with its vendor's allow-list, behind 0230's gate (0238)

0238 (`0238_country_list_sale_needs_allow_list.sql`, stream S10) replaces 0142's CHECK `model_registry_countries_before_sale`
(same name) and changes no row. It opens nothing for sale.

- **Owner decision, 2026-11-28 (relayed by Atlas).** Google's image terms are cleared for `gemini-3-pro-image` and
  `gemini-nano-banana-2.1`: the Gemini API Additional Terms, Age Requirements and Use Restrictions ("18+", "not for consumer use"),
  and Google Cloud Service Terms §20.d ("not for services likely used by under-18s"). The owner's reasoning: the 18+ attestation
  (0192) is asked of every user, Europe included, so the responsibility does not fall on us. The decision covers only those
  clauses. Still OPEN: Cloud Service Terms §17.a (competing products) and Google APIs Terms of Service §4(a) (sublicensing), which
  is why `api_exposure` stays `web_only`. In `schemas/model_registry.json` both rows lose `terms_gate` (now null) and gain a dated
  `terms_notes` record of the decision. `requires_adult`, both country lists, `api_exposure`, pricing and availability (`hidden`,
  the database's) are unchanged. No credit price is added. They are NOT marked `operator_preview` (below).
- **Evidence.** 0142 kept every row with `blocked_countries` off sale because the database did not know the country. 0208's
  `creative_jobs_geo_gate` (one trigger on the table every create writes, with the signed geo claim) and 0230's allow-list read
  answer that for a row with `available_countries`. They do not for a deny-list-only row (a code on neither list passes it,
  BR-S6-04), so such a row must stay off sale.
- **The CHECK.** `availability not in ('beta','ga')`, or no (or an empty or JSON null) `blocked_countries` (0142's rule), or a
  non-empty JSON array `available_countries` (0238). The allow-list test is wrapped in `coalesce(..., false)`: a CHECK passes on
  NULL, and without it a row with no allow-list would pass (the lab caught that).
- **Apply-time guard.** Refuses unless `creative_jobs_geo_gate()` is 0230's body (`6a7b6f2b075c4775ee83808932f88bd0` by 0230's
  comment-cut fingerprint, and `6d28388da6b6b927b0da500524fe0325` folded only), `geo_claim_country()` is 0208's
  (`6cb8abcd7ab3dff8fb2a4ce33afa58d6`), the gate is SECURITY DEFINER with a pinned search_path, and the trigger
  `creative_jobs_geo_gate` is on `creative_jobs`, on that function, enabled, BEFORE, FOR EACH ROW, on INSERT and UPDATE. It
  names any deny-list-only row already on sale (possible only where 0142 was rolled back) instead of a bare 23514. No backslash.
- **Other refusals, read and unchanged.** 0142 has nothing besides the CHECK (its end-state `position()` checks still match 0238's
  definition). 0173, 0194 and 0195 refuse country-listed rows only while they apply, for fixed model lists. 0191's and 0219's
  assistant checks answer `not_offered` for any row with `blocked_countries` (no visitor address). `sellable_models` has no
  country clause. 0035's `terms_before_sale` still refuses a terms-gated row.
- **Order of undoing.** The CHECK reads the row, not the gate. Take every country-listed row off sale, apply
  `docs/sql/rollback_0238_country_list_sale_needs_allow_list.sql`, then roll back 0230 or 0208. Since 0238,
  `rollback_0230_geo_gate_allow_list.sql` and `rollback_0208_geo_gate_and_image_size_price.sql` refuse (and name the rows) while a
  country-listed row is on sale. A later migration that replaces `creative_jobs_geo_gate` must keep the allow-list read or take
  such rows off sale first.
- **Replay.** Drop and add: a replay changes nothing. A replay of 0142 puts 0142's definition back over 0238's; apply 0238 again.
- **Undo.** `docs/sql/rollback_0238_country_list_sale_needs_allow_list.sql` (owner-applied): refuses while any row with
  `blocked_countries` is `beta`/`ga`, then puts 0142's CHECK back verbatim and asserts it.
- **Why not an operator preview (measured in the lab, 2026-11-28).** Both rows are priced by `image_size`, and creative_price
  (0208's rule, 0224's body) quotes a size-priced preview with no per-size `credit_prices` row (`model_<id>_image_1k` ...) as
  `unpriced`: 0139's vendor-cost fallback reads no size variant. With the mark added in the lab, a quote by the platform operator
  in the exempt organization, `image_size` 1K, answered `NS400 unpriced` for both. Marking them would list two dead ends in the
  operator's Studio, which `tests/test_preview_price_by_quality_migration.py` (NoPreviewIsADeadEnd) and
  `tests/test_preview_price_by_resolution_migration.py` refuse. The way forward is a later migration that extends the preview
  fallback to sizes, as 0149 and 0153 did for resolution and quality, or a per-size price set by the owner; then the mark. (0265 does
  exactly that, and sets the mark: see "Operator preview priced by picture size (0265)".) Separately, a Film Studio take, a workflow step carried on by another member's page, the API and MCP
  carry no visitor, so the gate refuses them for these rows (`country_unverified`, 0208): a film's key frames on these models are
  refused even once priced, until a take carries a claim, and Film's own model check needs S2's 0235 (not on main). Opening for
  sale (`beta`/`ga` plus a `credit_prices` row) stays the owner's act.
- **Owner steps.** Apply 0238 (after 0230), then `python tools/probe_models.py --sync` (spends nothing) to copy the registry.
  The two rows now have no terms gate, so `--all` in the Probe models workflow includes them: one paid call each.
- **Tests.** `tests/test_country_sale_allow_list_migration.py`, `tests/test_geoip_build.py` (`RegistryField`),
  `tests/test_google_requires_adult.py`, `tests/security/test_sec_country_sale_0238.py`, `tests/security/test_sec_country_block.py`.

## Film Studio: the operator's preview models (0235, provisional)

0235 (`0235_film_operator_preview.sql`) lets the platform operator use an operator-preview model (0139: a `hidden` row whose spec
says `"operator_preview": true`) in Film Studio, in the operator's own credits-exempt organization, exactly where the Studio already
allows it. Nothing changes for any customer. Dark until the registry marks a row: this pull request marks `elevenlabs-v3` and
`elevenlabs-v4` in `schemas/model_registry.json`, so that an operator-only test film can be narrated in Uzbek or Russian.

- **The finding (measured).** 0166's `film_check_model` (`864da632969ae05f964eee1b568a671f`) passes only what
  `sellable_models(cap, 'web')` lists, which is never a hidden model, and every Film path called it (or 0171's `film_model_problem`,
  `d828ee349aa5da3aa05ea9db4d8f1b94`) with no organization: save, quote, start and resume refused every hidden model, the operator's
  preview included, before `creative_price` (which already quotes a preview) was asked.
- **The change.** Two internal overloads, `film_check_model(model, caps, field, org)` and `film_model_problem(model, caps, field, org)`:
  the three-argument check word for word (the id rule, then Seedance refused first, whoever asks), except that a model not on sale
  passes when 0139's `creative_operator_preview(org, availability, spec)` holds (hidden, marked with the JSON true, the caller's own
  JWT a platform owner/admin, the credits-exempt organization; its member check is vacuous for a platform admin, since 0043 makes
  every platform owner/admin a member of every organization, so the audience is every platform owner/admin there, as for start_film's
  exempt branch: Breach 0235-I1) and the row is probed (`verified_at`,
  `verified_probe_id`), not past its shutdown date, not switched off (`model_is_available`) and lists one of the role's capabilities.
  Five callers, each on its live body with only its check call(s) given the film's organization and marked `-- 0235`:
  `film_price` (0218's `3c22f87be736c073d17d93e040e914e1` -> `186d34ffb633bc56a91bbf617b0b7520`; three calls: key frame, clip,
  voice), `film_precheck` (0171's `ff4fa7e8a6386420f32ab6a3a85a778c` -> `826a4c57a5a97ef44634cb7e25d1f11d`),
  `film_resume_precheck` (0215's `aa7275ed5e8520af52cabd03c2f930d8` -> `ca3ccf2b51ddd0b4e3cc71aedee216e4`), `film_apply_settings`
  (0166's `248ffb76f60f3a6f4e8b34b85cd0c92b` -> `f5cdf963343a4b722333eaf0d13bd840`; two calls) and `film_save_scenes` (0166's
  `c836631256f669318c9ef499d7c4c54b` -> `d2d32abea21beb742eea14d92ad6e9fd`). quote_film, start_film, quote_film_resume,
  start_film_resume, save_film and create_film_draft inherit it. The three-argument functions are unchanged. md5s are of prosrc with
  white space folded (`[[:space:]]+`); the file holds no backslash (film_price's one is written `@@0235_BACKSLASH@@` and put back with
  `chr(92)`).
- **The refs path (a live money bug, S1).** `film_take_job` makes every key frame as t2i, and an adapter sends reference pictures
  only on its `reference_capabilities` (the OpenAI image adapter: edit only; `creative_adapters` refuses the rest as `bad_request` at
  submit). `film_price` asked only `inputs.image_refs_max`, so a film with a reference on a GPT Image key-frame model was priced,
  held at Start, then refused at its first take. The registry now states `inputs.ref_capabilities` on every image model, derived from
  the adapter and checked against it by `modules/model_registry.py` and pinned by `tests/test_ref_capabilities_registry.py`, and
  `film_price`'s key-frame line (marked `-- 0235 (refs path)`) is `refs_not_supported` when the scene has references and the field
  does not list `t2i`. A missing field is not supported (rule 4). The detail names the remedy: remove the reference pictures or choose
  a key-frame model that takes them. start_film and start_film_resume re-price through film_price before their hold.
  **Owner step:** run `python tools/probe_models.py --sync` (no vendor call) with this file, or every film with references is refused
  at the quote until it runs.
- **Who.** A customer, a member of the exempt organization who is not a platform admin, a platform admin acting in a customer's
  organization, and any caller without a JWT (the service role, the SQL editor) get `model_not_available`, as before. A preview film
  holds nothing (the exempt organization) and is quoted at the vendor's cost with `"preview": true`; no `credit_prices` row is written.
- **Take time.** No database function at take or claim time asks whether a model is on sale (film_claim_segment, film_begin_take,
  film_take_job): nothing there refuses a preview, and nothing there was widened. The worker's recheck before the paid call
  (`modules/film_orchestrator.py` `_still_on_sale`) now passes previews for the exempt organization only
  (`previews=credits.is_exempt(org)`), through `creative_worker.operator_preview_runnable` (hidden, marked, probed, the capability
  listed, not past its date) and the owner's switch. A customer's take is asked with previews off, as before.
- **Overlap.** Draft #920 (0220) also replaces `film_price` and `film_precheck`. Whichever merges second rebases on the other's
  bodies (its guard, end state, rollback and the lab's take-off order).
- **Owner steps.** Apply 0235 (one transaction; the header's read-only check first), then run `python tools/probe_models.py --sync`
  (no vendor call) so the two ElevenLabs rows carry the flag in the database. Both rows must already be probed (`verified_at`).
- **Undo.** `docs/sql/rollback_0235_film_operator_preview.sql` (owner-applied): refuses a body that is neither 0235's nor its
  predecessor's, puts the five bodies back byte for byte, drops the two overloads. Run it before rolling back or replaying 0166, 0171,
  0215 or 0218 (the lab's `take_off_0235` does).
- **Tests.** `tests/test_film_operator_preview_migration.py`, `tests/test_creative_model_recheck.py` (the worker's recheck),
  `tests/security/test_sec_film_operator_preview_0235.py` (a real PostgreSQL; contract `tests/security/sec_film_operator_preview_0235.py`).

## Film clip sound: refused until the cut keeps it (0236, provisional)

0236 (`0236_film_clip_sound_gate.sql`) closes Breach BR-SG-01 (S1). On main, `modules/film_timeline.py` dropped a clip's own sound,
while 0218's `film_price` sold the priced sound option (`clip_params.audio = true`: kling-v3, seedance-1.5-pro) at its with-sound
rate: the person paid for sound the film never played.

- **The switch**: `film_studio_settings.clip_sound_kept`, a new column on 0171's one-row switch table, boolean, **default false**.
  No API role reads or writes the table (0171's grants, said again; RLS on). The owner writes it from the SQL editor.
- **`film_price`** replaced on 0235's body (`186d34ff…`: 0218's plus 0235's org-aware model checks) -> `af0fb80cce8e92fd2360aa6d5366a942`
  (white space folded), with one
  six-line hunk, every line marked `-- 0236`: while the switch is off, each clip line of a scene asking for clip sound is
  `clip_sound_not_kept` ("scene N: clip sound is not yet kept in the final film; turn the scene's sound option off"), unpriced, so
  the total is NULL. quote_film, start_film and the resume paths inherit it, so the refusal is server-side on every path;
  `/api/films/[id]/start` answers the same word, with its sentence in `lib/i18n/studio-timeline/{en,ru,uz}.ts`. `film_precheck`
  is not replaced (start_film always reaches `film_price`).
- **`film_assembly_retryable`** replaced on 0215's body (`82ec51da…` -> `88a312d28e63be043796bcc86f024164`) with one marked
  two-line hunk: `sound_mix_failed` and `asset_unprobed` (the S2 assembly's transient words, whose remedy is "retry the assembly")
  are retryable, so `rerun_film_assembly` makes them again. `clip_without_sound` (re-shoot) stays not retryable. 0215's replay and
  rollback refuse 0236's body: `sec_db.take_off_0215` takes 0236 off first and `put_back_0215` puts it back.
- **Owner step, in this order**: deploy the media worker carrying the S2 clip-sound fix (`CLIP_SOUND_IN_CUT = True` in
  `modules/film_timeline.py`, `modules/film_mix.py`), then `update public.film_studio_settings set clip_sound_kept = true,
  updated_at = now() where id;`. Turning it on earlier sells sound a running worker still drops.
- **Order**: 0235 -> 0236 -> 0239 -> 0240 (Atlas). 0236 refuses 0218's `film_price` ("apply 0235 first") and any body but 0235's
  or its own. The lab: `take_off_0235` takes 0236 off first, `put_back_0235` puts it back, `rollback_0235_if_on` starts with 0236's.
- **No backslash** in the file or its rollback: 0218's one backslash goes through `chr(92)`.
- **Lab**: `tests/security/test_sec_film_clip_sound_0236.py`; `sec_db.take_off_0236` / `put_back_0236` ride on
  `take_off_0218` / `put_back_0218` / `rollback_0218_if_on`.
- Rollback: `docs/sql/rollback_0236_film_clip_sound_gate.sql` (0235's and 0215's bodies back byte for byte, the column dropped).

## Film Studio: a key frame is quoted the way it is made (0239, provisional)

0239 (`0239_film_keyframe_refs_quote.sql`) makes `film_price` ask the questions a key-frame take and the worker really ask, so that a
film is refused at the quote, by name, instead of being priced, held at Start and refused at its first key frame. **It depends on
0235 and then 0236 being applied first** (order 0235 -> 0236 -> 0239 -> 0240): its `film_price` is 0236's plus hunks marked
`-- 0239` (0236's clip-sound hunk kept as it is), its `film_apply_settings` and `film_save_scenes` 0235's (0236 does not touch them).
It replaces neither `start_film` nor `film_take_job`.

- **The findings (Breach, lab; `tests/security/test_sec_breach_0235_refs_take.py`).** B1: an edit-only model (live:
  `krea-3-regional`) was accepted as the key-frame model and priced on edit, but `film_take_job` makes key frames as t2i only. B2: the
  worker gave the style kit and the @characters every reference slot and then put the film's references in front, so one film
  reference plus a kit on a 3-picture model was 4 pictures, refused at submit. B3: a kit or @character with no description on a model
  that takes no reference on t2i was priced, then refused by the worker. B4: a reference character's deleted picture was not asked at
  the quote. B5: a character given more pictures after Start reached the adapter above the model's limit. B6: the quote priced up to
  the model's 30 references; `film_take_job` refuses more than 16. No credit was lost in any of them (a failed take is charged 0 and
  the hold released), but the quote promised a film that could not be made.
- **The change (SQL).** `film_apply_settings` (`f5cdf963343a4b722333eaf0d13bd840` -> `9a2ae594cb08df36973c7e656a7f1c9d`) and
  `film_save_scenes` (`d2d32abea21beb742eea14d92ad6e9fd` -> `4115ba8800b1b1a702585267d27af17c`): a key-frame model must be on sale
  for t2i (`model_not_available`, "choose a key-frame model that makes a picture from words"). `film_price`
  (0236's `af0fb80cce8e92fd2360aa6d5366a942` -> `02016cc4a695a54c5693a5066247269b`): the same refusal for a film saved before; more than 16
  references `refs_not_supported`; a reference character with a picture no longer in the library `reference_missing`; and the style
  path, the worker's arithmetic in SQL: the slots the film's references leave (only when the model lists t2i in
  `inputs.ref_capabilities`), the kit and mentioned characters read as `creative_job_style` reads them, picked in turns as
  `creative_style.pick_references` picks them; one with no description that gets no picture is `style_needs_description`, naming it
  and the remedy (add a description, or choose a key-frame model that takes reference pictures). md5s fold white space with
  `[[:space:]]+`; the file holds no backslash (`@@0239_BACKSLASH@@`, `chr(92)`).
- **The change (worker).** B2 was the worker's side: `FilmOrchestrator._inputs` now passes `reserved_slots=len(film refs)` to
  `CreativeWorker._style`, so the style gets only the slots left and the request never exceeds `image_refs_max`. B5 is closed in the
  worker too (a later file owns `film_take_job`): `_inputs` fails a take whose own references are more than the model takes,
  `bad_request`, naming the counts and the remedy, before the style is read or anything is sent.
- **Command Center.** The new word `style_needs_description` has a sentence in `lib/i18n/studio-timeline/{en,ru,uz}.ts` and the
  `fix_and_requote` remedy in `lib/studio/useFilmStart.ts`.
- **Not covered (named in the header).** The prompt the style descriptions lengthen (0218's residual); a kit or character changed
  after Start other than the film references' count; a kit with more pictures than the slots left is sent its first ones (0048's
  design).
- **Owner steps.** Apply 0235, then 0236, then 0239 (each one transaction; 0239's header has a read-only check), and deploy the
  worker with it.
- **Undo.** `docs/sql/rollback_0239_film_keyframe_refs_quote.sql` (owner-applied): refuses a body that is neither 0239's nor its
  predecessor's, puts 0236's `film_price` and 0235's two save bodies back byte for byte. Run it before rolling back or replaying 0236
  or 0235 (the lab's `take_off_0236`, which `take_off_0235` reaches, does).
- **Tests.** `tests/test_film_keyframe_refs_quote_migration.py`, `tests/test_film_keyframe_refs_worker.py`,
  `tests/security/test_sec_film_keyframe_refs_quote_0239.py`, `tests/security/test_sec_breach_0235_refs_take.py`.

## A running take's vendor percent and status word, and the assembly's measured percent (0246)

- **Why.** The live view showed a running take as "running" from its first poll to its last. Runway answers a progress
  fraction (0..1, `docs.dev.runwayml.com/api`, read 2026-11-28) and every adapter parses its vendor's status word; both were
  dropped in `modules/creative_adapters.py`. The assembly's ffmpeg was never asked how far it was.
- **Columns.** `film_takes.progress` (a percent 0..100), `vendor_state` (one short lowercase word), `progress_at`;
  `film_segments.assembly_progress` (0..100), `assembly_progress_at`. NULL is "not known", never 0. CHECKs hold the rule.
- **Writers.** `film_take_progress(take, worker, progress, word)` and `film_segment_assembly_progress(segment, worker,
  progress)`: SECURITY DEFINER, service_role only, and they write only for the worker that holds the segment (0171's
  `film_heartbeat_segment` rule) while the take, or the assembly, runs; anything else answers false. A figure outside 0..100
  (or NaN) is stored as NULL, never clamped; a word that is not `^[a-z][a-z0-9_]{0,31}$` is NULL (no prompt, error, task id or
  money can pass). The take writer locks the film, the segment (asking for the worker again) and then the take, film_lock_take's
  order, and never waits on the take while holding the other two, so a lease taken over while a write waited is seen (Breach
  B-0246-1); the assembly writer is a single-table UPDATE whose worker_id Postgres re-checks after a wait. The worker writes a take at most once per 15 s (a new status word at once), the assembly once per 10 s
  and a whole point (`TAKE_PROGRESS_SECONDS`, `ASSEMBLY_PROGRESS_SECONDS`, with the reasons beside them).
- **The assembly's percent** is measured: each segment's seconds count when its ffmpeg finished, then the final pass's
  `out_time_us` from ffmpeg's own `-progress` report, over twice the timeline's seconds (`render_backend.RenderProgress`).
  A figure of 100 or more is not reported until the final ffmpeg has exited 0; then 100 is (B-RP-1 and B-RP-2: a bounded digit
  run, and no report on the render's thread from a watcher still blocked).
- **Readers.** Members read the five columns through RLS (column grants to `authenticated`); `/api/films/[id]/live` returns
  them with the person's own session, and the shape before 0246 when it is not applied. Only a running take's or
  assembly's figures are returned: the columns keep their last value after it ends (a completed take's 45, a failed
  assembly's 100), and the route answers null for those (rule 5).
- **Lab.** `tests/security/test_sec_take_progress_0246_0248.py`. Unit: `tests/test_take_progress.py`.
- **Requires** 0171. Replaces no body. **Undo.** `docs/sql/rollback_0246_film_take_progress.sql`.

## How long a take of a model usually takes here (0248)

- **What.** `film_take_typical_seconds(film)`, Atlas's rule (#985), per model and capability of the film's own takes (keyframe
  t2i, clip and extend i2v, narration tts), from completed takes of the last 90 days with a real duration (`started_at` ..
  `finished_at`, under 6 hours; failed takes left out):
  1. `basis: 'yours'`: the film organization's last 20 hold 3 or more. Its median in whole seconds, and n.
  2. `basis: 'nightshift'`: otherwise, the operator organization's own median (the organization the credits exempt,
     `credits_exempt`, as 0171's `start_film`), when it holds 3 or more. Whole seconds only: no n, no id. No customer's takes
     are ever in another customer's answer: a median over customers' organizations, even one vote each behind a floor of
     five, can be steered by whoever makes enough organizations (Breach B-0248-1, -2, -3).
  3. `basis: null`: neither, and no duration: the live view shows elapsed time only.
- **Who.** SECURITY DEFINER, executable by `authenticated` only; it answers only a member of the film's organization, and
  anyone else gets not_found, with no figure of any kind. Only the film's own model and capability pairs are answered.
- **Copy** for S5: `studioLive.typicalYours` "usually ~{n} s" and `studioLive.typicalNightshift` "usually ~{n} s on Nightshift"
  (en / ru / uz).
- **Lab.** `tests/security/test_sec_take_progress_0246_0248.py` (yours with n of 3; the operator's 3 takes give nightshift, 2
  give nothing, 100 customer organizations give nothing and never move the operator's figure; whole seconds; not_found for a
  non-member) and `tests/security/test_sec_take_typical_0248_breach.py` (Breach's three holes, now pins).
- **Requires** 0166, 0171, 0043 and 0020. **Undo.** `docs/sql/rollback_0248_film_take_typical_seconds.sql`.

## 0247 — Private Film Studio change hints

Apply in one transaction after 0198. When Supabase's Realtime schema, `topic()` and `send()` are present, 0247 installs
the `film:<uuid>` receive-only topic and the film, take and segment change triggers. The topic requires a viewer of the
film's enabled workspace. The database emits an empty private `film_changed` message for visible updates. Supabase's
authorization probes run under the joining role. The browser refreshes the ordinary authenticated `/live` route after
a message and reconciles every 30 seconds. Without Realtime, it polls every 6 seconds.

When the schema is absent at application time, 0247 leaves the topic lookup inactive. Reapply the file after Realtime is
available. The disposable PostgreSQL test uses the Supabase `messages`/`topic()`/`send()` contract. Exercise the hosted
private WebSocket deployment separately before rollout. Supabase checks topic access at join and reauthentication.
Every reread applies Film Studio authorization again, and the application leaves the topic after a denied read.
Run the 0247 rollback first if removing 0198 or an earlier Film Studio migration.
See [Realtime authorization](https://supabase.com/docs/guides/realtime/authorization) and [the rollback](sql/rollback_0247_film_realtime.sql).

## 0257 — Open a completed Film cut in Editor

Apply in one transaction after 0054, 0171 and 0198. The assembly worker records a validated cut and its completed master in one transaction on the segment lease. The stored source includes the canonical cut and sound plan, scene, shot and take identity, captions and media references. Legacy assembly completion continues to work and leaves no editable source. A source is eligible when the exact current segment has settled with the recorded master and the Film is ready.

The Film route scopes the request to the active workspace. The database requires the workspace's Film switch and editor membership. Import rechecks all original media, the master and the VTT, and creates one Editor project per cut through the existing project quota and validation. Request keys replay that project. Saving or importing a cut leaves the Film and its credit ledger unchanged. The Editor can still read the source identity and play the approved master after editing its own copy.

Only imported projects may carry the Film mix, and their revisions keep its supported format. The export queue stamps authorization from the private import link. Older queued jobs have the authorization off by default.

Rollback disables the handoff and retains the private snapshot and request tables, all Editor projects, and the authorization already recorded on queued export revisions. Reapply 0257 to restore the existing project links and guards. Run the [rollback](sql/rollback_0257_film_editor_handoff.sql) before removing 0198 or an earlier Film migration. [Film to Editor contract](studio/FILM_EDITOR_HANDOFF.md)

## 0258 — Film Studio for future workspaces

Apply [0258](../supabase/migrations/0258_film_new_org_rollout.sql) in one SQL Editor transaction after 0198. Installation leaves automatic enrolment off. With it enabled, workspace creation adds the Film setting in the same transaction as signup. The setting also applies to workspaces created by a trusted database insert. Existing workspace rows keep their settings and the migration performs no backfill.

Activate future-workspace enrolment through the SQL Editor with the audited setter.

```sql
select public.set_film_studio_new_orgs_enabled(true);
select film_studio_enabled, new_orgs_enabled from public.film_studio_settings where id;
```

Use `set_film_studio_new_orgs_enabled(false)` to pause enrolment for future workspaces. For a particular workspace use `set_org_film_studio_enabled(org_id, false)` or `true` as appropriate. The global generation switch still controls quotes, starts and workers. `NIGHTSHIFT_FILM_STUDIO` still controls the web rollout mode.

To remove the provisioning code, run the [0258 rollback](sql/rollback_0258_film_new_org_rollout.sql) before 0198 or 0171. Existing workspace decisions and audit events are kept. Reapplying 0258 starts with future-workspace enrolment off.

## sellable_models knows `music`: the last closed capability list on the job path (0267)

0267 (`0267_music_in_job_path_lists.sql`, stream S6; written as 0250, renumbered 0267 by Atlas before it was applied anywhere)
is **live on apply**. It replaces two functions, writes no row, changes no grant and puts nothing on sale.

- **Evidence** (measured in a PG16 lab with every migration through 0238). After 0228, `sellable_models` (0192's body) still raised
  22023 "unknown capability music". With a music model lit and priced:
  - `route_model` (0196) catches that 22023 as "no candidates", so every routed music quote and job (auto, cheap, fast, quality)
    answered `no_model_available` with a model on sale;
  - `reroute_creative_job` (0208, the worker's failover) does not catch it, so a routed music job's failover raised in the worker;
  - `api_creative_model_ok` and `api_creative_models` answered music as an unknown capability (`invalid_params`).
  - The exact Studio path never asks `sellable_models` (it prices through `creative_price`), so an exact music job was already
    quoted, held and claimed. "Every music job would fail" was true of routed jobs and the failover only.
- **Sweep.** The migration header lists every closed capability list on the job path, read from the live body (the last migration
  that replaces each function), with its md5, in four groups:
  - must add music: `sellable_models` (and, for BR-S6-06, `api_creative_model_ok`'s captions exclusion);
  - already know it: `creative_capability_supported`, `creative_params_problem`, `creative_price`, `creative_quantity` and 0228's
    two CHECKs;
  - no closed list: quote, create, cancel, claim, advance, finish, attach, expire, hold, capture and refund, the router, the
    operator preview, the country gate. `creative_jobs.capability`'s CHECK is a shape, not a list, and no credit or price table
    names a capability;
  - correctly exclude it: the API's list (`api_creative_models`, `API_CREATIVE_CAPABILITIES`) and the connected assistants'
    (`oauth_creative_capabilities` and the functions gated by it), because music is web_only. Film's takes are t2i, edit, i2v
    and tts only. The style and source checks and the workflow picture lists are about pictures and input files.
  - `video_music` and `video_character_swap` stay unknown everywhere.
- **Change.**
  - `sellable_models`: 0192's body with `'music'` appended to its list of known capabilities, and music kept to the web the way
    captions are (BR-S6-06, `docs/security/LEDGER.md`): an early return for `p_capability = 'music'` on any other surface, and
    no music row in the API's or MCP's full list. Without that, a music row whose `api_exposure` is `any` (or absent, which reads
    as `any`) would be quoted, held and queued for an API key, exact or routed.
  - `api_creative_model_ok`: 0188's body, its "temporarily off" word leaves music out with captions.
  - On the API and MCP surfaces music is then "not sold here" (an empty list, `api_creative_model_ok` false), not 22023.
  So `api_creative_models` called with `music` straight in the database answers 200 with no models instead of 400 invalid_params
  (`test_sec_breach_mcp_studio_0162.py` pins the new answer). The public route still answers 400 first: `music` is not in
  `API_CREATIVE_CAPABILITIES`.
- **Guard.** 0230's comment-cut fingerprint (`--` comments cut, then white space folded). It accepts only the earlier body or
  0267's own (a replay is a no-op), and otherwise refuses, naming the drift. No backslash.
  - `sellable_models`: 0192's `85aaba9a2ec82dc7f276dd2135b4c7cf` -> 0267's `58c81cd592628820d3bd348353e6a5a8` (folded only
    `40f61462ddae2fc0e83a0956f4d8b75b` -> `e4040a0a94977fb14be017c3b10bf6e8`).
  - `api_creative_model_ok`: 0188's `861978aa7b3d2d072433a9f6f8d7e857` -> 0267's `ab087bc94fd3b9337f94d8dbea5b56ea` (folded only
    `cbe9f5d42dcdcfddb604d4a30c2f80ae` -> `4a7edfa9ade9213224ca2608972df698`).
- **Premise re-read on main through 0261.** No file after 0192 replaces `sellable_models`, and none after 0188 replaces
  `api_creative_model_ok` (0235 calls `sellable_models`, it does not replace it), so 0267 is still written on those two bodies.
  The header's sweep lists the bodies 0235 to 0261 changed (0235/0236/0239's film bodies, 0259/0260's in-place hunks in
  `creative_params_problem` and the source functions) with their new md5s; none of them gained or lost a capability list.
- **Order.** Apply by hand after 0228, 0230 and 0238 and after every file through 0261 (the latest replacers of both functions
  are 0192 and 0188, already live). It needs only those two bodies; without 0228 it sells nothing (a NOTICE says so).
  A replay of 0192 refuses while 0267 is on (0192's guard), and so do 0124's, 0125's and 0188's. A replay of an older file that
  replaces `sellable_models` without a guard (0035 to 0100) puts an older body back: apply the chain after it again, ending with
  0192 and then 0267.
- **Undo.** `docs/sql/rollback_0267_music_in_job_path_lists.sql` (owner-applied): refuses a body that is neither 0267's nor the
  earlier one, **refuses, naming them, while any music model is beta or ga** (without 0267 routing finds none of them and the
  worker's failover raises 22023: take them off sale first), and puts 0192's and 0188's bodies back verbatim.
- **Owner step.** Apply 0267 in the SQL editor (one transaction), after 0228, 0230, 0238 and everything through 0261 are live,
  then run the Verify query at the end of the file: every column reads true. Nothing named 0250 exists to apply.
- **Defence in depth (BR-S6-06).** The registry validator requires `api_exposure: web_only` on a music entry
  (`tests/test_music_web_only_registry.py`), and the public API's `quoteCreative` / `createCreative` refuse a capability outside
  `API_CREATIVE_CAPABILITIES` (music, captions) with 400 `capability_not_supported` before the database is asked
  (`command-center/tests/api-creative.test.ts`).
- **Tests.** `tests/test_music_job_path_lists_migration.py` (static) and `tests/security/test_sec_music_job_path_0267.py` (a real
  PostgreSQL, with the red half: on 0192's body the same failover raises 22023), and Breach's
  `tests/security/test_sec_breach_music_0267.py` (BR-S6-06 and the rest of its attacks). Contract `tests/security/sec_music_job_path_0267.py`.
  `sec_db.rollback_0267_on_sale` measures the old behaviour with a music model on sale (the rollback itself refuses that).
  `sec_db.take_off_0192` takes 0267 off first, and `put_back_0192` puts it back last.

## 0262 — pg_cron, committed

[0262](../supabase/migrations/0262_enable_pg_cron.sql) is the step that enabled pg_cron on the live project on 27 Nov 2026. That
step was applied straight to the database (schema_migrations version `20261127124450`, name `enable_pg_cron`) and never committed,
so Supabase's Preview check refused every branch ("Remote migration versions not found in local migrations directory"). After
this file is on main, the live row is renamed to version `0262` (an operator step; the file itself changes nothing that is
already there: `create extension if not exists`).

It installs pg_cron the way Supabase's install guide does (`with schema pg_catalog`, usage on `cron` and its tables to
`postgres`) where the server offers it, and prints a NOTICE where it does not (the security lab's plain Postgres). It schedules
nothing. 0034, 0111, 0164, 0165 and 0212 each schedule their own job when pg_cron is present and skip with a NOTICE when it is
not; a database built by replaying every file runs them before 0262, so none of their jobs exists there until that file is
applied again (each is idempotent) or its one-line `cron.schedule` is run. Where pg_cron is installed, 0262's last block prints
a NOTICE for each of the five jobs (`nightshift-expire-credit-lots`, `-expire-credit-reservations`, `-public-site-stats`,
`-referral-settle`, `-film-sweep`) that `cron.job` does not have, naming its file: each one is a decision for the owner, not
something this file makes. The notes above that say pg_cron is not installed on the live project describe the state before
27 Nov.

## A failed vendor call is not counted as units used in the owner's provider spend (0263)

- **Why.** Since PR #964 every call that reached a vendor writes one `creative_job_costs` row, including the calls that failed,
  timed out, answered without a file or were abandoned: `price_source = 'failed_call'`, `usd_estimate` NULL, `quantity` = what was
  asked (seconds, characters; NULL for pictures). 0106's `owner_provider_spend` summed every row's quantity into `units`, so a
  failed 10 s clip read as 10 s used on the Billing page's provider panel. Its usd was already NULL (an unpriced row).
- **Change.** One function, 0106's `owner_provider_spend`: a failed call's quantity is left out of `units`, and `units` and
  `unit` are read from the rows that are not failed calls only, so a failed call with another unit (or none) never makes a
  measured day unknown or `mixed`. A day of failed calls only has `units` and `unit` NULL (unknown, never 0). The row still counts in `unpriced_rows`, so the day's usd stays unknown.
  Columns, security definer, search_path and grants are 0106's. 0184's `owner_analytics_provider_spend` and 0037's
  `creative_economics` count such a row as unpriced already and are not changed.
- **Where a `failed_call` row is and is not estimated.** The Command Center never estimates one: `lib/billing.ts` (studioUse)
  and `lib/owner-analytics/runway.ts` keep it out of every rate-card estimate and show it as "failed calls, billing unknown"
  (en / ru / uz), and it keeps the spend total unknown. `owner_provider_spend` (this migration) counts it as an unpriced row
  and adds none of its units. The one place that does estimate it is the operator's film spend watch
  (`modules/operator_bot/analysis.film_spend_rollup`, the `film:spend:*` alerts, /health, `tools/film_spend.py`): what was
  asked times the registry figure, the most the call costs if the vendor bills it at all, kept apart from the film's known
  sum (`failed_estimate_usd`, said as "N failed call(s) kept apart: up to USD X", en / ru / uz) and never changing the
  known sum's label. The warn and stop lines are judged on the known sum plus that estimate, because a cap watcher must not
  guess low. A failed picture call (no count) is an unknown line there, never USD 0.
- **Guard.** md5 of the body with comments cut and white space folded (0230's fold): 0106's `dc5aaeb7ce9899dee21104238a0fada5` ->
  0263's `670f40d507fc4012a63a9d686ee18404`. The guard also accepts `893a14eadc947b7065556c2d67b07530`, this PR's first
  draft (its units still read a failed call's unit), so a database that ran the draft takes the fix over it; any other body is
  refused. A Verify block raises when the body, the security definer, the search_path or the grants are not as written, and
  reads `proacl` itself: EXECUTE held by anyone but the owner and `authenticated` stops the apply and names the role. The
  rollback accepts the same three bodies and checks the same grants. No backslash in the file or its rollback.
- **Lab.** `tests/security/test_sec_provider_spend_failed_calls_0263.py` (the finding reproduced under 0106 and gone under 0263,
  the rollback and the re-apply, the guard, the grants).
- **Replay.** Re-running 0106 puts its body back (it has no guard); apply 0263 again after.
- **Requires** 0106, 0037 and 0018.
- **Undo.** `docs/sql/rollback_0263_provider_spend_failed_calls.sql` (owner-applied): 0106's body back, asserted by its md5.
- **Rows already written.** Every reader keys on `price_source = 'failed_call'`, so the rows #964 wrote before this change
  read the same way (a failed picture written with quantity 0 is unknown, never a measured $0). A delivered row written twice
  for one film call (#964's resume window) is not dropped by any reader: the only safe key needs `creative_jobs.payer` and
  `capability`, which the dashboards do not read. The owner's one-off, read-first cleanup is
  `docs/sql/oneoff_duplicate_film_cost_rows.sql` (a SELECT of the candidates, then a commented DELETE of exactly the ids the
  owner pastes from it, which raises, so the transaction is rolled back, on an empty paste, an id pasted twice, or a count
  deleted that is not the count pasted; the lab runs both, `tests/security/test_sec_operator_film_spend.py` and
  `tests/security/test_sec_breach_0263_provider_spend.py`).

## A film scene's own sound and its spoken lines (0264)

0264 (`0264_film_scene_dialogue.sql`; filed under the draft number 0241, now 0264, so its Breach ids stay BR-0241-01/02) gives
in-clip dialogue a saved home. **Order: 0235 -> 0236 -> 0239 -> 0264.** It is
written on 0239's `film_price` and `film_save_scenes` (PR #981, carrying #970 and #973) and needs 0236's `clip_sound_kept` switch: it
refuses to apply without them. Main's 0246-0262 and 0265 touch neither body it replaces; 0277 replaces 0235's `film_check_model`,
which 0264's `film_price` and `film_save_scenes` call and do not replace (0264 applies after it and comes off before it).

- **Columns** on `film_scenes`, both nullable (every existing scene keeps the default role): `sound_role` text, `dialogue` |
  `ambience` | `muted`; `dialogue` jsonb, 1 to 6 lines `{speaker, line, lang}` with `lang` `uz` | `ru` | `en`, present exactly when
  `sound_role = 'dialogue'` (`film_scenes_sound_check`). `lang` is explicit per line: the film's language is its narration's, and a
  character may speak another. No API role reads or writes either column (members read 0166's column list only).
- **`film_save_scenes`** replaced on 0239's body (`4115ba8800b1b1a702585267d27af17c` -> `420d937da2cb58700bfafb4e76394a12`) with
  three hunks marked `-- 0264`: the keys are known, `film_dialogue` parses the lines (known keys only, never echoed; speaker ≤ 80
  and line ≤ 300 characters, S1's caps; no line break, control or invisible character, unusual or repeated space, or ASCII double
  quote: refused, not cleaned; ≤ 1000 characters as the clip prompt writes them, half of 2000, the smallest prompt limit of an i2v
  model that makes sound; every check also reads the NFKC form, BR-0241-01; the speaker is a name: letters, marks, digits, spaces,
  hyphens, periods and ʻ ʼ ’, no colon, not "says in", BR-0241-02), and the merged scene must agree (lines only on a dialogue scene, a dialogue scene has lines and is one
  shot). `save_film` is inherited.
- **`film_price`** replaced on 0239's body (`02016cc4a695a54c5693a5066247269b` -> `0a290ff6a655cbd2a930257027926892`) with three
  hunks (the third is the next item): `film_sound_problem` refuses a dialogue or ambience scene while `clip_sound_kept` is off (`clip_sound_not_kept`), a
  dialogue scene on a model that makes no sound or that sells its sound apart without the scene's sound option
  (`dialogue_needs_sound`), ambience whose sound is not bought (`ambience_not_kept`), and a muted scene that buys sound
  (`sound_option_unused`), and a sound option on a model whose sound is inside its price (`sound_option_not_offered`: "remove the
  sound option"; a scene with no sound role still gets creative_price's "does not offer a choice of sound"). A dialogue scene on a model that speaks inside one price is priced as today. A dialogue scene's clip
  line asks `creative_price` about the prompt the worker sends (`film_clip_prompt`), so `prompt_too_long` is said at the quote.
- **The prompt with its style guide, at the quote (review of live 0239, finding (a), MEDIUM).** *Evidence*:
  `tests/security/test_sec_film_prompt_limit_0264.py`, run on 0239's `film_price` before this hunk: a style kit described in 119
  characters on a key-frame model with a 120-character limit was priced (49 credits) while the prompt the worker sends was 62
  characters over; a described `@character` on a 160-character clip model was priced with the clip 46 over; a spoken clip plus a
  character 27 over. Each would be held at Start and then refused by `CreativeWorker._style` ("longer than this model takes").
  *Diagnosis*: the quote asked `creative_price` about the take's own prompt only; the style guide
  (`creative_style.compose_prompt`: the kit's look and each mentioned character's description) is added by the worker after the
  hold (named as a residual in 0218 and 0239). *Change*: a third hunk in `film_price`, on any key-frame, clip or extend line
  `creative_price` priced, asks the new internal `film_prompt_problem`, which composes the prompt exactly as the worker does
  (whitespace folded as Python's `str.split()`, the undescribed-but-pictured owner's fixed words, the kit only on the key frame,
  pictures picked in turns in the slots the worker leaves) and counts it in UTF-16 units against `spec.limits.max_prompt_chars`.
  Over the limit is `prompt_too_long` with the cut in the sentence: "shorten scene 1's prompt or the style kit's description by 62
  characters" (a spoken clip names "its spoken lines" too). The worker's own check stays as the backstop (a kit edited after Start);
  nothing is truncated. `film_price` md5 with this hunk: `0a290ff6a655cbd2a930257027926892`.
  *BR-0264-C1 (Breach, MEDIUM)*: an `@character` with no description none of whose pictures a clip carries (no i2v model in the
  registry takes reference pictures) was priced, held, its key frame made, and then the clip refused by the worker ("has no
  description and this model cannot use its pictures"); 0239 refuses that only at the key frame. `film_prompt_problem` now refuses
  it `style_needs_description` on clip and extend lines ("add a description to the character, or choose a clip model that takes
  reference pictures"), on every model, with or without a stated prompt limit (`film_price`'s body is unchanged by this: the
  check lives in the helper). `tests/security/test_sec_breach_0264_style_clip.py`.
- **The pictures a film is queued with (review of live 0239, finding (b), MEDIUM).** *Evidence*:
  `tests/security/test_sec_film_ref_snapshot_0264.py`, run on 0198's `film_take_job` and 0239's worker before this change: a
  reference character priced and started with one picture and given a second after Start had both sent by the key-frame take; a
  style kit started with three pictures and given a fourth, and a mentioned `@character` started with one and given a second, had
  the new picture sent by the worker. `save_character` and `save_style_kit` are not locked by a running film. *Diagnosis*:
  `film_take_job` read `film_refs`' character pictures, and `creative_job_style` the kit's and the characters' pictures, at take
  time; the quote had counted them at Start (0239 only re-counted the film's references against the model, its B5). *Change*:
  `films.ref_snapshot` (jsonb, nullable, no API role reads it) is written by a `BEFORE UPDATE OF status` trigger
  (`films_ref_snapshot`, calling `film_ref_snapshot`) when a film moves to `queued`: `start_film` and `start_film_resume` (0215)
  both take the hold and then queue the film in the same transaction, right after `film_price` counted the pictures, so neither
  start body is replaced. `film_take_job` is replaced on 0198's body (`8a28484a7992a4aa2195d78878f3b399` ->
  `0ed3dd0349a56bb0cd585e53c3e3953a`) with marked hunks: a key frame's references are the snapshot's (still asked to be live
  and at most 16; recorded on the take as sent), a snapshot without the take's scene refuses `input_missing` ("once the film has
  stopped, start it again or resume it": nobody can pause a running film; the refused take stops it, back to draft when nothing
  was made yet, paused otherwise), both answers carry `style_refs`, and a spoken scene's clip records `film_clip_prompt(visual, lines)` as
  `prompt_final`, the prompt the worker sends (rule 5). `CreativeWorker._style(..., snapshot=)` keeps only those pictures
  (`creative_style.restrict`); an unreadable snapshot fails the take before the paid call. Each snapshotted character carries
  its name and description (`{id: {name, description, refs}}`, Lens M1): the worker sends the description that was priced, not
  one edited after Start, and a take whose `@name` the snapshot gave to a character that no longer answers to it (renamed, or
  deleted and made again under the same name, a new id) is refused by name ("once the film has stopped, start it again or resume it": either re-prices and
  re-snapshots), never sent without it. The style kit is kept the same way (`{id, description, refs}`): a key frame sends the
  kit description that was priced, never one lengthened after Start, and a kit deleted or replaced since is refused by name
  ("the style kit was deleted or replaced since the film was started", with the same remedy) before the paid call, charged 0;
  `film_ref_snapshot` is a helper, so no replaced body or md5 changes. An `@name` no character had at Start is left out, as it was then; the snapshot spans
  every scene, so a snapshotted character a take does not mention is not a problem. A film queued before 0264 has no
  snapshot and reads the pictures live, as 0198 did: that fallback is about the film's history, not quality. Unit tests:
  `tests/test_film_ref_snapshot_worker.py`. *Residual (named, not closed)*: a picture or description saved in the instant between
  `film_price` and the queue `UPDATE` inside one `start_film` (or `start_film_resume`) call is in the snapshot unpriced. It fails
  closed: the worker's B5 count still refuses more pictures than the model takes, and its prompt-limit check a guide over the
  limit, before the provider call. Closing it needs row locks on the characters and the kit from `film_price` to the queue update
  (with `save_character` and `save_style_kit` taking them too).
  **New live precondition**: `film_take_job` must be 0198's body (md5 above, white space folded); the drift guard refuses anything
  else. No later file on main replaces it; a pull request that does must be rebased onto this one (or this onto it).
- **The worker**: `FilmRest.scenes` selects both columns; `film_orchestrator.with_dialogue` puts the lines into the CLIP prompt
  only (`<speaker> says in <language>: "<line>"`, the same text as `film_dialogue_prompt`), never a key frame's; a single-price
  model with a sound switch is asked for sound in a dialogue scene and for none elsewhere. `film_timeline` treats a scene as
  speech only when its saved row says dialogue and carries lines.
- **Owner step**: none beyond 0236's, but `clip_sound_kept` goes on only once a worker with this pull request's
  `film_orchestrator.py` is deployed (0236's worker does not read the lines). Deploy the worker (`film_orchestrator.py`,
  `creative_worker.py`, `creative_style.py`) with the migration: a worker without them ignores `style_refs` and still sends the
  style pictures live (the key frame's own references come from the snapshot either way).
- **Overlap**: a later change to 0239's `film_price` or `film_save_scenes` means rebasing these hunks (guard, end state, rollback,
  lab).
- **Lab**: `tests/security/test_sec_film_dialogue_0264.py`, `tests/security/test_sec_film_prompt_limit_0264.py`,
  `tests/security/test_sec_film_ref_snapshot_0264.py`; `sec_db.take_off_0264` / `put_back_0264` ride on `take_off_0239` /
  `put_back_0239` / `rollback_0239_if_on`, and 0264 follows 0239 in the `ON_*` lists.
- Rollback: `docs/sql/rollback_0264_film_scene_dialogue.sql` (0239's two bodies and 0198's `film_take_job` back byte for byte,
  `film_prompt_problem` dropped, so a composed prompt over the limit is again refused only by the worker after the hold;
  `films.ref_snapshot`, its trigger and `film_ref_snapshot` dropped, so a running film's takes read the pictures live again;
  refuses while a scene
  holds a role or lines unless `nightshift.rollback_0264_discard_sound = 'on'`, and while a film under way (queued, running,
  draining, paused or assembling) holds its `ref_snapshot` unless, separately, `nightshift.rollback_0264_discard_snapshots = 'on'`
  (each refusal names both flags); check that no film segment is open (queued, running or paused) before using the
  discard flag).
- **Database character type**: `film_dialogue`'s speaker class is `[[:alpha:]]`, which reads letters by the database's
  `LC_CTYPE`. Under `C` no letter outside ASCII is one, so every Cyrillic, Uzbek-apostrophe, accented or Han name would be refused.
  0264's end-state block refuses the apply on such a database, naming its `datctype`, and the pre-apply check reads it (live is
  `en_US.UTF-8` and passes). 0117's voice-name check (`0117_voice_profiles.sql`, line 186) and 0202's handle pattern
  (`0202_channel_research.sql`, line 374) share this class: on a C-ctype database they refuse such names too, which fails closed.

## One writer of a conversation's character sheets (0276, provisional)

0276 (`0276_ai_chat_save_sheets.sql`) closes the window #980 (Lens M2) left open: the sheets route and the turn route both wrote
the WHOLE BRIEF through 0199's `ai_chat_save_brief` (and the chat's turn through `ai_chat_finish_turn`), each carrying the sheets it
had read a moment before, so a write landing in between (an Approve, the job ids of pictures just paid for, a redo) was put back to
the older list. A lost approval cannot be recovered.

- **`ai_chat_save_sheets(session, sheets, base, film_link)`** (new, `authenticated` only; security definer, `search_path` pinned):
  under the conversation's row lock (FOR UPDATE), writes only `brief -> 'ref_sheets'` and `brief -> 'film_link'` with `jsonb_set`;
  never another BRIEF key, the step or the card. A null `sheets` or `film_link` leaves that key alone; one is required. Answers
  `{ref_sheets, film_link}` as stored.
- **Who may** (0199's `ai_chat_save_brief` rule, read from its body): the author (`created_by = auth.uid()`), still an editor of the
  workspace, else `session_not_found` (NS404; another person, a colleague, a viewer). 0226 did not change that function and a
  sheet write spends nothing (each picture is its own `create_creative_job`, which asks `is_org_spender`), so no spender question
  is asked. `created` is `session_closed`, any other step but `ready` is `plan_not_ready` (detail: the step), a project's storyboard
  conversation (`film_plan`) is `film_conversation` (all NS409). One exception off `ready` (Lens L6): a sheets-only write whose
  every sent sheet and view is already stored and whose only change is ADDING the job id or picture to a view whose stored job key
  is set is taken on `asking` and `proposing` too (makeSheets' phase 3 when the chat moved the plan meanwhile: the jobs are paid).
  Anything else off `ready`, and anything at all on `created`, is refused as before.
- **Merge, not compare-and-swap.** The database merges view by view with the app's rule (`mergeConcurrent`): a view the caller
  changed (differs from `base`) is the caller's, but only when everything the stored view holds (a job id, a picture, a job's key,
  an approval) is in the caller's view or its base; otherwise another request stored it meanwhile and the caller's view is stale,
  refused `sheet_changed` (NS409, detail the sheet and view) and nothing written (Lens M2, Breach BRK2-01: two overlapping makes of
  one view lost a paid job's id and key). The app answers 409 `sheet_changed`, the panel re-reads and says so (en / ru / uz), and
  the person asks again; the fallback without 0276 applies the same rule (`staleView`). makeSheets' phase 3 is based on what its
  phase 1 stored, so its own job ids and reverts are never stale, and every write's base names the row's own view where the
  server itself dropped something on read (a failed job's key, an old look's picture: `readBase`), so a retry after a failure or
  a new look is never read as stale (`brain-ref-sheets-route.test.ts` pins both). Otherwise the later attempt, then the further state (planned <
  failed < making < ready < approved). A new sheet is added. A stored sheet the caller did not send is an earlier plan's (character and stage ids are
  the model's, so a re-chosen cast has new keys): it is kept while everything fits, and when the stored and the sent together
  would pass 40 sheets or 196608 bytes the ones holding nothing are dropped before counting (DB M1, Breach BRK-02: such leftovers
  locked the conversation for good). One holding a picture, a job, a job's key or an approval (`ai_chat_sheet_holds`, internal;
  the app's `holdsPaid`) is never dropped; if those alone pass the caps, `too_many_sheets` / `sheets_too_large`, never cut, in the
  database and in the app's fallback alike (`mergeConcurrent` no longer slices). The panel says the remedy, "press New chat and
  plan this story again with fewer characters or stages; the pictures already made stay in the library" (en / ru / uz). By design
  (Breach round 3, Low): paid sheets of an earlier plan count toward the 40, so a re-chosen cast can push a conversation over it,
  and a legacy paid duplicate (`invalid_stored_sheets`) locks a conversation's sheets; neither is cut or dropped, because each
  holds a paid job or an approval, and New chat is the remedy both say. A compare-and-swap would refuse the loser, and the loser is often the write that must not
  fail (the job ids saved right after paid creates); retrying it is this merge again in the app. A stored sheet written through 0199
  before is read the way `readSheets` reads it (`ai_chat_sheet_repair`, internal): a sheet without a valid character, stage or
  views list is dropped, otherwise only its unreadable views are, and a bad field reads as its default; of two stored sheets with
  one key the LAST is kept, as the app's merge keeps it. Only where that drops nothing held: a repair or a duplicate that would lose
  a picture, a job, a job's key or an approval is refused `invalid_stored_sheets` (DB L4), never dropped. Pre-apply count of stored
  lists this would touch (expect 0) is in the file's header; the file locks `ai_chat_calls` (access exclusive, the mode its CHECK's
  ALTER needs: share row exclusive does not conflict with `ai_chat_finish_turn`'s FOR UPDATE), then `ai_chat_sessions` (share row
  exclusive), the order `ai_chat_finish_turn` takes their rows in (Lens L3), before its counts and ALTERs (DB L5).
- **The sheets have their own size budget** (Breach BR-SW-08). 0199's CHECK counted the whole BRIEF against 262144 bytes; with the
  trigger putting the stored sheets back, a 75 KB turn plus 191 KB of accepted sheets broke it inside `ai_chat_finish_turn` (raw
  23514, the turn rolled back, the vendor-paid call left `pending`, every later turn failing). 0276 replaces
  `ai_chat_sessions_brief_check` with `ai_chat_sessions_brief_0276`: the BRIEF without `ref_sheets` and `film_link` at most 262144
  (exactly what 0199 promised every writer), `ref_sheets` at most 196608, `film_link` at most 8192. A turn is measured as before
  0276 whatever sheets the row holds; the writer checks the merged sheets' budget by name (`sheets_too_large`); a BRIEF too large on
  its own is refused by the trigger as `brief_too_large` (NS400, with the remedy) instead of a raw 23514, which is the turn's own
  size and was refused before 0276 too. A row can hold up to about 467 KB. Not a table of its own: every read of
  `brief.ref_sheets` would have had to move at once, for the same guarantee. The guard refuses a hand-changed CHECK, and a
  conversation already over the new budget (by count, with the remedy) before the ALTER.
- **A trigger for every other writer.** `ai_chat_sessions_keep_sheets` (BEFORE UPDATE OF brief): any write of the BRIEF keeps the
  stored `ref_sheets` and `film_link`, whatever its BRIEF says (missing, older, other), unless the update is
  `ai_chat_save_sheets`' own (it names the row in the transaction-local `nightshift.ai_chat_sheets` and clears it right after).
  It holds for 0199's two writers, a direct RPC and any later writer, and leaves every 0199 body byte for byte. It is not a security
  boundary against the author (they can only reach their own conversation); it tells the one writer apart. It also applies to the
  database owner: a hand edit of the two keys in the SQL editor sets that setting to the session id in the same transaction first.
- **Caps**, refused by name (NS400) before anything is written: at most 40 sheets and 196608 bytes (`too_many_sheets`,
  `sheets_too_large`); a sheet is exactly `character_id`, `stage`, `views`; at most 3 views (`too_many_views`), each once; a prompt of
  at most 4000 characters (`sheet_prompt_too_long`); status, ids, attempt (0..999), error and key in the app's own shapes, no other
  field (`invalid_sheet`, detail: which); `base` by the same rules; the film link a film and scenes of the conversation's own
  workspace, at most 60 (`invalid_film_link`; the ids compared as uuids, so the primary keys answer under the row lock).
- **Guard**: refuses to apply unless `ai_chat_save_brief` is 0199's body (md5 `16f6ce5d2815675860bbce0a1a1810ac`, whitespace runs
  folded with `[[:space:]]+`; 0226 did not change it). No body is replaced.
- **The app** degrades honestly: before 0276 the function is missing (PGRST202 / 42883) and `saveSheets` falls back to #980's
  re-read, merge and whole-BRIEF save; the turn route's BRIEF still carries the sheets and the link (`carrySheets`), which is what
  keeps them on such a database (with 0276 the trigger overrules that carry, so it stays harmless). 0276's refusals reach the panel
  by name: shape refusals 422, `plan_not_ready` (with its step), `session_closed` and `film_conversation` 409.
- **Locks**: the apply takes `ai_chat_calls` (access exclusive) then `ai_chat_sessions` (share row exclusive) first. The writer: the conversation's
  row only, first; then reads (films, film_scenes). 0232's lock order is unchanged.
- **Publishing, privacy, credits**: untouched (CLAUDE.md rules 2 and 3).
- **Replay.** Replays onto itself (create or replace; the trigger dropped and created). Re-running 0199 leaves it on. 0199's rollback
  drops the table and the trigger with it.
- **Requires** 0018 (`is_org_member`), 0036 (`creative_refuse`), 0166 (`films`, `film_scenes`), 0199.
- **Undo.** `docs/sql/rollback_0276_ai_chat_save_sheets.sql` (owner-applied): refuses before anything unless `ai_chat_finish_turn`
  is 0276's (3febe54caf51ac84e0bb0309645d4c08) or 0199's (b0420b460b7717b7d084f7a9bdc3e809), so a later file's body is never undone
  (Lens L4); then the trigger and the four functions dropped, 0199's `ai_chat_finish_turn` back verbatim with its grants, and 0199's CHECK back where every conversation fits it. Where one holds more
  than 262144 bytes with its sheets, 0276's split CHECK stays and a NOTICE says how many (DB M2): fitting 0199's would mean deleting
  approvals and paid job ids by hand, and 0199's functions work under the split CHECK unchanged (run the file again later to restore
  0199's). The call outcomes keep `brief_too_large`, and the calls ended that way keep it (rule 5; DB L3, Lens 8). The stored
  sheets stay in each BRIEF; the app goes back to #980's path at once (the race reopens).
- **A turn too large to store keeps its paid call's record** (Atlas on BR-SW-08). 0199's `ai_chat_finish_turn`
  (b0420b460b7717b7d084f7a9bdc3e809; neither 0226 nor 0232 replaced it) is replaced by 0199's text verbatim plus ONE marked 0276
  hunk (3febe54caf51ac84e0bb0309645d4c08): a turn asked as `brief_too_large`, or arriving as `ok` with its own BRIEF (sheets not
  counted) over 262144 bytes, records the call `brief_too_large` with the tokens reported, writes no message and no BRIEF, and
  returns. A trigger cannot do this (it can only let the update through or raise, and a raise rolls the call back with it).
  `ai_chat_calls_outcome_check` gains `brief_too_large`, a paid outcome counted like the others. The turn route measures its BRIEF
  as jsonb does (`lib/brain/brief-size.ts`) and ends such a turn by name before writing anything, answering 422
  `brief_too_large`; the panel says "shorten the story or split it into chapters" (en / ru / uz). Before 0276 the route ends it
  `output_too_long` instead (also paid). The choose path's whole-BRIEF save (no call) is refused `brief_too_large` by the trigger
  and answered the same way. A turn whose `ok` the database refuses anyway (a database without 0276: the CHECK's 23514) is ended
  `output_too_long`, any other refusal `vendor_error`, with its tokens, and a fallback that fails is logged by its codes (Lens 1,
  Lens 6). The rollback puts 0199's body back verbatim and leaves every `brief_too_large` call as it is (never relabelled) and the
  outcome list with it. Re-running 0199 puts its own `ai_chat_finish_turn` back: apply 0276 again.
- **Responses do not carry the sheets.** `/api/brain` (the latest conversation), `/api/brain/session/<id>` and
  `/api/brain/history?session=` send the BRIEF without `ref_sheets` and `film_link` (`briefForView`): none of those views draws
  them; the sheets panel reads `/api/brain/sheets`. The history list never read the BRIEF. Pinned: the history answer is the same
  size with 40 stored sheets as without.
- **The trigger does not re-validate the writer's own update** (optional defence considered): the flag is reachable only from
  `ai_chat_save_sheets`, which validates every sheet and the film link's workspace before setting it (BR-SW-01 pins that no
  API-callable function can set it), so a second check would only repeat the first.
- **Tests.** `tests/test_ai_chat_save_sheets_migration.py`; Breach's `tests/security/test_sec_br_sw_0276.py` (BR-SW-01..08: the
  flag unreachable from the API, lock order, a step change read after the wait, the turn measured apart from the sheets);
  `tests/security/test_sec_sheets_writer_0276.py` (a real PostgreSQL: two
  connections racing on the row in both orders and two tabs, the merge, the trigger under 0199's two writers and the owner, who
  may, the closed and unready plans, every cap, the guard, replay, rollback; contract `tests/security/sec_sheets_writer_0276.py`);
  `tests/security/test_sec_breach2_0276.py` (Breach round 3: BRK2-01 stale views, L6 off-ready job ids, L4 rollback guard);
  `command-center/tests/brain-sheets-writer-0276.test.ts` and `brain-story-route.test.ts` (the app with and without 0276), and
  Probe's `brain-turn-paid-end-0276.test.ts` (L5: choosing again rewrites a missing film link), `brief-size-edges-0276.test.ts`
  (N8), `brain-sheets-refusal-copy-0276.test.tsx`, `brain-history-view-bound-0276.test.ts`.
- **With 0275** (landed first, #1279): 0276 lands second, so it adds `brief_too_large` to `command-center/lib/brain/failure.ts`
  as a research reason of its own class (`too_large`): no Retry (the same ask grows the same plan, and every retry is a paid turn),
  worded with `errors.brief_too_large`, and never "not counted" (it is a paid outcome). The panel's NO_RETRY list carries it beside
  0275's `chat_model_failing`. Test: `command-center/tests/brain-research-brief-too-large.test.ts`.

## Operator preview priced by picture size (0265)

0265 (`0265_preview_price_by_image_size.sql`, stream S10; written as 0243 and renumbered to 0265, after main's 0261, with 0262
reserved by other work) replaces ONE function, `creative_price`, on 0228's body,
with two marked hunks. It writes no row, grants nothing and opens nothing for sale.

- **Evidence.** 0208 sells a model priced by size (`spec.pricing.variants.by = image_size`) only at the size the request names, by
  the unit `model_<id>_<unit>_<size>`. 0139's preview fallback (the vendor's cost, when that unit has no `credit_prices` row) read
  one flat figure; 0149 added the quoted resolution's and 0153 the quoted tier's, but none a size's. With `operator_preview` on
  `gemini-3-pro-image` and `gemini-nano-banana-2.1` in the lab, the operator's quote at `image_size` 1K answered `NS400 unpriced`
  for both (0238's section, "Why not an operator preview").
- **Design.** No new registry field: the reviewed per-size figures already live where 0149 and 0153 read theirs,
  `pricing.variants.prices`, keyed by `image_sizes` (the validator accepts only listed sizes as keys; `--sync` copies both into
  `model_registry.spec`). The fallback's CASE gets one more WHEN: by `image_size`, with a settled size, `prices -> vsize`. `vsize`
  is 0208's, the request's own `image_size`, set only after 0208 has refused a quote that names none or a size the model does not
  list. A listed size with no figure of its own (absent, null, not a JSON number, 0, over 100) is `unpriced`: never another size's
  figure, never the largest size's, never `provider_usd_per_unit` (CLAUDE.md #4, #5). 0149's cast, bounds and rate (figure x 100,
  margin 0) are unchanged; a `credit_prices` row for the size still wins; who may preview is still 0139's rule.
- **Drift guard.** Accepts only 0228's `creative_price` (`33bb0ea77aedd1ffc3df339034adc6d3`) or its own
  (`8d0957652bcf8df30fdbb2b7cb81b271`), md5 of `prosrc` with white space folded, and otherwise refuses by name. Backslash-free
  (0224's and 0228's `@@..._BACKSLASH@@` plus `chr(92)` technique).
- **Registry.** Both Google rows gain `"operator_preview": true` and a dated `terms_notes` record. `terms_gate` stays null,
  `api_exposure` stays `web_only`, availability stays `hidden` (the database's), no credit price is added. The repo states no new
  figure: the per-size figures are the ones the rows already carried.
- **Owner steps.** Apply 0265 (after 0228), THEN `python tools/probe_models.py --sync` (spends nothing). A sync before 0265 lists two
  dead ends in the operator's Studio (every preview quote `unpriced`). The rows still need a passing probe (`verified_at`) before
  `creative_price` quotes them at all, and a preview job still needs the web server's signed country (0208 / 0230). Customer
  per-size prices (`credit_prices` rows `model_gemini_3_pro_image_image_1k` ...) remain the owner's later act.
- **The worker sends the priced size (same PR).** `creative_adapters.capability_request` now carries a job's `image_size` to
  the vendor, and a job on a model sold by picture size with no size, or one the model does not list, is refused `bad_request`
  before any vendor call (`priced_size_problem`, shared by the adapter seam and the region edit; Krea no longer falls back to
  1K). Before this, a job priced at 2K or 4K was sent with no size and Google made and billed its 1K default. **Deploy order:**
  the worker reads "sold by size" from its own registry file and the database prices from its synced spec, so deploy this
  worker only where 0208 is applied and the registry is synced (both true live on 2026-12-04: all eight by-size rows carry
  `variants.by = image_size`, and all eight are hidden). A drift is refused honestly, never billed at a size nobody quoted.
- **Undo.** `docs/sql/rollback_0265_preview_price_by_image_size.sql` (owner-applied): puts 0228's `creative_price` back byte for
  byte, only from 0265's own body (harmless elsewhere), and asserts it. Take the two `operator_preview` marks off and `--sync` first.
  0228's rollback leaves a later body alone and then refuses at its end state, so roll back 0265 before 0228.
- **Tests.** `tests/test_preview_price_by_image_size_migration.py`, `tests/security/test_sec_preview_price_by_image_size_0265.py`
  (a real PostgreSQL, synthetic figures only); the lab chain (`sec_db.take_off_0265` inside `take_off_0228`, `put_back_0265` after
  `put_back_0228`, 0265 last in `ON_0156`, `ON_0139` and `ON_0124`).

## 0266 — A film take and a workflow step carry the country their start verified

0266 (`0266_geo_claim_carry.sql`, stream S10) lets a film or a workflow on a model with a country list (every Google row) run.
0208 and 0230's `creative_jobs_geo_gate` trusts only `geo_claim_country()`, the claim our web server signs into the visitor's own
request. A Film Studio take's job is written by the film worker (`film_take_job`, service key) and a later workflow step at an advance
(`workflow_advance_locked`, the worker's poll or another member's page): neither carries a visitor's claim, so each was refused
`country_unverified`, after the start had held the money. Measured in the lab before the change: the take raised
`country_unverified`, step 2 failed `country_unverified`, and a start with no claim or an RU claim was accepted and held.

- **Recorded at the start.** `start_film`, `start_film_resume` and `start_workflow_run` read `geo_claim_country()` once, in the
  starter's own request, and write the answer (never a parameter, an input or a JSON field) into the new closed table
  `creative_geo_carry`: one row per film segment or workflow run, the country, `recorded_at` and `recorded_by`. Row security on, no
  policy, nothing granted to anon, authenticated or service_role; a trigger refuses every UPDATE. No claim, no row.
- **Refused at the start, by name.** Every model in the plan is asked `creative_geo_refusal(model, country)`, 0230's allow and
  block rule moved out of the gate (the same words and sentences; the gate asks the same function). The film starts do so right after
  their re-pricing (`film_price`, `film_resume_price`) and return `{ok: false, reason: country_unverified | country_blocked, code:
  NS400}` before the rights acknowledgement and the hold (counted, like every refusal after the count). `start_workflow_run` raises it,
  the step named, right after the adult gate, before the account is read. `film_price` and `film_precheck` (stream S2's) are not
  touched.
- **Carried, and only so far.** The gate, on INSERT, asks `creative_geo_carried(new)`. A take's job carries its segment's country only
  when `film_take_job` marked that take for this transaction (a row in the closed table `creative_geo_carry_marks`, keyed by
  `txid_current()`, written right before its one insert and deleted right after), for a running take with no job yet, of the row's
  model, of a running or draining segment, before `film_segments.deadline_at` (the 20 hours `film_claim_segment` gives it). A step's
  job carries its run's country only when the row holds the step's key and `workflow_advance_locked` marked that step the same way,
  for that pending step of a running run, made as its starter, within 24 hours of the run's start (the bound at which
  `workflow_advance_locked` ends a run: `confirmation_expired`). A setting (`set_config`, `SET`, `options=-c`) is not a mark: any
  connection can name one (Breach BR0244-2).
- **A fresh claim is never overridden** (Breach BR0244-1). The request's own signed claim is always asked; with a carried country
  too, either one refusing refuses; the carried country alone counts only where the request has no claim. A model change (failover)
  reads the request's claim, as before: the API, MCP and a direct `create_creative_job` are still refused.
- **Replaces** (0230's fingerprint: `--` comments cut, then white space folded; the earlier body or 0266's own): `start_film` and
  `start_film_resume` (0215's), `film_take_job` (0264's), `start_workflow_run` (0226's), `creative_jobs_geo_gate` (0230's) and
  `workflow_advance_locked` (0231's, one hunk: the step's mark); the md5s are in the file's header. Checks, not changed:
  `geo_claim_country` is 0208's body and `create_creative_job` is 0231's (both by fingerprint). A table of either name that is not
  this file's (its columns, its constraints by name and type: two unique keys, two foreign keys with ON DELETE CASCADE, the one-start
  and country checks; any policy) is refused by name (Breach BR0244-4). Grants restated and asserted (starts: authenticated;
  `film_take_job`: service_role; the gate, `workflow_advance_locked` and the four new functions: no API role). Every function is
  SECURITY DEFINER, owned by postgres, `search_path` pinned. No backslash in the file or its rollback.
- **Apply, as postgres; safe statement by statement.** The Supabase integration applies a merged file as separate statements with no
  transaction around them (it applied 0264 as 36). Every check is in the first DO block, which raises before anything is created
  or replaced: the role, the md5 of each replaced body (the earlier one or 0266's own), 0231's `create_creative_job` and 0208's
  `geo_claim_country`, and both tables (kind, typed columns, constraints, rules, triggers, policies, inheritance parent or child:
  BR-0266R2-2, BR-0266R3-2, -3). Everything after it is idempotent, so a stop halfway is completed by applying the file again (each
  body is asked on its own). The file is wrapped in `begin;` ... `commit;` only so that plain `psql -f` is one transaction (a refused
  check rolls back the rest, BR-0266R3-1); nothing relies on it. The transaction-id mark of earlier drafts (BR-0266R2-1) is gone: a
  statement-by-statement apply loses it and was refused. Each table is created, row-secured and revoked in one statement (BR-0266R4-1), and the first check also refuses a table or a function
  of this file owned by another role, a table with an API grant, and rows no start of 0266 could have written (BR-0266R4-1 to -3). The lab applies the file split into statements on top of 0264 and checks the
  end state, and checks that a refused first check changes nothing (`test_0266_applied_as_separate_statements_*`).
- **On 0264.** 0264 (live) replaced 0198's `film_take_job`; 0266's `film_take_job` is 0264's body with the carry hunk, its rollback
  puts 0264's body back, and the first check names 0264 when it finds 0198's body. The lab order is 0262, 0263, 0264, 0265, 0266, 0277.
- **Replay.** The file replays onto itself (each body is asked on its own). Re-running 0215, 0226, 0230, 0231 or 0238 after it fails
  loudly; re-running 0198, 0073 or 0208 silently puts one older body back (fails closed: the take or step is refused as before 0266):
  apply 0230 and 0266 again. `rollback_0215`, `rollback_0226`, `rollback_0230` and `rollback_0231` refuse while 0266's bodies are live (the lab's
  `take_off_0231`, `take_off_0226` and `take_off_0208` take 0266 off first; `put_back_0226` and `put_back_0230` put it back).
- **The app.** The workflow routes already send the claim (Run now, advance), and the film start route
  (`app/api/films/[id]/start`) now sends it for a project whose models (the project's and each scene's key-frame and clip model, the
  voice model) include one with a country list, through the same helper (`geoClaimHeaders`); it never reads a country from the request
  body. When the models cannot be read it sends the start without a claim and the database decides (a gated project is refused
  `country_unverified`, nothing held; an ungated one starts); a project the member cannot read is 404. The Timeline names
  `country_unverified` (turn off a VPN or proxy, reload, Try again on the same quote; support if it keeps happening) and
  `country_blocked` (the project's models are chosen when the film is planned: plan it again in Nightshift AI with another model, or
  support; no new price is offered) in en / ru / uz, and the Brain's chat gate and film plan say the same remedies (`tests/film-start-geo-claim.test.ts`, `tests/film-start-country-copy.test.ts`).
- **Resume.** `start_film_resume` reads the claim the same way: without one it refuses a gated project `country_unverified`, with
  nothing held, also when called straight through PostgREST (this closes BR-0215-02, found on #1008).
- **The prune.** `creative_geo_carry_prune()` (SECURITY DEFINER, owned by postgres, no API role) deletes a recorded country 30 days
  after its film segment settled (`settled` or `released`, by `settled_at`) or its workflow run ended (`completed`, `failed` or
  `cancelled`, by `finished_at`), or 30 days after its carry could no longer be used, whatever the row still says: a segment's
  deadline (20 hours after the start when it was never claimed), a run's start plus 24 hours (Breach BR0244-3). The pg_cron job `nightshift-geo-carry-prune` runs it daily at 03:23 UTC, scheduled
  in 0266 the way 0212 schedules its sweep (unscheduled first, so a replay leaves one job; the end state asserts the job when pg_cron is
  present; a NOTICE says so when it is not). The rollback unschedules it.
- **Number.** 0266, assigned by Atlas (the file was written as 0244; Breach's finding ids BR0244-1 to BR0244-4 keep that
  number). Needs 0036, 0073, 0198, 0208, 0215, 0226, 0230, 0231. Independent of 0235, 0236 and 0239 (none replaces these bodies), of
  0246 to 0261 (none names them) and of S10's `creative_price` PR (#988). Apply it after every one of those that is applied.
- **Undo.** `docs/sql/rollback_0266_geo_claim_carry.sql` (owner-applied): refuses a body that is neither 0266's nor the earlier one,
  unschedules the prune job, puts the six earlier bodies back verbatim with their grants, drops the four functions and both tables
  (the countries had no other reader), asserts the end state. Idempotent. Its drop takes ACCESS EXCLUSIVE on `film_segments` and
  `workflow_runs` (the foreign keys): run it when no film is mid-take.
- **Tests.** `tests/security/test_sec_geo_claim_carry_0266.py` and `test_sec_geo_claim_carry_0266_breach.py` (a real PostgreSQL;
  contract `tests/security/sec_geo_claim_carry_0266.py`).

## 0277 — Film Studio refuses every ByteDance model, in the database (provisional)

[0277](../supabase/migrations/0277_film_no_bytedance.sql) puts the rule Film's pickers already apply (`filmVendorAllowed`,
`command-center/lib/films-models.ts`) into Film's own model check, so the browser and the database agree. ByteDance models stay
hidden on every surface until a terms review says otherwise (0219 above; 0227 refuses to lift their terms gate). Before this file,
`film_check_model` (0166, then 0235's four-argument overload) refused Seedance only and accepted any other model `sellable_models`
lists, Seedream included: a direct `save_film` call could have put Seedream on a film the day its terms gate was lifted.

- **What changes.** 0235's four-argument `film_check_model`, with one more refusal after the Seedance one: any model whose id names
  `seedance`/`seedream`, or whose registry row has provider or `spec.vendor` `bytedance`/`byteplus`, an adapter starting
  `video.seedance`/`image.seedream`, or a vendor model naming either, is refused `model_not_offered` ("ByteDance models are not
  offered in Film Studio"). The test is 0219's `oauth_creative_bytedance`, written out rather than called; the lab pins that the
  two agree on every registry row. Every Film path (save, scenes, quote, start, resume) calls this overload.
- **What does not.** No model on sale today changes answer: every ByteDance row is Seedance (already refused) or terms-gated (already
  `model_not_available`; now `model_not_offered`, with the vendor named). The three-argument check, the wrapper and every caller keep
  their bodies.
- **A film that already holds one** keeps it in its row; its next quote, start or resume refuses it by name before anything is held.
- **Undo.** `docs/sql/rollback_0277_film_no_bytedance.sql` puts 0235's body back. 0235's own rollback refuses while 0277 is on.
- Lab: `tests/security/test_sec_film_bytedance_server.py` (and L9 in `test_sec_films_core.py`, which now pins the refusal).

## 0273 — Vendor balance guard

Apply [0273](../supabase/migrations/0273_vendor_balance_guard.sql) after 0225, 0226 and 0228, after 0266 (whose start_workflow_run it patches), and after 0265 and 0272 when those
are applied (in number order; either may be held back). The file has no `begin`/`commit` of its own: the runner's
transaction is the file's, and running it again is a no-op (see "A migration file carries no transaction of its own" above).
It patches four functions in place, each with one marked hunk placed by an anchor line, not by a whole-body hash:

- `creative_price` (0228, 0228+0265, 0228+0272 or all three);
- `advance_creative_job` (0124);
- `api_creative_refusal` (0192);
- `start_workflow_run` (0266's body, or 0226's where 0266 is held back; the rollback gives either back byte for byte).

If an anchor is not found exactly once, the file stops and names the function to compare with `pg_get_functiondef`. A body that
already carries its hunk is left alone; one that carries the marker but an altered hunk stops the file, naming the function. It also stops
with "apply 0225 first" when members still hold the table-wide grant on `creative_jobs`.

The migration takes effect when it is applied. Only Runway is guarded: its models are refused before any hold while Runway's newest
measurement from its API is fresh and empty. There is no floor set for it, so it is never refused for being low. ElevenLabs' floor
row is seeded **disabled** (BR-L-229, the overage flag; the reason is in the file's header), so nothing about ElevenLabs changes.
The refusal word is `provider_unavailable`: NS400 in the app, HTTP 503 on the API. A workflow names the steps before the generic
`unpriced`. A stale or missing measurement lets the job run, records `creative_jobs.vendor_balance_state = 'unknown'`, and writes a
`provider.balance_unknown` alert. Readings the owner typed are ignored. Models of every other vendor are quoted as before.

Before you apply it, check what the guard would read:

```sql
select provider, metric, remaining, checked_at from public.provider_balances
 where source = 'api' and provider = 'runway' order by checked_at desc limit 3;
```

If the newest Runway measurement is 0 and fresh, Runway is refused from the moment the file commits.

After you apply it, run the Verify block at the end of the file. Change a floor in the SQL Editor
(`update public.provider_balance_floors ...`); no API role writes it, and a floor raised over the current reading alerts the
operator. Switch ElevenLabs on only after the Scout check of BR-L-229. The [rollback](sql/rollback_0273_vendor_balance_guard.sql)
takes each hunk out by its markers and gives every body back byte for byte. It refuses, changing nothing, if a hunk cannot be
taken out cleanly or another function still calls a guard helper. It keeps the floors and the recorded job states. Run it before
rolling back 0228, 0226, 0192 or 0124, and before re-running or rolling back 0225 (see 0225 above).
[What the guard covers, and what it does not](studio/S4_VENDOR_BALANCE_GUARD.md)

## 0286 — the owner analytics reads ask the second factor (Breach B882-5)

[0286](../supabase/migrations/0286_owner_reads_second_factor.sql) closes a gap older than the Owner Console: 0182's
`owner_analytics_set_internal` and `owner_analytics_record_export`, 0184's cost writes and 0185's rate writes refuse a session that
fails `admin_aal_ok()` (0107), but the owner analytics READS beside them checked only that the caller is the platform owner. With
`owner_security_settings.admin_aal2_required` on, an owner session that proved only a password (aal1), or whose authenticator code
is older than `recent_mfa_minutes`, still read every payment, every person, provider spend and balances, on the owner pages or
with the raw token.

- **What changes.** Eleven reads get the three lines 0182's gated functions carry, right after the owner check:
  `if not public.admin_aal_ok() then raise exception 'mfa_required' using errcode = 'NS401'`. 0182: `owner_analytics_money`,
  `_people`, `_activity`, `_jobs`, `_internal_list`, `_export_log`. 0184: `owner_analytics_provider_spend`, `_balances`, `_costs`,
  `_model_activity`. 0185: `owner_analytics_fx_rates`. A non-owner is refused exactly as before (42501 `not available`, asked
  first). Owner `postgres`, SECURITY DEFINER, `search_path = public, pg_temp` and execute for `authenticated` only are unchanged;
  the end state asserts each.
- **The gate off** (the default, and 0107's break-glass) answers `admin_aal_ok()` true to everyone, and so does an owner with no
  verified factor: nothing changes for them.
- **The two switches must agree.** The app's `NIGHTSHIFT_ADMIN_MFA` (`off` / `warn` / `enforce`) decides whether the Command
  Center asks for the code; the database's `admin_aal2_required` decides whether these reads refuse without it. Turn them on
  together (`enforce` with the gate on) and off together. With the gate on and the app in `off` or `warn`, the app never asks
  for the code on its own, so every owner analytics page, the runway, the Models hub's balances and activity, and the Owner
  Console's charts show "verify your code" until the owner does. With the app in `enforce` and the gate off, the app asks and
  the database does not check (0107's break-glass state).
- **Live body.** Each of the eleven is defined once in the chain (no later file replaces it). The guard accepts that body or
  0286's own (md5 of `prosrc`, white space folded) and refuses anything else by name. Read the live md5s before applying; the
  seven added in review (provider_spend `5a562451cf1637c5b34278ab21d8073b`, balances `0667330504c2ca25f04dce15e2b9fd01`, costs
  `b7b9c959bc0bc7e1ec58129f8c6fc657`, model_activity `f381a88523135b59a1bbdb5eb0ad4519`, fx_rates
  `4b397d7db5e9455f0da14b0407ae95f5`, internal_list `21c4db89271eef97b0a0c916f5eaad0c`, export_log
  `680f17b00756c61160170d379d2e7d45`) were read live on 2026-12-04 and equal the files. The first four: money
  `bdfaa4744c8ac591314a48f4f343b52f`, people `65601b04ab14a5cc8f4ad022639ebc60`, activity `e1c1d3054c6324d66e9f2b66155d2934`,
  jobs `72019f1f345661acc1416e1f500b9ac0`.
- **The app.** `lib/server/owner-analytics.ts` reads NS401 as `second_factor`, and `secondFactorAsked()` lets a page that makes
  several reads refuse as a whole: every owner-analytics page (costs, tax and forecast included) and the runway show the
  second-factor card, never an empty chart, a zero balance or a thinner table. The card links to `/login/verify?next=<this page>`
  and carries the app's own sign-out button, because `/login/verify` sends an aal2 session that is older than the database's
  window straight back (#882). The Models hub marks balances, runway and activity `second_factor` and says so above the page; the
  Owner Console's charts return its second-factor page; the export route answers `mfa_required` and a full report refuses rather
  than leaving parts out; today's revenue card reads "unknown: second factor".
- **Undo.** [`docs/sql/rollback_0286_owner_reads_second_factor.sql`](sql/rollback_0286_owner_reads_second_factor.sql) puts the
  0182, 0184 and 0185 bodies and comments back (guarded the same way). It reopens B882-5; the break-glass UPDATE is the way to let a
  password-only owner read.
- Lab: `tests/security/test_sec_owner_reads_aal_0286.py`. Unit: `tests/test_owner_reads_second_factor_migration.py`. Vitest:
  `command-center/tests/owner-analytics-second-factor.test.tsx`.

## 0268 — Charge a paid media generation only after library delivery

[0268](../supabase/migrations/0268_creative_delivery_settlement.sql) is applied by the Supabase integration when it is merged, as one implicit transaction; nothing is applied by hand and the file has no BEGIN/COMMIT. Its drift guard runs first and refuses any `finish_creative_job` body other than 0126's or its own, and any `creative_end_locked` body other than 0036's or its own; everything after it is idempotent, and an end-state check of both bodies, the trigger and the grants fails the whole file if anything is not as written. Deploy the creative worker of the same commit with it; the order between them does not matter.

Until now, when the creative worker could not copy a finished image, video or audio file into the workspace's library, the job still completed and the hold was captured, with the file left only in the worker's scratch folder where nobody in the workspace could open it. `finish_creative_job` now captures for a credit-paid media job only when every result attached to it (0046's `attach_creative_job_assets`) is this job's generated asset in this workspace. Otherwise the job ends `delivery_failed` and the whole hold is released in the same transaction. The worker retries a failed library copy from the same files and asset ids, keeps a delivery checkpoint so a reclaimed job finishes from the saved files instead of polling or paying again, and refuses a new media generation before any provider is called (`library_unavailable`, the region editor's code) when it has no writable library (`NIGHTSHIFT_MEDIA_DIR`), the volume is short of free space, or the database does not answer. It also checks every output's type before registering the first, and refuses a capability whose output it cannot store before submitting.

- **A release takes back what was registered.** The worker registers outputs before attaching them, so a delivery that failed half way could leave one live in the library while the whole hold was released. `creative_end_locked` (0036's body plus one hunk) now soft-deletes, in the same transaction as the release, every generated row of a credit-paid job that ends without completing (worker failure, `delivery_failed`, stale sweeps, expiry, model switch, region refusals). The purge worker removes their files as for any member delete. A worker can still be mid-store when the job ends, so a BEFORE INSERT trigger on `media_assets` (`media_assets_ended_job_guard`) locks the named job FOR SHARE and inserts a `generated` row of a credit-paid job that already ended without completing as already deleted (inserted rather than refused, so the purge worker removes the files `store_generated` already moved into place). Film jobs (payer `film`) and every other source are untouched.
- **Unchanged.** Describe and captions results, film takes (payer `film`), what every failure path releases, region-edit pricing (0126) and rows already terminal. Previously completed jobs are not recalculated.
- **A member's delete.** A result a member deletes after it reached the library and before settlement is still charged: it was delivered and could be downloaded. Only a result that never reached the library is released.
- **Studio.** `delivery_failed` and `library_unavailable` read as the existing "something went wrong on our side" reason, with the credits shown as returned.
- **Numbering.** 0268, assigned at integration (first drafted as 0242). The numbering tests of 0127, 0131 and 0133 list it as reviewed.
- **Verify.** The read-only query at the end of the file: `finish_creative_job` md5 `d807fb8aaf183577fa02c0b2f6c9c22d` executable by `service_role` only, `creative_end_locked` md5 `4345b3ee2c9a01e0ae5f016783b2113a` executable by no API role, both security definer with `search_path = public, pg_temp`; the trigger `media_assets_ended_job_guard` is enabled (function md5 `c5d4b62ce763282565afec8565c550e7`).
- **Rollback.** [rollback_0268](sql/rollback_0268_creative_delivery_settlement.sql) puts 0126's `finish_creative_job` (md5 `6af709d6345f32e8eef6e9dd64d04c44`) and 0036's `creative_end_locked` (md5 `a22314d13f14437a65b70401364a1bbc`) back byte for byte and drops the trigger and its function. Rows already soft-deleted stay deleted. Run it before rolling back or replaying 0126. Afterwards an older worker that reports success without a library copy is charged again, so run it only with this commit's worker or with the creative worker stopped.

## 0271 — Database MFA for the platform-admin money and price writes

- **Why.** With 0107's database gate on, the owner functions refused a password-only (`aal1`) administrator, but the older
  writers the browser still reaches through PostgREST asked only `is_platform_admin()` (BR-S-026). Breach showed the same token,
  gate on, minting credits and API balance, repricing the platform and the public API, repointing a model at a cheaper credit
  unit, raising a plan's monthly credits and the invite reward. The root cause was a gate checked per object.
- **Change.** `grant_credits` (0020), `api_adjust_balance` (0031) and `set_friend_invite_settings` (0092) keep their bodies
  with one added check after the role check: a signed-in administrator is refused `mfa_required` (SQLSTATE 42501, the remedy
  in HINT) unless `admin_aal_ok()`. The trusted path (service key, SQL editor) never asks for the first two; the third was
  never callable by either. Twenty RESTRICTIVE policies for `authenticated`, `<table>_<command>_mfa`, one per write command
  the admin policy allows (never `for all`, which would gate reads): `credit_prices` insert/update/delete, `api_prices` update,
  `model_registry` update (availability included: putting a model on sale is a sale decision), `plans`, `plan_entitlements`,
  `entitlement_keys`, `credit_lot_policies` insert/update/delete, `provider_billing_settings` insert/update,
  `provider_topups` insert. The permissive admin policies still decide who; these add how fresh the second factor must be.
  The owner functions, workers and the service key bypass row-level security and are unaffected. Reads are untouched.
- **Not gated, named.** An administrator's spend in a credits-exempt workspace, the owner AI's caps and model
  (`ai_chat_set_*`, 0199) and the comment inbox quota (`set_inbox_org_share`, `set_inbox_quota_ceiling`), each recorded in
  LEDGER BR-S-026 and in the catalog test's exemptions with its reason.
- **Dormant until the gate is on.** With `admin_aal2_required` false (the default until `enable_admin_mfa()`) nothing changes.
  0107's lockout rules are kept: an account with no verified factor is never refused, and the break-glass
  (`update public.owner_security_settings set admin_aal2_required = false;` in the SQL editor) is not gated.
- **The Command Center.** A refused grant, price save or delete, invite setting, provider billing setting, top-up or model
  availability change says "enter your authenticator code" when the gate is the reason (the routes and the price editor ask
  `admin_aal_ok()`, since row-level security says only "not allowed", and a refused update or delete says nothing at all). The
  grant and price sheets offer "Sign in again", which comes back to the same list. A price delete that matched no row because
  the price was already gone says so and reloads the list; one whose row count did not come back says it could not confirm it.
- **Applied by the Supabase integration** when the file is merged, as one implicit transaction; nobody runs it by hand, and
  it carries no `begin`/`commit` of its own. It needs 0012, 0018, 0020, 0031, 0034, 0035, 0092 and 0107. Its guard runs first
  and refuses, changing nothing, when a function is neither its owner file's body nor 0271's (drift guard), when an object is
  missing, or when a permissive admin write policy is missing; everything after the guard is idempotent. It checks its own end
  state, and its read-only Verify query reads true on every column.
- **Rollback.** [rollback_0271](sql/rollback_0271_legacy_finance_mfa.sql) puts the three bodies back and drops the twenty
  policies, with the same drift guard and an end-state check. Run it before `rollback_0107_owner_safety.sql`: while 0271's
  policies use `admin_aal_ok()`, 0107's rollback fails at that drop and commits nothing.
- **Tests.** `tests/security/test_sec_owner_safety.py` (every gated write at aal1, stale and fresh aal2 and with the gate off;
  a non-administrator's unchanged answer; the trusted paths; the HINT; reads; replay, drift and preflight refusals, the Verify
  block, the rollback order; the catalog test `test_every_platform_admin_only_finance_write_asks_the_second_factor`),
  `tests/security/test_sec_finance_mfa_0271_breach.py`, `command-center/tests/owner-grant-and-prices.test.tsx`,
  `command-center/tests/database-mfa-routes.test.ts`.

## Film Studio: a film the assembly cannot render is refused at the quote (0269)

- **Why.** 0166 lets a film save up to 1200 s of scenes and a master resolution of 480p, 2k or 4k, but the renderer
  (`modules/film_timeline.py`) makes only 16:9, 9:16 or 1:1 at 720p, 768p or 1080p, and at most 600 s (`MAX_FILM_S`, the
  longest assembly measured). Such a film was quoted, held, and its takes were sent and captured before `build_cut` refused it.
- **film_price.** One marked hunk in 0264's body (0239's assembly line, which 0264 kept), in front of the assembly line: `film_output_format` for an unsupported
  master format; `film_too_long` for more than 600 s of scenes on a draft (600 is priced, 601 is not); and
  `film_too_long_to_finish` on a paused film, whose scenes cannot change once takes exist, so its remedy is to archive it (the
  takes made stay in the library). The line is unpriced, so the quote has no total and no quote ID (never 0). `quote_film`,
  `start_film`, `film_resume_price` and the resume start all price through `film_price`, and both starts price again before
  `reserve_credits`, so a quote stored before 0269 cannot reserve anything. Per-clip resolution is not asked: a take's own size
  is scaled into the master frame.
- **save_film.** One marked hunk in 0166's body: a paused film accepts a patch whose only key is `resolution` (editors and up,
  as any save). Without it, a paused 2k film could neither resume nor be fixed. The save bumps the version, so an older resume
  quote is refused and the next one prices the new resolution. Nothing else of a paused film changes.
- **Worker.** For a segment queued before 0269, `FilmOrchestrator` asks the same two questions before any new take: it sends no
  new take, still polls a take a provider already accepted, and settles the segment with the reason. Credits held for takes never
  sent are released; a take the provider already made is captured under the usual rules (it stays usable once the film is fixed).
- **Dashboard.** Nothing longer than 600 s is offered: the new-project and project lengths stop at 10 minutes (a saved 15 or
  20 minute target stays selectable as itself), the timeline reads the total against 10:00 and warns past it without blocking a
  save, and the Brain never plans more than 600 s (`lib/filmRenderLimit.ts`, pinned to the Python by
  `tests/test_film_output_preflight_migration.py`). The project settings show the saved output resolution (an unsupported value
  stays visible and is marked, with what to choose instead) and offer 720p, 768p and 1080p; a paused film keeps that one field
  open. Both start keys (the Brain's Create and the timeline's Assemble) say each refusal with the same sentence in en, ru and uz,
  with the scenes' total for `film_too_long` and a link to the project.
- **Not covered.** A start refused here has already counted against the hourly start limit (`film_take_rate` runs before
  `film_price` in `start_film`); moving the check into `film_precheck` would patch two more bodies. **Owner follow-up:**
  `film_limits().max_film_seconds` and `films_format_check` still allow 1200 s and 480p/2k/4k, for the rows that already exist;
  narrowing them is a later, separate migration once those rows are dealt with.
- **Requires** 0264 and 0166; its drift guard accepts only 0264's `film_price` (md5 `0a290ff6…`) or its own (`85ff1a88…`), and
  0166's `save_film` (`f1352391…`) or its own (`ca498dd7…`). Its last block asserts both bodies, SECURITY DEFINER, the pinned
  search_path and the grants (no API role on `film_price`; `authenticated` only on `save_film`).
- **Applied** by the Supabase integration once merged, as one implicit transaction (the file has no BEGIN/COMMIT): the drift
  guard runs first, and everything after it is idempotent. Nothing is applied by hand.
- **Undo** (owner-run, never automatic). `docs/sql/rollback_0269_film_output_preflight.sql` puts 0264's film_price and 0166's save_film back byte for byte and checks the same end state;
  run it before rolling back or replaying 0264 or 0166.
- **Tests.** `tests/test_film_output_preflight_migration.py`, `tests/test_film_orchestrator.py` (`Stops`),
  `tests/security/test_sec_film_output_preflight_0269.py`, `tests/security/test_sec_film_output_preflight_0269_breach.py`,
  `command-center/tests/film-output-resolution.test.tsx`, `film-create-button.test.tsx`, `studio-timeline-ui.test.tsx`.

## 0270 — A job names the exact primary video its run made (BR-LIVE-05)

`0270_render_job_primary_video.sql` needs 0003, 0016 and 0189. It refuses to apply over a `render_job_video_id` body that is
neither 0189's nor its own.

- **Why.** 0189 resolved a job's video by channel and topic slug. A slug names a topic, not a run: a second job of the same topic
  named the first job's upload, and a run's own Short could be named instead of its long video (`api_get_job`, `oauth_get_job`,
  MCP `get_job_status`).
- **Change.** Two columns on `render_jobs`: `result_video_id` (the upload id, or the held row's `run-` id) and `result_held_at`
  (the held row's exact `held_at`, held ids only). The queue worker writes them once, in the same update that marks the job
  succeeded; a trigger refuses every other write, including any from a browser. `render_job_video_id` now answers only that exact
  row, in the job's own channel, long format, no parent; an upload only when the row is an upload, a hold only at that `held_at`.
- **What reads null.** A job still running or failed; a job finished before 0270 (slug only); an upload the mirror has not
  written yet (the id appears once it does); a held row that was held again or promoted since (it is no longer this run's cut).
- **Not changed.** Who may see a job or a video, every price, hold and capture, every publish and privacy rule.
- **Rollout.** The Supabase integration applies 0270 on merge (one implicit transaction, nothing by hand), about a minute before
  the worker deploy the same merge starts. A worker ahead of it still finishes its jobs: when the update with the
  result columns is refused, it finishes the job without them (no video id). The SQL can stay if the worker is rolled back.
- **Undo.** `docs/sql/rollback_0270_render_job_primary_video.sql` (owner-applied): 0189's `render_job_video_id` back verbatim and
  the write guard dropped; both columns and their values stay.
- **Order.** Roll back 0270 before 0189, never the other way round: 0189's own drift check accepts only its own
  `render_job_video_id` body, so 0189 cannot be replayed (or rolled back cleanly) over 0270. Re-apply 0270 after any replay of 0189.
## A failure never costs a Nightshift AI turn, and says why (0275, provisional)

0275 (`0275_ai_chat_failure_forgiveness.sql`) applies the owner's standing rule: a failure on our side or the vendor's never costs
the user. Measured read-only before the file: one of five `ai_chat_calls` rows ended `vendor_error` with no output and took the
person's turn; 0199's `ai_chat_used` forgave only `not_sent`, `not_configured`, `vendor_refused` and `refused`, and the Free trial and
the person's own daily count forgave nothing. Nothing stored why a call failed. Vendors do not bill an errored or blocked request
either ([billing FAQ](https://aistudio.google.com/docs/billing)).

- **One predicate**, `ai_chat_call_charged(outcome, tokens_out, created_at)` (stable, internal). Not charged, and nothing else:
  `not_configured`; `vendor_error` with `coalesce(tokens_out, 0) = 0`; `pending` older than 600 s (an orphan of a crashed or killed
  request). `not_sent`, `refused` and `vendor_refused` stay charged to the person and on the Free trial (a refusal is a vendor call
  that was made; a `not_sent` finished by hand stores a message), so a legitimate `not_sent` counts against the person's daily limit,
  as under 0232. 600 s is twice the turn and film routes' `maxDuration` of 300 s, since the self-hosted server does not enforce it. The
  clock is the database's `now()` against the column default `created_at`; nothing a caller sends shortens it. The predicate is
  computed, never stored: a late finish is judged again by its outcome.
- **Where it counts**: `ai_chat_used` (which keeps 0199's workspace exemption of `not_sent`, `not_configured`, `vendor_refused` and
  `refused`), `ai_chat_trial_left` (the predicate alone), the person's charged and held counts in `ai_chat_reserve_turn`, `user_left`
  in `ai_chat_plan_begin`, the person's charged count in `ai_chat_film_plan_begin`. The platform's `global_daily` still counts every
  row.
- **A ceiling on what is forgiven**: `ai_chat_ceiling_by(user)` (internal, `user_id` only: every conversation, workspace and
  channel), the person's forgiven calls plus their calls still pending, at or over `per_user_daily` refuses the turn
  `chat_model_failing` (NS503, `failed=F in_flight=P limit=M until=T`, T the moment the oldest counted row is 24 hours old, UTC).
  Without it a member could reserve and finish their own calls by RPC without end and use up the platform's limit; without the
  pending ones they could hold many in flight under it and fail them all (Breach BR-M1-01). `ai_chat_plan_begin` (before the lease)
  and `ai_chat_film_plan_begin` (under the person's lock, before any turn is reserved) refuse the same way.
  `ai_chat_forgiven_by(user)` (internal) is what is taken off the person's charged count.
- **Why it failed**: `ai_chat_calls.error_code`, a closed set (`vendor_auth`, `vendor_quota`, `vendor_rate_limited`,
  `vendor_unavailable`, `timeout`, `model_not_found`, `vendor_region`, `vendor_error`, `fake_vendor_unflagged`) allowed only on a
  `vendor_error` row. `ai_chat_call_failure(call, code)` (authenticated) sets it once, on the caller's own call, after the finish and
  within 15 minutes of it; it refuses `call_not_found`, `call_not_failed`, `call_already_labeled`, `call_label_expired` and
  `invalid_params`, and answers the database's `charged` verdict. `ai_chat_finish_turn` is not touched.
- **The research lookup** (`brain_private.ai_chat_research_attempt`, 0261's body): adds `reason` (the code, `interrupted` for an
  orphan, else the outcome) and `charged`; an orphaned pending call reads `unanswered`, never `pending` for good. The public wrapper
  and its grants are 0261's.
- **Six bodies replaced**, each the earlier one verbatim plus inserted lines that open with a `-- 0275` comment (md5 guard: the
  earlier body or 0275's own): `ai_chat_used` fe5ef9dd… -> f1c1d2f8…, `ai_chat_trial_left` ec3fc5ff… -> ec404312…,
  `ai_chat_reserve_turn` 3a54f4b6… (0232) -> 2e8a8d37…, `ai_chat_plan_begin` 2002d73e… (0226) -> 6627c878…,
  `ai_chat_film_plan_begin` 74360697… (0232) -> 6b62ef5c…, `brain_private.ai_chat_research_attempt` 718cb9c9… (0261) -> dd954848….
- **The app**: the turn route, the plan step and the film route label a `vendor_error` call right after finishing it, and log a
  failed label by its refusal word only (the turn goes on: the forgiveness does not depend on the code). The turn route answers
  `model_failed` with the code as `reason`, the database's `charged`, and the quota re-read from `ai_chat_quota` after the finish.
  Before 0275 the function is missing (PGRST202 / 42883): the call is still finished `vendor_error`, `charged` is null, and nothing
  claims the turn was free. The panel words each code by its remedy (en / ru / uz): try again in a minute, a setup problem on our
  side (no Retry), interrupted, or a refused request (no Retry); "this didn't use a turn" only when the database said so.
- **Labels are the member's own word.** `ai_chat_call_failure` is callable by the call's own person, so a member can label their own
  failed call with any code of the set by RPC. It decides nothing about charging; it skews only the owner's reading of why calls
  failed (the owner's metrics), never what anyone is charged.
- **No backslash** in the file or its rollback (`ai_chat_reserve_turn` goes through EXECUTE with the `<0275:backslash>` token).
- **Publishing, prices and credits**: untouched (CLAUDE.md rules 2 and 3).
- **Replay.** The file replays onto itself. Re-running 0261 applies silently and puts its research body back (apply 0275 again).
  Re-running 0226 or 0232 fails loudly: take 0275 out with its rollback first. Re-running 0199 silently reverts
  `ai_chat_reserve_turn`, `ai_chat_start` and `ai_chat_quota` (and the bodies 0275 replaced) to 0199's: no migration or rollback
  restores them, 0275 then refuses and so does its rollback. Recovery is by hand, from each function's latest file (Breach BR-M1-02). The lab's `take_off_0232` takes 0275 off first and
  `put_back_0232` puts it back (`tests/security/test_sec_brain_m1_0275.py`).
- **Requires** 0199, 0211, 0226, 0232 and 0261.
- **Undo.** [`docs/sql/rollback_0275_ai_chat_failure_forgiveness.sql`](sql/rollback_0275_ai_chat_failure_forgiveness.sql)
  (owner-applied): the six earlier bodies back verbatim with their grants; the four functions, the constraint and the
  `error_code` column dropped (the recorded codes go with it; outcomes, tokens and times stay).

## 0289 — the spend controls ask the second factor (BR-1286-03's spend-control part, BR-1289-04)

[0289](../supabase/migrations/0289_spend_controls_second_factor.sql). With `owner_security_settings.admin_aal2_required` on, a
platform owner or admin session that proved only a password (aal1), or whose code is older than `recent_mfa_minutes`, still
changed what the platform may spend: Nightshift AI's model and limits, a plan's daily cap and the pilot list (0199's
`ai_chat_set_model`, `ai_chat_set_limits`, `ai_chat_set_plan_cap`, `ai_chat_set_pilot`), and the comment inbox's daily YouTube
quota ceiling and one workspace's share of it (0081's `set_inbox_quota_ceiling`, 0090's `set_inbox_org_share`).

- **What changes.** Each of the six keeps its first refusal word for word (a non-admin still gets 42501 and learns nothing
  about the gate) and right after it gets 0182's three lines:
  `if not public.admin_aal_ok() then raise exception 'mfa_required' using errcode = 'NS401'`. None of them admitted the service
  key or a call with no JWT, and none is widened to one. Owner `postgres`, SECURITY DEFINER, `search_path = public, pg_temp`
  and execute for `authenticated` only are unchanged.
- **What it does not cover.** The money and catalogue writes of BR-1286-03 and BR-1289-01/-05 (`grant_credits`,
  `api_adjust_balance`, `set_friend_invite_settings`, and the write policies of `credit_prices`, `api_prices`,
  `model_registry`, `provider_billing_settings`, `provider_topups`, `plans`, `plan_entitlements`, `entitlement_keys`,
  `credit_lot_policies`) are 0271 (#1015, `0271_legacy_finance_mfa.sql`), which merges first. The operator channel's
  credential and the OAuth routes (`store_operator_channel_token`, `revoke_channel_token`, `set_channel_credential`; BR-1289-08, -02,
  -07, -03, -06) are 0292, a later PR.
- **The gate off** (the default, and 0107's break-glass) answers `admin_aal_ok()` true to everyone; so does an owner or admin
  with no verified factor (0107's lockout rule). Nothing changes for them.
- **Live bodies.** Each is defined once in the chain (0199, 0081, 0090); the md5s (prosrc, white space folded) were read live
  on 2026-12-05 and equal the files. The guard accepts those or 0289's own and refuses anything else by name.
- **Apply note (statement by statement).** The Supabase integration applies a merged file statement by statement with no
  wrapping transaction. Every check (the helpers exist; each body's md5; each function owned by `postgres`, SECURITY DEFINER,
  with its exact `search_path` setting, since `create or replace` keeps what it finds) is in the first DO block and raises
  before anything changes; the lab runs the file that way with a drifted body, an invoker function, a changed search_path and
  a changed owner, and finds nothing changed. What follows is `create or replace`, `revoke` / `grant` as the source files set
  them, and the end-state check, none of which can fail once the guard passed. No BEGIN/COMMIT, no backslash. Idempotent.
- **Names and helpers (BR-1289-09).** Block 0, the end state and the rollback's guard also refuse any other overload of
  the six names (PostgREST picks an overload by parameter names), and pin `admin_aal_ok()`, `is_platform_admin()` and
  `owner_analytics_is_owner()`: owner `postgres`, SECURITY DEFINER, proconfig and body md5 as read live on 2026-12-05.
- **The app.** Nothing in the Command Center, the worker or the MCP server calls these six today, so no screen changes.
- **Undo.** [`docs/sql/rollback_0289_spend_controls_second_factor.sql`](sql/rollback_0289_spend_controls_second_factor.sql)
  (owner-applied, one DO block): checks every body first, takes 0289's marked lines back out of each body read with
  `pg_get_functiondef`, and asserts the original md5s, owner, setting and grants before it ends.
- Lab: `tests/security/test_sec_owner_writes_aal_0289.py`, `tests/security/test_sec_breach_owner_writes_aal_0289.py`. Unit:
  `tests/test_spend_controls_second_factor_migration.py`.

## 0287 — Film Studio switch asked again when a take is sent

Apply [0287](../supabase/migrations/0287_film_switch_at_submit.sql) after 0124, 0171 and 0198, and **after 0273 and 0285 when
those are applied** (number order; it is on hold with that queue). The file has no `begin`/`commit` (Atlas's rule for every
migration): its guard (the prerequisites) runs first and everything after it is idempotent, so applying it twice is a no-op.
The SQL editor runs the pasted file as one transaction.

- **What changes, live on apply.** `advance_creative_job(job, worker, 'submitting')` refuses a Film Studio take's job
  (`creative_jobs.film_take_id` set) that is this worker's, running and not yet sent, while `film_studio_on_for(org)` is false
  (the platform's or the organization's switch). The word is `film_take_job`'s own: `film_studio_disabled`, NS409, "Film Studio is
  switched off: no new take is sent". The call writes nothing, so the job stays unsent. The worker shipped with this PR reads the
  word and ends the take at once with `film_studio_off` (charged 0, its retry never begun, the segment settles `film_studio_off`
  and the rest of the hold is returned), as it does for `film_take_job`'s refusal. A worker deployed before this PR reads the
  refusal as the database out of reach and leaves the claim; the next claim's `film_take_job` then ends the take the same way.
  Nothing is sent either way, so the migration may be applied before or after the worker is deployed. Ledger BR-0198-01.
- **What does not change.** Every job without `film_take_id` (Studio, API, workflows, connected apps) is advanced as before. A
  film job whose submit already began, or whose task id is stored, is polled and settled as before (0198, #1013).
- **How.** Two marked hunks. The first (`-- 0287 film studio switch at submit {` ... `-- } 0287`) is inserted right after
  0124's model switch gate, found by that gate's last four lines, so a switched-off film is refused before anything else is
  asked. The second (`-- 0287 lock recheck {` ... `-- } 0287 lock recheck`) asks the switch again under the job's row lock,
  right before 0124 marks the job sent (found by that update's three lines): a switch committed while the call waited on the
  lock is seen (Breach on #1286, ledger BR-0287-01). If an anchor is not found exactly once, the file stops and says to compare
  the live body with `0124_model_switch.sql`. A hunk is placed only when its opening marker is absent; present and intact (byte
  for byte) it is skipped (a body with only the first draft's hunk gets the second); present but altered, the file refuses,
  names `advance_creative_job` and changes nothing. The end state checks each hunk is there once, in its place.
- **With 0273.** 0273 puts its hunk before the job lock line, which this file does not touch, and this file's anchor is 0124's
  gate, which 0273 does not touch. Either order applies; this hunk comes first in the body, so a switched-off film is refused
  before the vendor balance gate is asked. 0273's rollback still takes its own hunk out cleanly with this one in place.
- **Verify.** Run the block at the end of the file (every column true). Its second query lists film jobs that are running, not
  sent, in organizations that are switched off now: each would be refused at 'submitting'.
- **Undo.** `docs/sql/rollback_0287_film_switch_at_submit.sql` (owner-applied; no `begin`/`commit`, guard first, idempotent: run
  twice it changes nothing) takes out each hunk that is there intact, byte for byte as 0287 wrote it, and gives back the body
  0287 patched byte for byte (0124's, with 0273's hunk where applied). If a 0287 marker is there but its hunk is altered or
  doubled, it refuses, names the function and changes nothing. Run it before replaying or rolling back 0124 (0124 refuses any other `advance_creative_job`).
- **Lab.** `tests/security/test_sec_film_studio_off_lab.py::test_switch_off_after_the_worker_asked_and_before_submitting_sends_nothing_to_the_vendor`
  (failing first on main: the key frame reached the vendor) and `tests/security/test_sec_film_switch_at_submit_0287.py` (the
  refusal and its word, nothing written, another worker, a job already sent, the platform switch, replay, rollback byte for
  byte with and without 0273's hunk in either order, a drifted body refused) and
  `tests/security/test_sec_breach_0287_film_switch_races.py` (Breach: the switch going off while 'submitting' waits on the job
  lock, concurrent 'submitting', no settings row, members, and the real 0273 when its file is reachable).
- **Requires** 0036, 0124, 0171 and 0198.

## The quote refuses what the worker would refuse before the vendor call (0272)

0272 (`0272_param_parity.sql`, stream S9) is **live on apply**. It writes no row, grants nothing and prices nothing differently. It
refuses more requests at the quote, before anything is held, and it picks a Film clip length the clip model really makes.

- **What it does.** It changes two functions by text, at named anchors. The file opens no transaction of its own: the Supabase
  GitHub integration applies it on merge as ONE implicit transaction with its version row (supabase/cli#6224), so a failed end
  state undoes every hunk and no version row is written. The guard runs first, and each hunk skips itself when already present, so
  a rerun completes. Nobody applies it by hand; the rollback (`docs/sql/rollback_0272_param_parity.sql`) is owner-applied and keeps
  its own `begin` / `commit`.
  - `creative_price`: one marked hunk before 0155's shape check. It reads six registry fields from the model's synced `spec`:
    - `aspect_ratios_by_capability.<cap> = []` (an explicit empty list: the clip keeps the picture's own shape) refuses any shape;
    - `limits.durations_s_by_capability` and `limits.durations_s_by_resolution` refuse a length the model does not make for that
      tool, or at that resolution (none named = `default_resolution`, the one the job is stored with);
    - `inputs.end_frame_required` refuses an i2v without `end_asset_id`;
    - `inputs.voice_required` refuses a job without a voice of the account (20 letters and digits);
    - blank words, the worker's own test (`modules/model_registry.is_blank`: white space and zero-width characters only), refuse
      with `prompt_required` where the model lists the tool in `inputs.prompt_required`, else with `invalid_params` ("prompt is
      required: …") whenever a prompt is sent, and with "region N: words are required" for each region of a region edit. Before
      0272 the database tested blank with `btrim()`, which removes U+0020 only (Breach BR-0272-01).
    - a rule field present with the wrong JSON type refuses as `model_not_sellable` ("its registry row is malformed"): it is never
      read as "no rule". The worker raises on the same row (`MalformedRegistryRow`).
    Every other refusal answers `invalid_params`. The web route answers `prompt_required` 422, as it already did for minimax-h3;
    the API and MCP answer `invalid_params` with the detail; Film shows it on the scene's line.
  - `film_price`: three marked hunks on 0269's body (0264's, with its three hunks for a scene's sound and lines, plus 0269's assembly hunk). They compose:
    a dialogue scene's clip is priced through the same length choice; only its prompt differs (0264).
    - The clip length is picked from what the clip model makes for an animated picture at the clip's resolution (the clip's, else
      the film's, else the model's default): `limits.durations_s_by_capability.i2v`, else `durations_s`, narrowed by
      `limits.durations_s_by_resolution`. Before, it was picked from the flat list, and a Luma scene's 10 s line was then refused
      as a bare `invalid_params`. Now a scene that cannot fit is `scene_too_long_for_model`, whose detail names the fix (more shots).
    - A spoken scene (0264's `dialogue`, always one shot) that cannot fit is `dialogue_too_long_for_model` instead: "more shots" is
      no fix for it, so its detail and its en/ru/uz sentence name the two that work (fewer seconds, or a clip model that makes
      longer clips at this resolution). 0272's narrower lengths (Luma i2v, LTX Fast at 4k) made this reachable. The Start dialog
      offers `fix_and_requote` for it (`START_REMEDIES`).
    - A narration whose voice model needs a voice of the account, without one, is `voice_not_set` (en/ru/uz copy already there).
  A spec without these fields is quoted exactly as before. `creative_params_problem` is not touched.
- **Why.** docs/studio/S9_PARAM_PARITY.md measured requests that the quote accepted and the worker then refused (`bad_request`,
  charged 0) after the person pressed Create; two were live failures on minimax-h3. Each was a rule an adapter applied in code that
  the registry did not state. The registry now states each one, and the worker (`ModelEntry.problems`), the quote, Film and the
  Studio form read the same field (the form and the Brain through `lib/creative/clip-lengths.ts` `durationsFor`).
- **Order (enforced).** Apply after 0228, 0265 and 0269 (on 0264). 0259 and 0260 may be on or off: they patch `creative_params_problem`, which 0272
  does not read. Then run the registry `--sync` (`python tools/probe_models.py --sync`). The guard reads 0248's fold (comments
  stripped, then white space folded), requires both functions to be owned by `postgres` (BR-0243-02), and accepts only:

  | Function | Base | Before | After |
  | :-- | :-- | :-- | :-- |
  | `creative_price` | A: 0228 (live on 2026-12-04; raw `aee9d80290ab44eeda846912307c6c0b`) | `1a684c0853ea1851223265336c09cc85` | `14dc7b4af8b57e8f7966c41bab81bcab` |
  | `creative_price` | B: 0228 + 0265 (main's chain) | `41f905d22c0af2b950ad856f8d8d4a7e` | `8ee9d2a9e5bbaf3a38f80a887fbb5a87` |
  | `film_price` | 0269, on 0264 (raw `7ea1a432cd48729599e76cc54d72ede9`; white-space fold `85ff1a8832b36d0beee2672c4a7c2229`) | `a790409533c05c7f2f33141d9e94982c` | `19ced4701e60e13d3bd0b259d1958e3a` (raw `7b537f35177709b01ea456e62ec19519`; white-space fold `7545c8aece30471115e7657bd857fbd7`) |

  Its own result on a replay changes nothing. On any other body, or another owner, it refuses and prints the md5 or the owner.
  **Live order: 0265, then 0272** (base B). 0265's own guard reads 0228's exact body, so it never goes on after 0272. 0277 replaces
  `film_check_model` only. `film_price`'s only base is 0269's (0264's plus 0269's assembly hunk, live); 0264's alone is refused. On base B the white-space fold the lab reads is
  `8d0957652bcf8df30fdbb2b7cb81b271` before (raw `f26188fd4071cc9a8991a1160a505706`) and `3557bf00a17b7a52d5bd31da611ef9e9` after
  (raw `2fd93517ff0e9b03cd2f1a7807c912dc`).
- **Sync and migration, in either order.** Neither order is a silent fallback or a charged failure:
  - **Sync first, 0272 later.** The Studio form reads the new fields at once (`sellable_models` projects `inputs` and `limits` whole),
    and so do the Brain's film planner and the Models page. The form stops offering a Luma picture animation longer than 5 s and
    LTX Fast's 12 to 20 s at 1440p and 4k; it asks for Pikaframes' last picture and for words on LTX before it shows a price.
    wan-2.7 is no longer offered for image-to-video: its row loses `i2v`, so the quote answers `model_not_sellable` for it. Until
    0272 is applied, a request that does not come through the form (MCP, `/v1/creative`, Film, a workflow) is quoted as today; the
    worker refuses it before the vendor call with nothing charged, and the hold is released. That is today's behaviour.
  - **0272 first, sync later.** The hunks find none of the fields, so every quote is what it was, except that white-space words are
    refused at once (they need no field). Once the sync runs, the quote refuses each case before the hold.
- **Rollback.** `docs/sql/rollback_0272_param_parity.sql` (owner-applied, one transaction, backslash-free). Each function is undone
  on its own, only from 0272's body owned by postgres: it removes exactly the text 0272 changed and checks that what remains is the
  base (A, B, or 0269's `film_price`). A body that is not 0272's is left alone with a notice; another owner is refused. After it,
  the quote is 0228's (or 0265's) again: the cases above are quoted and held, then refused by the worker with nothing charged.
- **Without the rollback.** The hunks stay. They refuse only what the synced `spec` states, plus white-space words. A sync of a
  registry without these fields makes the field rules inert.
- **Lab.**
  - `tests/security/test_sec_param_parity.py` holds the quote and the worker to each other across the whole registry (3892 cases
    on 2026-12-04), with the worker measured up to its HTTP transport (the session is stubbed, so an adapter's own submit checks
    count). It also covers apply, replay, drift, owner, a failed end state, base B (main's chain, 0265 in it) and
    base A (0265 taken off with its own rollback), and the rollback on each, byte for byte.
  - `tests/security/test_sec_breach_0272_param_parity.py` (Breach) and `tests/security/test_sec_param_parity_film.py` (Film).
  - `sec_db.take_off_0272` and `put_back_0272` run inside the 0228 / 0265 chain and the 0239 / 0264 chain: `take_off_0265` and
    `take_off_0264` and `take_off_0269` (so `take_off_0228` and `take_off_0239`) take 0272 off first, `rollback_0265_body` and
    `rollback_0264_if_on` start with its rollback, and `put_back_0265` and `put_back_0269` (which `put_back_0264` ends with) put it
    back once both bases are on. 0272 is last in `ON_0156`, `ON_0139` and `ON_0124`.
  - Static: `tests/test_param_parity_migration.py` rebuilds 0228's `creative_price` and 0269's `film_price` (0264's plus 0269's hunk) from their own files,
    applies the hunks and checks every md5. `tests/test_param_parity_registry.py` pins the worker's reading.
- **Verify** (the SQL editor): the query at the end of the file. Every column should read true.
