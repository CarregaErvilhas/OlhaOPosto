-- Creates (or updates) the DML-only runtime role for Panoramax.
-- Run manually as the database owner (or superuser if CREATEROLE is missing);
-- table and sequence grants are applied on every deploy by grant_app_role.py.
--
--   psql -h <host> -U <owner> -d <dbname> -v ON_ERROR_STOP=1 -f panoramax/role.postgres.sql
--
-- Takes the role's password from the exported APP_PW and lets psql ask for the
-- owner's, so neither shows up in the process list. \getenv needs psql 15+.
--
-- Without SUPERUSER, CREATEDB, CREATEROLE, REPLICATION or BYPASSRLS, and without
-- CREATE on schema public: cannot create or alter tables, indexes or roles.
-- TEMP is granted because geovisio creates ON COMMIT DROP temporary tables
-- when handling duplicate uploads (pg_temp_* only, never public).
\getenv app_pw APP_PW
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
