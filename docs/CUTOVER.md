# Cutover notes (not executed in this change)

This repository change does not deploy, does not touch the live Apps Script, and does not connect to Cloud SQL.

See the pull request report for Google Cloud / Apps Script configuration, GRANT SQL, and cutover steps.

## Architecture

- PWA stays on GitHub Pages and keeps posting to the Apps Script `/exec` URL.
- Apps Script runs as the deploying owner, verifies the Google ID token or saved session, then calls a Cloud Run data API in `me-west1`.
- Cloud Run connects to Cloud SQL with the Cloud SQL Node connector and IAM database authentication. The database keeps public IP with no authorized networks. Password auth is only a local fallback.
- Apps Script JDBC is not used: `Jdbc.getCloudSqlConnection` supports Cloud SQL MySQL only, and `Jdbc.getConnection` would require authorizing Google IP ranges.

## Why Session.getActiveUser() is not the identity source

The PWA is hosted on GitHub Pages. After `USER_DEPLOYING`, Apps Script identity is the owner, not the staff member. The existing Google ID token remains the identity source.
