# קרדקס תרופות — אופק

Staff PWA for medication charts, plus the backend that will store data in Cloud SQL PostgreSQL.

- Frontend files stay at the repository root so GitHub Pages URLs do not change.
- `backend/` is the clasp Apps Script project.
- `app/src/` is the data-access layer and API logic.
- `cloud-run/` is the small data API that talks to PostgreSQL.
- `db/migrations/` is the schema.
- `scripts/` holds migrations and the test runner.
- `tests/` uses synthetic sample data only.

Read `RULES.md` before changing anything. Do not deploy or load real resident data without owner approval.

Test deploy (Cloud Shell, `ofek_test` only): see `docs/TEST_ENVIRONMENT.md`.

Production cutover (owner-run Cloud Shell only): see `docs/PROD_CUTOVER.md`.

```
npm install
npm test
```
