-- Creates (or updates) the DML-only runtime role for Panoramax.
-- Run manually as the database owner (or superuser if CREATEROLE is missing);
-- table and sequence grants are applied on every deploy by grant_app_role.py.
--
--   psql "$MAIN_URL" -v ON_ERROR_STOP=1 -v app_pw="$APP_PW" -f panoramax/role.postgres.sql
--
-- Without SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS, and without
-- CREATE on schema public: cannot create or alter tables, indexes or roles.
-- TEMP is granted because geovisio creates ON COMMIT DROP temporary tables
-- when handling duplicate uploads (pg_temp_* only, never public).
SELECT current_database() AS dbname \gset

SELECT format(
  'CREATE ROLE pano_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
  :'app_pw'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pano_app') \gexec

SELECT format(
  'ALTER ROLE pano_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
  :'app_pw'
) \gexec

GRANT CONNECT, TEMP ON DATABASE :"dbname" TO pano_app;
GRANT USAGE ON SCHEMA public TO pano_app;
REVOKE CREATE ON SCHEMA public FROM pano_app;

-- Panoramax refuses to run against a non-UTC session timezone.
ALTER ROLE pano_app SET timezone = 'UTC';
