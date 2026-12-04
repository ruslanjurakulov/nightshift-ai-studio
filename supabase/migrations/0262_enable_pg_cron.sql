-- 0262: pg_cron, as a file, so the migrations directory matches what the live project has applied.
--
-- WHY. pg_cron was enabled on the live project on 27 Nov through a migration recorded only in the database
-- (schema_migrations version 20261127124450, name enable_pg_cron) and never committed. Supabase's Preview check then
-- refuses every branch with "Remote migration versions not found in local migrations directory". This file is that
-- step, committed; once it is on main the live row is renamed to version 0262 (an owner/operator step, not this file),
-- and the two agree again.
--
-- WHAT IT DOES. Installs pg_cron the way Supabase's own install guide does (supabase.com/docs/guides/cron/install):
--   create extension pg_cron with schema pg_catalog;
--   grant usage on schema cron to postgres;
--   grant all privileges on all tables in schema cron to postgres;
-- It schedules NOTHING. The jobs that want pg_cron were all written to skip, with a NOTICE, when it is absent, and to
-- schedule themselves when it is present: 0034 (nightshift-expire-credit-lots), 0111 (nightshift-expire-credit-reservations),
-- 0164 (nightshift-public-site-stats), 0165 (nightshift-referral-settle) and 0212 (nightshift-film-sweep). On a database
-- built by replaying every file in order (a Preview branch, a local reset) those files run before this one, so each
-- prints its NOTICE and creates no job; none of them fails. A job is turned on deliberately, by applying its own file
-- again (each is idempotent: unschedule-then-schedule) or by running its one-line cron.schedule, never as a side effect
-- of installing the extension: a Preview branch that starts sweeping credit holds on its own is not something a replay
-- should do quietly.
--
-- WHERE pg_cron IS NOT AVAILABLE (the security lab's plain postgres:16, which has no pg_cron files), a bare
-- "create extension pg_cron" fails the file with "could not open extension control file". So the install is guarded
-- on pg_available_extensions: available -> installed (and a failure to install fails the file); not available -> a
-- NOTICE, and every earlier file's "pg_cron is not enabled" path stays the truth for that database.
--
-- Additive and idempotent: "if not exists", grants that a replay repeats. No table, function or grant of the public
-- schema is touched. Undo (owner-applied, and it removes every scheduled job with it): drop extension if exists pg_cron;
--
-- APPLY AS ONE TRANSACTION (the Supabase SQL editor, apply_migration, or psql --single-transaction -v ON_ERROR_STOP=1).
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    execute 'create extension if not exists pg_cron with schema pg_catalog';
    execute 'grant usage on schema cron to postgres';
    execute 'grant all privileges on all tables in schema cron to postgres';
  else
    raise notice '%', '0262: pg_cron is not available on this server, so it was not installed; the files that schedule jobs '
      || '(0034, 0111, 0164, 0165, 0212) keep their "not enabled" path here.';
  end if;
end $$;

-- ───────────────────────────────────────────────────────────────────────────
-- Verify (end state; fails the file rather than leaving a half-installed extension)
-- ───────────────────────────────────────────────────────────────────────────
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    if not exists (select 1 from pg_extension where extname = 'pg_cron') then
      raise exception '0262 end state: pg_cron is available but not installed';
    end if;
    if to_regprocedure('cron.schedule(text, text, text)') is null
       or to_regprocedure('cron.unschedule(text)') is null
       or to_regclass('cron.job') is null then
      raise exception '0262 end state: pg_cron is installed but cron.schedule, cron.unschedule or cron.job is missing';
    end if;
  end if;
end $$;

-- Read-only checks after applying (the SQL editor). Expected: one row, installed = true, and the jobs you turned on.
--   select exists (select 1 from pg_extension where extname = 'pg_cron') as installed;
--   select jobname, schedule from cron.job order by jobname;
