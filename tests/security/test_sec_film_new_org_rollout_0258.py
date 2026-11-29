"""The Film opt-in follows workspace creation and leaves the paid gate independent."""

import pytest

from sec_db import ANON, MIGRATION_0258, ROLLBACK_0258, SERVICE, _owner_rollback, acting


SET_DEFAULT = "select public.set_film_studio_new_orgs_enabled(%s)"
FLAG = "select film_studio_enabled from public.org_film_settings where org_id = %s"


@pytest.fixture
def db(conn):
    with conn.transaction(force_rollback=True):
        yield conn


def create_workspace(conn, actor, name):
    with acting(conn, actor, commit=True) as user:
        org = user.value("select public.create_organization(%s)", [name])
    # The test has an outer transaction around the committed signup savepoint.
    conn.execute("reset role")
    conn.execute("select set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.role', '', true)")
    return org


def set_default(conn, enabled):
    return conn.execute(SET_DEFAULT, [enabled]).fetchone()[0]


def test_signup_is_off_by_default_and_opt_in_only_affects_future_workspaces(db, sc):
    old = create_workspace(db, sc.alice.actor, "Film before opt-in")
    db.execute("select public.set_org_film_studio_enabled(%s, false)", [sc.alice.org])
    db.execute("select public.set_org_film_studio_enabled(%s, true)", [sc.bob.org])
    assert db.execute(FLAG, [old]).fetchone() is None

    assert set_default(db, True) == {"ok": True, "enabled": True, "changed": True}
    assert set_default(db, True) == {"ok": True, "enabled": True, "changed": False}
    assert db.execute(FLAG, [old]).fetchone() is None
    assert db.execute(FLAG, [sc.alice.org]).fetchone() == (False,)
    assert db.execute(FLAG, [sc.bob.org]).fetchone() == (True,)
    assert db.execute("select detail from public.security_events where kind = 'film_studio.new_orgs_enabled'").fetchall() == [
        ({"from": False, "to": True, "via": "sql_editor"},)
    ]

    with acting(db, sc.alice.actor) as user:
        rolled_back = user.value("select public.create_organization('Cancelled signup')")
        assert user.value(FLAG, [rolled_back]) is True
    assert db.execute("select id from public.organizations where id = %s", [rolled_back]).fetchone() is None
    assert db.execute(FLAG, [rolled_back]).fetchone() is None

    org = create_workspace(db, sc.alice.actor, "Film after opt-in")
    assert db.execute(FLAG, [org]).fetchone() == (True,)
    with acting(db, sc.alice.actor) as user:
        assert user.value(FLAG, [org]) is True
        assert user.value("select role from public.org_members where org_id = %s and user_id = auth.uid()", [org]) == "owner"
    with acting(db, sc.bob.actor) as user:
        assert user.rows(FLAG, [org]) == []
    with acting(db, SERVICE) as worker:
        assert worker.value("select public.film_studio_on_for(%s)", [org]) is False
    db.execute("select public.set_film_studio_enabled(true)")
    with acting(db, SERVICE) as worker:
        assert worker.value("select public.film_studio_on_for(%s)", [org]) is True
    db.execute("select public.set_org_film_studio_enabled(%s, false)", [org])
    db.execute("update public.organizations set name = 'Renamed workspace' where id = %s", [org])
    with acting(db, SERVICE) as worker:
        assert worker.value("select public.film_studio_on_for(%s)", [org]) is False
    assert set_default(db, False)["changed"] is True
    assert db.execute(FLAG, [sc.bob.org]).fetchone() == (True,)
    assert db.execute(FLAG, [create_workspace(db, sc.alice.actor, "Film after pausing rollout")]).fetchone() is None


def test_trusted_provisioning_reapply_and_rollback_keep_workspace_decisions(db):
    assert set_default(db, True)["changed"] is True
    db.execute(MIGRATION_0258.read_text())
    org = db.execute("insert into public.organizations (name, slug) values ('Trusted workspace', 'film-rollout-trusted') returning id").fetchone()[0]
    assert db.execute(FLAG, [org]).fetchone() == (True,)

    _owner_rollback(db, ROLLBACK_0258)
    assert db.execute(FLAG, [org]).fetchone() == (True,)
    after = db.execute("insert into public.organizations (name, slug) values ('After rollback', 'film-rollout-back') returning id").fetchone()[0]
    assert db.execute(FLAG, [after]).fetchone() is None
    assert db.execute("select count(*) from public.security_events where kind = 'film_studio.new_orgs_enabled'").fetchone() == (1,)

    db.execute(MIGRATION_0258.read_text())
    assert set_default(db, False)["changed"] is False
    assert db.execute(FLAG, [org]).fetchone() == (True,)


def test_only_sql_editor_can_change_the_rollout_default(db, sc):
    for actor in (ANON, SERVICE, sc.alice.actor, sc.operator):
        with acting(db, actor) as caller:
            assert caller.run(SET_DEFAULT, [True]).sqlstate == "42501"
    assert db.execute("select new_orgs_enabled from public.film_studio_settings where id").fetchone() == (False,)
