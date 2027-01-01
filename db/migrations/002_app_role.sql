-- Least-privilege grants for the built-in Cloud SQL user ofek_app.
-- Run as a Cloud SQL admin (postgres / cloudsqlsuperuser) AFTER 001_schema.sql.
-- ofek_app currently has cloudsqlsuperuser; this script removes that and grants only what the app needs.
-- The password stays in Secret Manager / Script Properties, never in this file.
--
-- Cloud SQL (run once per database: ofek_prod and ofek_test):
--   GRANT CONNECT ON DATABASE ofek_prod TO ofek_app;
--   GRANT CONNECT ON DATABASE ofek_test TO ofek_app;
-- Then \c into that database and run the GRANT/REVOKE statements below.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofek_app') THEN
    CREATE ROLE ofek_app LOGIN PASSWORD 'local-only-not-for-cloud';
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cloudsqlsuperuser') THEN
    EXECUTE 'REVOKE cloudsqlsuperuser FROM ofek_app';
  END IF;
EXCEPTION WHEN undefined_object THEN
  NULL;
END
$$;

ALTER ROLE ofek_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER ROLE ofek_app SET row_security = on;

GRANT USAGE ON SCHEMA public TO ofek_app;

GRANT SELECT, INSERT, UPDATE ON houses, residents, medications, notes, stock, prescriptions, signed_forms, permissions TO ofek_app;
GRANT SELECT, INSERT ON change_log, access_log TO ofek_app;
GRANT USAGE, SELECT ON SEQUENCE change_log_id_seq, access_log_id_seq TO ofek_app;
GRANT SELECT ON schema_migrations TO ofek_app;

REVOKE DELETE, TRUNCATE ON houses, residents, medications, notes, stock, prescriptions, signed_forms, permissions FROM ofek_app;
REVOKE UPDATE, DELETE, TRUNCATE ON change_log, access_log FROM ofek_app;

GRANT EXECUTE ON FUNCTION app_email() TO ofek_app;
GRANT EXECUTE ON FUNCTION app_is_owner() TO ofek_app;
GRANT EXECUTE ON FUNCTION app_house_allowed(TEXT) TO ofek_app;
GRANT EXECUTE ON FUNCTION forbid_log_mutation() TO ofek_app;
