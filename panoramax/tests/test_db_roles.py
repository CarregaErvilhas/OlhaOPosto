"""Unit and drift tests for Panoramax database role isolation (pano_app)."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml

import bootstrap_db
import grant_app_role
import run_with_db

REPO_ROOT = Path(__file__).resolve().parents[2]
ZEROPS_YML = REPO_ROOT / "zerops.yml"


def _render_sql(query) -> str:
    if hasattr(query, "as_string"):
        return query.as_string(None)
    return str(query)


class FakeCursorResult:
    def __init__(self, rows=None):
        self._rows = list(rows or [])

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)

    def __iter__(self):
        return iter(self._rows)


class FakeTransaction:
    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class FakeConn:
    def __init__(self, handler, server_version: int = 180000):
        self.info = SimpleNamespace(server_version=server_version)
        self._handler = handler
        self.statements: list[tuple[str, object]] = []
        self.in_transaction = False

    def transaction(self):
        return FakeTransaction()

    def execute(self, query, params=None):
        rendered = _render_sql(query)
        self.statements.append((rendered, params))
        return FakeCursorResult(self._handler(rendered, params))


def test_bootstrap_grants_migrate_and_revokes_app_role():
    def handler(sql_text, params):
        if "pg_available_extensions" in sql_text:
            return [("postgis",), ("pg_trgm",), ("uuid-ossp",)]
        if "pg_extension" in sql_text:
            return [("3.6.4",)]
        if "pg_roles" in sql_text:
            assert params == ["pano_app"]
            return [(1,)]
        if "current_database()" in sql_text:
            return [("db",)]
        return []

    conn = FakeConn(handler, server_version=180000)
    assert bootstrap_db.bootstrap(conn, "db", "pano_app") == 0

    rendered = [s for s, _ in conn.statements]
    assert 'CREATE EXTENSION IF NOT EXISTS "postgis"' in rendered
    assert 'CREATE EXTENSION IF NOT EXISTS "pg_trgm"' in rendered
    assert 'CREATE EXTENSION IF NOT EXISTS "uuid-ossp"' in rendered
    assert 'GRANT SET ON PARAMETER session_replication_role TO "db"' in rendered
    assert 'REVOKE SET ON PARAMETER session_replication_role FROM "pano_app"' in rendered
    assert 'ALTER DATABASE "db" SET timezone TO \'UTC\'' in rendered


def test_bootstrap_skips_revoke_when_app_role_absent():
    def handler(sql_text, params):
        if "pg_available_extensions" in sql_text:
            return [("postgis",), ("pg_trgm",), ("uuid-ossp",)]
        if "pg_extension" in sql_text:
            return [("3.6.4",)]
        if "pg_roles" in sql_text:
            return []
        if "current_database()" in sql_text:
            return [("db",)]
        return []

    conn = FakeConn(handler, server_version=180000)
    assert bootstrap_db.bootstrap(conn, "db", "pano_app") == 0

    rendered = [s for s, _ in conn.statements]
    assert 'GRANT SET ON PARAMETER session_replication_role TO "db"' in rendered
    assert not any("REVOKE SET ON PARAMETER" in s for s in rendered)


def test_bootstrap_rejects_missing_extension_and_old_postgis():
    missing_conn = FakeConn(lambda sql_text, _: [("postgis",)] if "pg_available_extensions" in sql_text else [])
    assert bootstrap_db.bootstrap(missing_conn, "db", "pano_app") == 1

    def old_postgis_handler(sql_text, _):
        if "pg_available_extensions" in sql_text:
            return [("postgis",), ("pg_trgm",), ("uuid-ossp",)]
        if "pg_extension" in sql_text:
            return [("3.3.5",)]
        return []

    old_conn = FakeConn(old_postgis_handler)
    assert bootstrap_db.bootstrap(old_conn, "db", "pano_app") == 1


def test_grant_app_role_refuses_owner_or_missing_role():
    same_owner = FakeConn(lambda sql_text, _: [("db", "db")] if "current_database()" in sql_text else [])
    assert grant_app_role.apply_grants(same_owner, "db") == 1

    def missing_role_handler(sql_text, _):
        if "current_database()" in sql_text:
            return [("db", "db")]
        if "pg_roles" in sql_text:
            return []
        return []

    missing_role = FakeConn(missing_role_handler)
    assert grant_app_role.apply_grants(missing_role, "pano_app") == 1


def test_grant_app_role_applies_dml_only_and_excludes_yoyo_tables():
    relations = [
        ("pictures", "r"),
        ("partitioned_items", "p"),
        ("pictures_semantics_aggregated", b"v"),
        ("legacy_matview", "m"),
        ("some_seq", "S"),
        ("_yoyo_migration", "r"),
        ("_yoyo_log", "r"),
        ("_yoyo_version", "r"),
        ("yoyo_lock", "r"),
        ("_yoyo_seq", "S"),
    ]

    def handler(sql_text, params):
        if "current_database()" in sql_text:
            return [("db", "db")]
        if "SELECT 1 FROM pg_roles" in sql_text:
            assert params == ["pano_app"]
            return [(1,)]
        if "FROM pg_class c" in sql_text:
            return relations
        return []

    conn = FakeConn(handler)
    assert grant_app_role.apply_grants(conn, "pano_app") == 0

    rendered = [s for s, _ in conn.statements]
    assert 'GRANT CONNECT, TEMP ON DATABASE "db" TO "pano_app"' in rendered
    assert 'GRANT USAGE ON SCHEMA public TO "pano_app"' in rendered
    assert 'REVOKE CREATE ON SCHEMA public FROM "pano_app"' in rendered

    assert 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."pictures" TO "pano_app"' in rendered
    assert 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."partitioned_items" TO "pano_app"' in rendered
    assert 'GRANT SELECT ON TABLE public."pictures_semantics_aggregated" TO "pano_app"' in rendered
    assert 'GRANT SELECT ON TABLE public."legacy_matview" TO "pano_app"' in rendered
    assert 'GRANT USAGE, SELECT ON SEQUENCE public."some_seq" TO "pano_app"' in rendered

    for internal in ("_yoyo_migration", "_yoyo_log", "_yoyo_version", "yoyo_lock"):
        assert f'REVOKE ALL ON TABLE public."{internal}" FROM "pano_app"' in rendered
        assert not any(s.startswith("GRANT ") and f'"{internal}"' in s for s in rendered)
    assert 'REVOKE ALL ON SEQUENCE public."_yoyo_seq" FROM "pano_app"' in rendered
    assert not any(s.startswith("GRANT ") and '"_yoyo_seq"' in s for s in rendered)


def test_run_with_db_build_env_strips_privileged_vars():
    base = {
        "PATH": "/usr/bin",
        "PANO_DB_SUPERUSER_URL": "postgresql://super@db/db",
        "PANO_DB_MIGRATE_URL": "postgresql://owner@db/db",
        "DB_APP_URL": "postgresql://pano_app@db/db",
        "DB_URL": "postgresql://stale@db/db",
    }

    app_env = run_with_db.build_env("app", base)
    assert app_env["DB_URL"] == "postgresql://pano_app@db/db"
    assert app_env["PATH"] == "/usr/bin"
    for secret_var in ("PANO_DB_SUPERUSER_URL", "PANO_DB_MIGRATE_URL", "DB_APP_URL"):
        assert secret_var not in app_env

    mig_env = run_with_db.build_env("migrate", base)
    assert mig_env["DB_URL"] == "postgresql://owner@db/db"
    for secret_var in ("PANO_DB_SUPERUSER_URL", "PANO_DB_MIGRATE_URL", "DB_APP_URL"):
        assert secret_var not in mig_env


def test_run_with_db_build_env_fails_closed():
    only_privileged = {
        "PANO_DB_SUPERUSER_URL": "postgresql://super@db/db",
        "PANO_DB_MIGRATE_URL": "postgresql://owner@db/db",
    }
    with pytest.raises(ValueError, match="DB_APP_URL"):
        run_with_db.build_env("app", only_privileged)
    with pytest.raises(ValueError, match="DB_APP_URL"):
        run_with_db.build_env("app", {"DB_APP_URL": "   "})
    with pytest.raises(ValueError, match="PANO_DB_MIGRATE_URL"):
        run_with_db.build_env("migrate", {"DB_APP_URL": "postgresql://pano_app@db/db"})
    with pytest.raises(ValueError, match="unknown mode"):
        run_with_db.build_env("superuser", only_privileged)


def test_zerops_yml_enforces_db_role_isolation():
    cfg = yaml.safe_load(ZEROPS_YML.read_text(encoding="utf-8"))
    run = next(s["run"] for s in cfg["zerops"] if s["setup"] == "pano")
    env = run["envVariables"]

    assert "DB_URL" not in env
    assert env["PANO_DB_MIGRATE_URL"] == "${db_connectionString}"
    assert env["PANO_DB_MIGRATE_USER"] == "${db_user}"
    assert env["PANO_DB_APP_USER"] == "pano_app"
    assert str(env["DB_CHECK_SCHEMA"]).lower() == "false"

    init_cmds = run["initCommands"]
    assert len(init_cmds) == 3
    assert "bootstrap_db.py" in init_cmds[0]
    assert "run_with_db.py migrate" in init_cmds[1] and "db upgrade" in init_cmds[1]
    assert "env -u PANO_DB_SUPERUSER_URL" in init_cmds[1] and "-u DB_APP_URL" in init_cmds[1]
    assert "grant_app_role.py" in init_cmds[2]
    assert "env -u PANO_DB_SUPERUSER_URL" in init_cmds[2] and "-u DB_APP_URL" in init_cmds[2]

    for entry in run["startCommands"]:
        cmd = entry["command"]
        assert "-u PANO_DB_SUPERUSER_URL" in cmd
        assert "-u PANO_DB_MIGRATE_URL" in cmd
        assert "run_with_db.py app" in cmd

    for entry in run["crontab"]:
        cmd = entry["command"]
        assert "-u PANO_DB_SUPERUSER_URL" in cmd
        assert "-u PANO_DB_MIGRATE_URL" in cmd
        assert "run_with_db.py app" in cmd
