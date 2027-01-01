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
   - Who has access: **Anyone, even anonymous** (`ANYONE_ANONYMOUS`)
   - The PWA `fetch()` does not send a Google browser session. Staff identity is the Google ID token in the POST body. The manifest uses `ANYONE_ANONYMOUS` so a later `clasp push` does not flip this back.
5. Copy the `/exec` URL.

Signed forms: the TEST Apps Script is a new project, so it does not have the live Microsoft properties. Until `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, and `MS_REFRESH_TOKEN` are copied from the live project, the page shows `שמירת טפסים עוד לא הוגדרה`. The production cutover keeps the live Apps Script project, so those properties stay in place. Run `checkSharePointConfig` in the editor to confirm, without printing the secret values.

## 3. Check the PWA in a browser

Do **not** change the live `config.js` `apiUrl`. The live site keeps pointing at the live Apps Script.

Serve this branch locally:

```bash
cd ~/ofek-meds   # or the local clone of cursor/cloudsql-postgres-backend-22fd
python3 -m http.server 8080
```

Open:

```
http://localhost:8080/?api=https://script.google.com/macros/s/AKfycbzL-1a7YlwsCsoow8X9Q3EPYHas4yVnbIUYWMGV9TuZrBo5v0D2lW1Kez-QpvN6DpAl4w/exec
```

A brown banner should say this is the test environment. Without `?api=`, the same files still call the live Apps Script URL.

Google sign-in needs this authorized JavaScript origin on OAuth client `640067389362-n2bha3o9d53ia9aaukhohmtara0ioe5h`:

- `http://localhost:8080`

`http://127.0.0.1:8080` is a different origin; add it too if you open that host. A phone cannot use the computer's `localhost`. Use Chrome DevTools device mode for a mobile viewport, or serve over HTTPS.

Hard-refresh once so the service worker picks up `config.js`.

### Checklist

1. Sign in as `moshe@ofek.care`. The owner sees all houses.
2. The house list shows the 3 synthetic houses: בית לוטם, בית גפן, בית אלישע.
3. Open resident `ילד בדיקה א` and confirm medications are visible.
4. Add a note and save.
5. Change a stock quantity and save.
6. Open the change log and confirm the note and stock rows. Access log rows are written on bootstrap/save; they are not a staff screen.
7. Sign out and sign in with a Google account that is not `OWNER_EMAIL` and not in `permissions`. That account must see nothing.

Synthetic staff accounts in the seed data use `@example.test` addresses and cannot complete a real Google sign-in. Use the owner account for the happy path, and a second real Google account for the denial check.

## 4. What this does not do

- Does not deploy `ofek_prod`
- Does not change the live Apps Script
- Does not load real resident data
- Does not revoke Sheet sharing
