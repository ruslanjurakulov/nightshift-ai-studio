begin;

-- The calls table is private. The API can recover an already submitted draft through a narrow, read-only reply.
create schema if not exists brain_private;
revoke all on schema brain_private from public, anon;
grant usage on schema brain_private to authenticated;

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
      when c.outcome = 'pending' then 'pending'
      else 'unanswered'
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

-- Expose only the invoker wrapper to PostgREST. There are no new table grants.
create or replace function public.ai_chat_research_attempt(p_org uuid, p_channel text, p_request_id text)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  select brain_private.ai_chat_research_attempt(p_org, p_channel, p_request_id)
$$;

revoke all on function brain_private.ai_chat_research_attempt(uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function public.ai_chat_research_attempt(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function brain_private.ai_chat_research_attempt(uuid, text, text) to authenticated;
grant execute on function public.ai_chat_research_attempt(uuid, text, text) to authenticated;

commit;
