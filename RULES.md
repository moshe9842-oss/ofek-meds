# Rules for Ofek meds / kardex

This system holds sensitive medical data of minors. These rules apply to every change.

1. **Tests on every change.** Run `npm test` before considering a change done. Unit, integration, and migration tests must pass.
2. **Sample data only until owner approval.** Do not load real resident data into a development, test, or review database. Use `tests/data/sample-sheets.json` or newly generated synthetic rows. Production copy into `ofek_prod` is an owner-run Cloud Shell step after explicit go-live approval.
3. **Separate test database.** Use `ofek_test` (or a local database) for development and automated tests. Never point tests at `ofek_prod`.
4. **No secrets in code.** Database passwords, `DATA_API_SECRET`, `SESSION_SECRET`, Microsoft client secrets, and refresh tokens live in Script Properties, Secret Manager, or local environment variables. Never commit them.
5. **Daily backups.** Cloud SQL automated backups must stay enabled, with a written restore procedure. Keep access-log and change-log rows for at least 24 months.
6. **No hard deletes of clinical records.** Residents, medications, notes, stock, prescriptions, and signed-form metadata are deactivated (`removed`), never deleted by the application.
7. **Append-only logs.** The application role has no `UPDATE` or `DELETE` on `change_log` or `access_log`.
8. **Fail closed on permissions.** A signed-in user who is not listed in `permissions` sees nothing. An empty houses cell means no houses.
9. **Do not deploy or touch live systems from a development task** unless the owner explicitly asks. Do not connect to Cloud SQL without credentials supplied by the owner. Production cutover scripts are prepared in the repository and run only by the owner.
10. **Keep the staff PWA contract.** Screens, URLs, and request shapes stay the same unless a change is strictly required.
