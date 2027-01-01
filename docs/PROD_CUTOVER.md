# Production cutover

Owner-approved go-live. Run these steps in Google Cloud Shell as `moshe@ofek.care`. Do not run them from a development agent.

The staff URL and Google sign-in stay the same. The live Apps Script project is updated in place, and a new version is published on the existing `/exec` URL. That keeps the PWA `config.js`, bookmarks, Microsoft sign-in, and the SharePoint Script Properties. A new Apps Script project would need a `config.js` change and a manual copy of the SharePoint secrets.

The Google Sheet is read, never written. It remains the backup.

## Why this switch

- Same staff URL: `https://moshe9842-oss.github.io/ofek-meds/`
- Same live `/exec` URL already used by the PWA
- SharePoint properties stay on the live Apps Script project
- Rollback republishes the previous live source on that same deployment

## Permissions written after the copy

| Account | Access |
| --- | --- |
| `moshe@ofek.care` | owner, all houses |
| `limord@ofek.care` | edit לוטם, גפן, אלישע |
| `arianas@ofek.care` | edit לוטם, גפן, אלישע |
| `elint@ofek.care` | edit אלישע only |

`limord` and `arianas` are added explicitly. They could open the old app through Sheet sharing even when they were missing from the permissions tab.

## Commands

Find the live script id in the Apps Script editor URL: `https://script.google.com/home/projects/<LIVE_SCRIPT_ID>/edit`.

```bash
cd ~/ofek-meds
git fetch origin cursor/cloudsql-postgres-backend-22fd
git checkout cursor/cloudsql-postgres-backend-22fd
git pull origin cursor/cloudsql-postgres-backend-22fd

export CONFIRM_PROD=1
export LIVE_SCRIPT_ID='<live script id>'

bash scripts/cutover-prod-cloudshell.sh deploy-api
```

`deploy-api` creates Cloud Run `ofek-data-api` on `ofek_prod`, with its own Secret Manager secret `ofek-data-api-prod-secret`, IAM database authentication, `--no-allow-unauthenticated`, and `--min-instances 0`. It does not copy the sheet. If this phase already succeeded, skip it.

Before freezing, run the read-only export check. It enables the Sheets API, sets the quota project to `ofek-meds`, exports the live sheet, and prints tab counts only:

```bash
CONFIRM_PROD=1 bash scripts/cutover-prod-cloudshell.sh export-check
```

```bash
npm install -g @google/clasp
clasp login --no-localhost

CONFIRM_PROD=1 LIVE_SCRIPT_ID="$LIVE_SCRIPT_ID" bash scripts/cutover-prod-cloudshell.sh freeze
```

`freeze` publishes the maintenance-gate version on the same deployment. If `clasp run setMaintenanceOn` cannot set the property, run `setMaintenanceOn` in the live Apps Script editor. Staff can still view. Saves are refused.

```bash
CONFIRM_PROD=1 CONFIRM_FROZEN=1 bash scripts/cutover-prod-cloudshell.sh migrate
```

This exports the live sheet, copies it into `ofek_prod`, checks counts and content, writes the permissions above, exports the sheet again, and fails if any tab changed.

```bash
CONFIRM_PROD=1 LIVE_SCRIPT_ID="$LIVE_SCRIPT_ID" bash scripts/cutover-prod-cloudshell.sh switch
```

Browser, on the live Apps Script project:

1. Keep `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, and `MS_REFRESH_TOKEN`.
2. Set `DATA_API_URL`, `DATA_API_INVOKER_SA`, `OWNER_EMAIL`, `GOOGLE_CLIENT_ID`, and `MAINTENANCE=1` to the values the script printed.
3. Run `installProdSecrets`.
4. Run `checkSharePointConfig` and confirm SharePoint is configured.
5. Approve the Cloud Platform scope if asked.
6. Run the `clasp deploy --deploymentId ...` command the script printed.

```bash
CONFIRM_PROD=1 bash scripts/cutover-prod-cloudshell.sh smoke
```

Then open the live PWA, sign in, and confirm houses, a resident chart, and that the signed-form button says `סריקת טופס חתום`.

```bash
CONFIRM_PROD=1 bash scripts/cutover-prod-cloudshell.sh unfreeze
```

Browser: run `setMaintenanceOff`.

## Rollback

```bash
LIVE_SCRIPT_ID="$LIVE_SCRIPT_ID" bash scripts/cutover-prod-cloudshell.sh rollback
```

This restores the saved v17 source from `~/ofek-prod-cutover/live-deployed-v17`, or from `live-backup` if that copy has no maintenance gate, and republishes it on the same `/exec` URL. The sheet is unchanged. If staff already saved after unfreeze, those new rows are in Postgres only.

## Resume after the first migrate failure

`deploy-api` is already done. The live app is on the sheet. Pull this branch, run `export-check`, then continue with `freeze`. Do not re-run `deploy-api` unless the Cloud Run service itself needs a new revision.

## Signed forms

`שמירת טפסים עוד לא הוגדרה` means the Apps Script project does not have the four Microsoft properties. The TEST project is separate, so TEST shows that message until those properties are copied from the live project. Production keeps the live project, so signed forms continue to upload to SharePoint.

## What stays untouched until you choose otherwise

- The live Google Sheet
- Sheet sharing, until a later decision to revoke it
- The TEST Cloud Run service and TEST Apps Script
