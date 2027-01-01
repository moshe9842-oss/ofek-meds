-- Cloud SQL customers are not SUPERUSER. FORCE ROW LEVEL SECURITY would apply
-- RLS to the table owner (the migrating IAM user) and block schema seed/admin.
-- ENABLE ROW LEVEL SECURITY in 001_schema.sql is enough: the app IAM user is
-- not the table owner, so RLS still applies to Cloud Run.
--
-- If a previous local run already forced RLS, leave it. Local test admin is SUPERUSER.
DO $$
BEGIN
  RAISE NOTICE 'Skipping FORCE ROW LEVEL SECURITY; ENABLE RLS from 001_schema.sql remains in effect.';
END
$$;
