-- Least-privilege grants for the built-in user ofek_app (local tests / optional fallback).
-- Cloud SQL has no customer SUPERUSER. Do not change SUPERUSER or REPLICATION attributes.
-- IAM database users are granted separately by scripts/grant-iam-app-user.js.
-- This file is safe to re-run.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofek_app') THEN
    -- Local Postgres only. Cloud SQL already has the built-in ofek_app user.
    CREATE ROLE ofek_app LOGIN PASSWORD 'local-only-not-for-cloud';
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cloudsqlsuperuser')
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofek_app') THEN
    EXECUTE 'REVOKE cloudsqlsuperuser FROM ofek_app';
  END IF;
EXCEPTION WHEN insufficient_privilege OR undefined_object THEN
  RAISE NOTICE 'Could not revoke cloudsqlsuperuser from ofek_app; continuing with table grants.';
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ofek_app') THEN
    RAISE NOTICE 'Role ofek_app is absent; skipping built-in user grants.';
    RETURN;
  END IF;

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
END
$$;
