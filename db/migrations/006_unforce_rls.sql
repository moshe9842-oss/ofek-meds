-- Re-run safety: if an earlier deploy forced RLS, turn FORCE off so the
-- migrating IAM owner can seed and administer ofek_test. App access still
-- goes through ENABLE ROW LEVEL SECURITY because the app role is not the owner.
ALTER TABLE houses NO FORCE ROW LEVEL SECURITY;
ALTER TABLE residents NO FORCE ROW LEVEL SECURITY;
ALTER TABLE medications NO FORCE ROW LEVEL SECURITY;
ALTER TABLE notes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE stock NO FORCE ROW LEVEL SECURITY;
ALTER TABLE prescriptions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE signed_forms NO FORCE ROW LEVEL SECURITY;
ALTER TABLE permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE change_log NO FORCE ROW LEVEL SECURITY;
ALTER TABLE access_log NO FORCE ROW LEVEL SECURITY;
