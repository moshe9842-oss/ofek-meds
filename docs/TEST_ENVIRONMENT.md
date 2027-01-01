# Test environment (ofek_test, synthetic data only)

This is the owner-approved next step. It does **not** deploy production and does **not** load real resident data.

The Cloud Shell operator pastes commands. Secret values are generated into Secret Manager and never printed.

## 1. Deploy the test API from Cloud Shell

Sign in to [Google Cloud Shell](https://shell.cloud.google.com) as `moshe@ofek.care`, project `ofek-meds`. Paste:

First run, or a re-run after a partial failure:

```bash
# if the repo is not cloned yet:
git clone -b cursor/cloudsql-postgres-backend-22fd https://github.com/moshe9842-oss/ofek-meds.git
cd ofek-meds

# if the repo is already cloned from the failed run:
cd ~/ofek-meds
git fetch origin cursor/cloudsql-postgres-backend-22fd
git checkout cursor/cloudsql-postgres-backend-22fd
git pull origin cursor/cloudsql-postgres-backend-22fd

bash scripts/deploy-test-cloudshell.sh
```

After the `/health` revision is deployed, the smoke test can be re-run without rebuilding:

```bash
bash scripts/deploy-test-cloudshell.sh --smoke-only
```

The script enables APIs, grants `roles/run.builder` to the default compute service account, creates service accounts, writes `DATA_API_SECRET` into Secret Manager, applies schema and least-privilege grants on **ofek_test only**, seeds synthetic sample rows, deploys Cloud Run `ofek-data-api-test` in `me-west1`, and runs the smoke test. The health endpoint is `/health`, not `/healthz`, because Cloud Run reserves some paths ending in `z`.

It prints only the service URL and the smoke-test JSON.

### Why Cloud Run requires authentication

The service is deployed with `--no-allow-unauthenticated`. That is the safest option that still works with Apps Script:

1. Cloud Run IAM rejects callers that do not present a Google identity token.
2. The API still requires `X-Ofek-Backend-Secret`.
3. Apps Script, running as the owner, mints an identity token for `ofek-api-invoker@ofek-meds.iam.gserviceaccount.com` with audience = the Cloud Run URL.

Unauthenticated public access is not used.

### Database authentication

Cloud Run connects with the Cloud SQL Node connector and `authType: 'IAM'` as `ofek-data-api@ofek-meds.iam`. No database password is stored. Password auth remains only as a local/dev fallback (`DATABASE_URL`).

## 2. Stand up a TEST Apps Script project

Never open or push to the live Apps Script project.

In Cloud Shell, after the deploy script finishes:

```bash
npm install -g @google/clasp
clasp login --no-localhost
```

Follow the printed URL, approve access, and paste the code back into Cloud Shell.

Create a **new** script (not the live one). Run this from the cloned repo root:

```bash
mkdir -p ../ofek-meds-test-script
cp -R backend/. ../ofek-meds-test-script/
cd ../ofek-meds-test-script
clasp create --type standalone --title "Ofek meds TEST API" --rootDir .
clasp push
```

In the Apps Script editor for **Ofek meds TEST API**:

1. Project Settings → change the Google Cloud project to `ofek-meds` (needed for Secret Manager and IAM Credentials).
2. Script Properties, set these non-secret values (the deploy script printed them):
   - `DATA_API_URL` = the printed Cloud Run URL
   - `DATA_API_INVOKER_SA` = `ofek-api-invoker@ofek-meds.iam.gserviceaccount.com`
   - `OWNER_EMAIL` = `moshe@ofek.care`
   - `GOOGLE_CLIENT_ID` = the Web client ID used by the PWA (same as live is fine for a test)
3. Run `installTestSecrets` once. Approve the new scopes. This copies `DATA_API_SECRET` from Secret Manager into Script Properties without displaying it.
4. Deploy → New deployment → Web app:
   - Execute as: Me
   - Who has access: Anyone
5. Copy the `/exec` URL.

Optional SharePoint test: copy the existing Microsoft Script Properties from the live project only if you intend to test signed forms. The rest of the kardex works without them.

## 3. Check the PWA in a browser

Do **not** change the live `config.js` on `main`.

For a test check, serve this branch (GitHub Pages preview, or any HTTPS static host) with a **temporary** `config.js`:

```javascript
window.OFEK_CONFIG = {
  apiUrl: 'PASTE_TEST_APPS_SCRIPT_EXEC_URL',
  googleClientId: '640067389362-n2bha3o9d53ia9aaukhohmtara0ioe5h.apps.googleusercontent.com'
};
```

Open that test URL on desktop and mobile. Sign in as a user who exists in the synthetic permissions table, for example by adding your own email to `ofek_test.permissions` if needed. The seeded synthetic users are:

- `editor.lotem@example.test` — edit, house `lotem` only
- `viewer.gefen@example.test` — view, house `בית גפן` only
- `editor.all@example.test` — edit, all houses
- `viewer.none@example.test` — view, no houses

A Google account that is not listed sees nothing.

## 4. What this does not do

- Does not deploy `ofek_prod`
- Does not change the live Apps Script
- Does not load real resident data
- Does not revoke Sheet sharing
