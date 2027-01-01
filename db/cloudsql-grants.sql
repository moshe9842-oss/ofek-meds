-- Run as a Cloud SQL admin after schema migrations.
-- Repeat the GRANT/REVOKE block in each database: ofek_prod and ofek_test.
-- ofek_app password is set in Cloud SQL / Secret Manager, never here.

-- 1. Remove elevated membership
REVOKE cloudsqlsuperuser FROM ofek_app;
ALTER ROLE ofek_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
ALTER ROLE ofek_app SET row_security = on;

-- 2. Connect
GRANT CONNECT ON DATABASE ofek_prod TO ofek_app;
GRANT CONNECT ON DATABASE ofek_test TO ofek_app;

-- 3. In each database:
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
