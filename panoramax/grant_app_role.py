"""Grant DML-only privileges on Panoramax objects to the runtime database role.

Runs as a Zerops initCommand AFTER `panoramax_backend db upgrade`, using the
database owner connection (never the superuser). Idempotent, so tables and
sequences created by future Panoramax migrations receive grants on the deploy
that introduces them.

Yoyo internal tables (`_yoyo_*` and `yoyo_lock`) are revoked and never granted
to the runtime role; runtime runs with DB_CHECK_SCHEMA=false.

Environment:
  PANO_DB_MIGRATE_URL  database owner URL (${db_connectionString})
  PANO_DB_APP_USER     runtime DML-only role name (`pano_app`)
"""

import os
import sys

import psycopg
from psycopg import sql

OWNED_RELATIONS_SQL = """
SELECT c.relname, c.relkind
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
  AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
  AND NOT EXISTS (
    SELECT 1 FROM pg_depend d
    WHERE d.classid = 'pg_class'::regclass
      AND d.objid = c.oid
      AND d.deptype = 'e'
  )
ORDER BY c.relname
"""


def is_yoyo_internal(name: str) -> bool:
    return name.startswith("_yoyo_") or name == "yoyo_lock"


def apply_grants(conn, app_user: str) -> int:
    dbname, owner = conn.execute("SELECT current_database(), current_user").fetchone()
    if app_user == owner:
        print(
            f"grant_app_role: PANO_DB_APP_USER ({app_user!r}) must differ from owner ({owner!r})",
            file=sys.stderr,
        )
        return 1

    if conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", [app_user]).fetchone() is None:
        print(
            f"grant_app_role: role {app_user!r} does not exist; create it with panoramax/role.postgres.sql (Docs/infra.md)",
            file=sys.stderr,
        )
        return 1

    role_ident = sql.Identifier(app_user)
    counts = {"tables": 0, "views": 0, "sequences": 0, "excluded": 0}

    with conn.transaction():
        conn.execute(sql.SQL("GRANT CONNECT, TEMP ON DATABASE {} TO {}").format(sql.Identifier(dbname), role_ident))
        conn.execute(sql.SQL("GRANT USAGE ON SCHEMA public TO {}").format(role_ident))
        conn.execute(sql.SQL("REVOKE CREATE ON SCHEMA public FROM {}").format(role_ident))

        rows = conn.execute(OWNED_RELATIONS_SQL).fetchall()
        for relname, relkind in rows:
            kind = relkind.decode() if isinstance(relkind, (bytes, bytearray)) else str(relkind)
            target = sql.SQL("public.{}").format(sql.Identifier(relname))
            if kind == "S":
                conn.execute(sql.SQL("REVOKE ALL ON SEQUENCE {} FROM {}").format(target, role_ident))
                if is_yoyo_internal(relname):
                    counts["excluded"] += 1
                    continue
                conn.execute(sql.SQL("GRANT USAGE, SELECT ON SEQUENCE {} TO {}").format(target, role_ident))
                counts["sequences"] += 1
            else:
                conn.execute(sql.SQL("REVOKE ALL ON TABLE {} FROM {}").format(target, role_ident))
                if is_yoyo_internal(relname):
                    counts["excluded"] += 1
                    continue
                if kind in ("r", "p"):
                    conn.execute(
                        sql.SQL("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE {} TO {}").format(target, role_ident)
                    )
                    counts["tables"] += 1
                else:
                    conn.execute(sql.SQL("GRANT SELECT ON TABLE {} TO {}").format(target, role_ident))
                    counts["views"] += 1

    print(
        f"grant_app_role: {app_user} granted "
        f"{counts['tables']} table(s), {counts['views']} view(s), {counts['sequences']} sequence(s) "
        f"({counts['excluded']} yoyo internal object(s) excluded)"
    )
    return 0


def main() -> int:
    url = os.environ.get("PANO_DB_MIGRATE_URL", "").strip()
    app_user = os.environ.get("PANO_DB_APP_USER", "").strip()
    if not url or not app_user:
        print("grant_app_role: PANO_DB_MIGRATE_URL and PANO_DB_APP_USER are required", file=sys.stderr)
        return 1

    with psycopg.connect(url) as conn:
        return apply_grants(conn, app_user)


if __name__ == "__main__":
    sys.exit(main())
