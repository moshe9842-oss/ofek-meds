-- Run as the owner IAM user after schema migrations, on ofek_test or ofek_prod.
-- Cloud SQL has no customer SUPERUSER. Do not change SUPERUSER attributes.
-- Prefer scripts/grant-iam-app-user.js for the Cloud Run IAM database user.
--
-- Owner IAM user must first receive cloudsqlsuperuser:
--   gcloud sql users assign-roles OWNER_EMAIL --instance=ofek-db --type=cloud_iam_user --database-roles=cloudsqlsuperuser
--
-- App IAM user (PostgreSQL name, no .gserviceaccount.com suffix):
--   ofek-data-api@PROJECT.iam

-- Built-in fallback user, if present:
REVOKE cloudsqlsuperuser FROM ofek_app;
GRANT USAGE ON SCHEMA public TO ofek_app;
GRANT SELECT, INSERT, UPDATE ON houses, residents, medications, notes, stock, prescriptions, signed_forms, permissions TO ofek_app;
GRANT SELECT, INSERT ON change_log, access_log TO ofek_app;
REVOKE UPDATE, DELETE, TRUNCATE ON change_log, access_log FROM ofek_app;
REVOKE DELETE, TRUNCATE ON houses, residents, medications, notes, stock, prescriptions, signed_forms, permissions FROM ofek_app;
