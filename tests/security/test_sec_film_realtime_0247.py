"""Film Realtime authorization and committed-change payloads in a disposable PostgreSQL database.

The fixture supplies Supabase's messages/topic/send contract. The subscriber in the hosted service is separate.
"""

import pytest

from sec_db import ANON, REPO, SERVICE, acting

MIGRATION = REPO / "supabase/migrations/0247_film_realtime.sql"
ROLLBACK = REPO / "docs/sql/rollback_0247_film_realtime.sql"


def film(conn, tenant):
    return conn.execute(
        "insert into public.films (org_id, title, source_kind, language, target_seconds, idempotency_key, request_hash) "
        "values (%s, 'Realtime fixture', 'topic', 'en', 60, 'realtime-test', repeat('1',32)) returning id",
        [tenant.org],
    ).fetchone()[0]


def activate_org(conn, tenant):
    conn.execute("insert into public.org_film_settings (org_id, film_studio_enabled) values (%s, true) "
                 "on conflict (org_id) do update set film_studio_enabled = true", [tenant.org])


@pytest.fixture
def realtime(conn):
    with conn.transaction(force_rollback=True):
        if conn.execute("select to_regclass('realtime.messages')").fetchone()[0] is not None:
            pytest.skip("the contract fixture requires a database without a native Realtime schema")
        conn.execute("""
            create schema realtime;
            create table realtime.messages (
              topic text not null, extension text not null, event text, payload jsonb, private boolean default false
            );
            alter table realtime.messages enable row level security;
            grant usage on schema realtime to anon, authenticated;
            grant select, insert on realtime.messages to anon, authenticated;
            -- Broad policies for other features must not admit Film reads or writes.
            create policy baseline_read on realtime.messages for select to anon, authenticated using (true);
            create policy baseline_write on realtime.messages for insert to anon, authenticated with check (true);
            create function realtime.topic() returns text language sql stable as
              $topic$ select nullif(current_setting('realtime.topic', true), '') $topic$;
            create function realtime.send(p jsonb, e text, t text, hidden boolean) returns void language sql as
              $send$ insert into realtime.messages(topic,extension,event,payload,private)
                  values (t,'broadcast',e,p,hidden) $send$;
        """)
        conn.execute(MIGRATION.read_text())
        conn.execute(MIGRATION.read_text())
        yield conn


def test_without_realtime_the_authorized_member_gets_no_topic(conn, sc):
    with conn.transaction(force_rollback=True):
        if conn.execute("select to_regclass('realtime.messages')").fetchone()[0] is not None:
            pytest.skip("this case represents a baseline without Realtime")
        fid = film(conn, sc.alice)
        activate_org(conn, sc.alice)
        with acting(conn, sc.alice.actor) as s:
            assert s.value("select public.film_realtime_topic(%s)", [fid]) is None


def test_only_a_member_of_the_enabled_film_workspace_can_receive_hints(realtime, sc):
    conn = realtime
    fid = film(conn, sc.alice)
    foreign = film(conn, sc.bob)
    activate_org(conn, sc.alice)
    topic = f"film:{fid}"
    foreign_topic = f"film:{foreign}"
    for name, extension in [(topic, "broadcast"), (topic, "presence"), (foreign_topic, "broadcast"),
                            ("film:invalid", "broadcast"), ("unrelated", "broadcast")]:
        conn.execute("insert into realtime.messages(topic, extension) values (%s, %s)", [name, extension])

    with acting(conn, sc.alice.actor) as s:
        assert s.value("select public.film_realtime_topic(%s)", [fid]) == topic
        assert s.value("select public.film_realtime_topic(%s)", [foreign]) is None
        s.value("select set_config('realtime.topic', %s, true)", [topic])
        assert s.rows("select topic, extension from realtime.messages") == [(topic, "broadcast")]
        assert not s.run("insert into realtime.messages(topic,extension) values (%s, 'broadcast')", [topic]).ok
        assert not s.run("insert into realtime.messages(topic,extension) values ('unrelated', 'broadcast')").ok
        assert not s.run("select public.film_realtime_hint()").ok
        s.value("select set_config('realtime.topic', 'film:invalid', true)")
        assert s.rows("select topic from realtime.messages") == []

    activate_org(conn, sc.bob)
    for actor in [sc.bob.actor, sc.stranger, ANON]:
        with acting(conn, actor) as s:
            s.value("select set_config('realtime.topic', %s, true)", [topic])
            assert s.rows("select topic from realtime.messages") == []
            assert not s.run("insert into realtime.messages(topic,extension) values (%s, 'broadcast')", [topic]).ok
            s.value("select set_config('realtime.topic', 'unrelated', true)")
            assert s.rows("select topic from realtime.messages") == [("unrelated",)]
    with acting(conn, SERVICE) as s:
        assert not s.run("select public.film_realtime_topic(%s)", [fid]).ok


def test_a_visible_change_sends_an_empty_private_hint_and_no_heartbeat(realtime, sc):
    conn = realtime
    fid = film(conn, sc.alice)
    activate_org(conn, sc.alice)
    conn.execute("insert into public.film_takes (film_id, org_id, version, shot_index, kind) values (%s, %s, 1, 0, 'narration')",
                 [fid, sc.alice.org])
    conn.execute("insert into public.film_segments (film_id, org_id, n, film_version, quote_id, confirmed_credits, "
                 "assembly_minutes, assembly_unit_credits, assembly_confirmed_credits, idempotency_key, request_hash) "
                 "values (%s, %s, 1, 1, 'fq-1-' || repeat('1',32), 1, 1, 1, 1, 'realtime-segment', repeat('1',32))",
                 [fid, sc.alice.org])
    conn.execute("update public.films set version = 2 where id = %s", [fid])
    conn.execute("update public.film_takes set status = 'running' where film_id = %s", [fid])
    conn.execute("update public.film_segments set assembly_status = 'running' where film_id = %s", [fid])
    conn.execute("update public.film_segments set heartbeat_at = now() where film_id = %s", [fid])
    conn.execute("update public.films set version = 2 where id = %s", [fid])
    assert conn.execute("select topic, extension, event, payload, private from realtime.messages").fetchall() == [
        (f"film:{fid}", "broadcast", "film_changed", {}, True),
    ] * 3

    # Simulate the optional transport failing. A saved project version must still commit.
    conn.execute("drop function realtime.send(jsonb,text,text,boolean)")
    conn.execute("update public.films set version = 3 where id = %s", [fid])
    assert conn.execute("select version from public.films where id = %s", [fid]).fetchone() == (3,)


def test_rollback_keeps_other_realtime_policies_and_the_film(realtime, sc):
    conn = realtime
    fid = film(conn, sc.alice)
    statements = ROLLBACK.read_text().splitlines()
    conn.execute("\n".join(line for line in statements if line.strip() not in {"begin;", "commit;"}))
    assert conn.execute("select to_regprocedure('public.film_realtime_topic(uuid)')").fetchone() == (None,)
    assert conn.execute("select policyname from pg_policies where schemaname = 'realtime' order by policyname").fetchall() == [
        ("baseline_read",), ("baseline_write",),
    ]
    assert conn.execute("select id from public.films where id = %s", [fid]).fetchone() == (fid,)
