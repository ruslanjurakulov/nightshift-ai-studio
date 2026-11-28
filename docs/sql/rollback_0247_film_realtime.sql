-- Remove the private Film change transport. The browser continues polling /live.

begin;
set local lock_timeout = '5s';

drop trigger if exists film_realtime_change on public.films;
drop trigger if exists film_realtime_take_change on public.film_takes;
drop trigger if exists film_realtime_segment_change on public.film_segments;

do $$
begin
  if to_regclass('realtime.messages') is not null then
    drop policy if exists film_realtime_read on realtime.messages;
    drop policy if exists film_realtime_read_scope on realtime.messages;
    drop policy if exists film_realtime_anon_read on realtime.messages;
    drop policy if exists film_realtime_client_send on realtime.messages;
  end if;
end
$$;

drop function if exists public.film_realtime_hint();
drop function if exists public.film_realtime_topic(uuid);

commit;
