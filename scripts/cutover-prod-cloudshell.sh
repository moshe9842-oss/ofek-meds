#!/usr/bin/env bash
# Production cutover for ofek_prod. Run in Google Cloud Shell as moshe@ofek.care.
# This script is for the owner. Do not run it from a development agent.
#
# Phases:
#   deploy-api   Cloud Run ofek-data-api + schema on ofek_prod. No sheet copy.
#   export-check Read-only sheet export and tab counts. Run before freeze.
#   freeze       Backup live Apps Script, publish the write freeze on the same /exec URL.
#   migrate      Export live sheet, copy into ofek_prod, verify, set permissions.
#   switch       Push the proxy backend to the live Apps Script project.
#   smoke        Prod API smoke + count check. Leaves MAINTENANCE on.
#   unfreeze     Clear MAINTENANCE after smoke passes.
#   rollback     Restore the backed-up live Apps Script on the same /exec URL.
#
# Required for prod database phases:
#   CONFIRM_PROD=1
set -euo pipefail

PHASE="${1:-}"
PROJECT_ID="${PROJECT_ID:-ofek-meds}"
REGION="${REGION:-me-west1}"
INSTANCE="${INSTANCE:-ofek-db}"
CONNECTION_NAME="${PROJECT_ID}:${REGION}:${INSTANCE}"
DB_NAME="ofek_prod"
SERVICE="ofek-data-api"
RUNTIME_SA_ID="ofek-data-api"
INVOKER_SA_ID="ofek-api-invoker"
OWNER_EMAIL="${OWNER_EMAIL:-moshe@ofek.care}"
SECRET_NAME="ofek-data-api-prod-secret"
PROXY_PORT="${PROXY_PORT:-5434}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKDIR="${CUTOVER_DIR:-$HOME/ofek-prod-cutover}"
SSID="${SSID:-1e0PdfAbKvBo8TS_Tlw9OTwDtZ8RI-pXMqGLWdCPc7-w}"
LIVE_DEPLOYMENT_ID="${LIVE_DEPLOYMENT_ID:-AKfycbzt-Lf5JOiJAjQOPNd4QrVWznZfxdFyZLQkS0nMqBVbYu-1qEG41VlQHrgb8IMgEhkRRw}"
LIVE_SCRIPT_ID="${LIVE_SCRIPT_ID:-}"
GOOGLE_CLIENT_ID="${GOOGLE_CLIENT_ID:-640067389362-n2bha3o9d53ia9aaukhohmtara0ioe5h.apps.googleusercontent.com}"

if [[ -z "$PHASE" ]]; then
  cat <<'EOF'
Usage: CONFIRM_PROD=1 bash scripts/cutover-prod-cloudshell.sh <phase>

Phases, in order:
  deploy-api
  export-check
  freeze
  migrate
  switch
  smoke
  unfreeze

Rollback at any time after freeze:
  bash scripts/cutover-prod-cloudshell.sh rollback

See docs/PROD_CUTOVER.md for the browser steps.
EOF
  exit 1
fi

if [[ "$DB_NAME" != "ofek_prod" ]]; then
  echo "Refusing: database must be ofek_prod" >&2
  exit 2
fi

need_confirm() {
  if [[ "${CONFIRM_PROD:-}" != "1" ]]; then
    echo "Refusing production phase without CONFIRM_PROD=1" >&2
    exit 2
  fi
}

need_script_id() {
  if [[ -z "$LIVE_SCRIPT_ID" ]]; then
    echo "Set LIVE_SCRIPT_ID to the live Apps Script project id." >&2
    echo "It is the long id in the Apps Script editor URL." >&2
    exit 2
  fi
}

cd "$ROOT"
mkdir -p "$WORKDIR"
chmod 700 "$WORKDIR"

RUNTIME_SA="${RUNTIME_SA_ID}@${PROJECT_ID}.iam.gserviceaccount.com"
INVOKER_SA="${INVOKER_SA_ID}@${PROJECT_ID}.iam.gserviceaccount.com"
RUNTIME_DB_USER="${RUNTIME_SA_ID}@${PROJECT_ID}.iam"

start_proxy() {
  if ! command -v psql >/dev/null 2>&1 || ! command -v pg_isready >/dev/null 2>&1; then
    sudo apt-get update -qq && sudo apt-get install -y -qq postgresql-client
  fi
  if ! command -v cloud-sql-proxy >/dev/null 2>&1; then
    curl -fsSL -o /tmp/cloud-sql-proxy \
      "https://storage.googleapis.com/cloud-sql-connectors/cloud-sql-proxy/v2.15.2/cloud-sql-proxy.linux.amd64"
    chmod +x /tmp/cloud-sql-proxy
    PROXY_BIN=/tmp/cloud-sql-proxy
  else
    PROXY_BIN="$(command -v cloud-sql-proxy)"
  fi
  "$PROXY_BIN" --auto-iam-authn --port "$PROXY_PORT" "$CONNECTION_NAME" >"$WORKDIR/sql-proxy.log" 2>&1 &
  PROXY_PID=$!
  trap 'kill "$PROXY_PID" >/dev/null 2>&1 || true' EXIT
  for i in $(seq 1 30); do
    if pg_isready -h 127.0.0.1 -p "$PROXY_PORT" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  OWNER_DB_USER_ENC="$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=''))" "$OWNER_EMAIL")"
  export DATABASE_URL="postgres://${OWNER_DB_USER_ENC}@127.0.0.1:${PROXY_PORT}/${DB_NAME}"
}

prepare_sheets_api() {
  gcloud config set project "$PROJECT_ID" >/dev/null
  gcloud services enable sheets.googleapis.com drive.googleapis.com --project "$PROJECT_ID"
  gcloud auth application-default set-quota-project "$PROJECT_ID" >/dev/null 2>&1 || true
  export GOOGLE_CLOUD_PROJECT="$PROJECT_ID"
  export PROJECT_ID
  export GOOGLE_ACCESS_TOKEN
  GOOGLE_ACCESS_TOKEN="$(gcloud auth print-access-token)"
  export SSID
}

publish_live() {
  local dir="$1" desc="$2"
  if [[ ! -f "$dir/.clasp.json" ]]; then
    cat > "$dir/.clasp.json" <<EOF
{"scriptId":"${LIVE_SCRIPT_ID}","rootDir":".","scriptExtensions":[".js",".gs"],"htmlExtensions":[".html"],"jsonExtensions":[".json"]}
EOF
  fi
  (cd "$dir" && clasp push --force)
  (cd "$dir" && clasp deploy --deploymentId "$LIVE_DEPLOYMENT_ID" --description "$desc")
}

rollback_source() {
  local candidate
  for candidate in "$WORKDIR/live-deployed-v17" "$WORKDIR/live-backup"; do
    if [[ -d "$candidate" ]] && ! grep -RqsE 'ofekMaintenanceBlock_|function setMaintenanceOn' "$candidate"; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

ensure_clasp() {
  if ! command -v clasp >/dev/null 2>&1; then
    npm install -g @google/clasp
  fi
  if ! clasp login --status >/dev/null 2>&1; then
    echo "Run: clasp login --no-localhost" >&2
    echo "Then re-run this phase." >&2
    exit 2
  fi
}

phase_deploy_api() {
  need_confirm
  echo "==> deploy-api: Cloud Run ${SERVICE} on ${DB_NAME}"
  gcloud config set project "$PROJECT_ID" >/dev/null
  gcloud services enable \
    run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
    secretmanager.googleapis.com sqladmin.googleapis.com iam.googleapis.com \
    iamcredentials.googleapis.com sheets.googleapis.com drive.googleapis.com \
    script.googleapis.com --project "$PROJECT_ID"

  if ! gcloud iam service-accounts describe "$RUNTIME_SA" --project "$PROJECT_ID" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$RUNTIME_SA_ID" --display-name "Ofek data API" --project "$PROJECT_ID"
  fi
  if ! gcloud iam service-accounts describe "$INVOKER_SA" --project "$PROJECT_ID" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$INVOKER_SA_ID" --display-name "Ofek Apps Script invoker" --project "$PROJECT_ID"
  fi

  bind_project_role() {
    gcloud projects add-iam-policy-binding "$PROJECT_ID" --member "$1" --role "$2" --quiet >/dev/null
  }
  bind_project_role "serviceAccount:${RUNTIME_SA}" "roles/cloudsql.client"
  bind_project_role "serviceAccount:${RUNTIME_SA}" "roles/cloudsql.instanceUser"
  bind_project_role "serviceAccount:${RUNTIME_SA}" "roles/secretmanager.secretAccessor"
  bind_project_role "user:${OWNER_EMAIL}" "roles/cloudsql.client"
  bind_project_role "user:${OWNER_EMAIL}" "roles/cloudsql.instanceUser"
  PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
  bind_project_role "serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com" "roles/run.builder"

  if ! gcloud sql users list --instance="$INSTANCE" --project="$PROJECT_ID" --format='value(name)' | grep -Fxq "$RUNTIME_DB_USER"; then
    gcloud sql users create "$RUNTIME_DB_USER" --instance="$INSTANCE" --project="$PROJECT_ID" --type=cloud_iam_service_account
  fi
  gcloud sql users assign-roles "$OWNER_EMAIL" --instance="$INSTANCE" --project="$PROJECT_ID" \
    --type=cloud_iam_user --database-roles=cloudsqlsuperuser

  if ! gcloud secrets describe "$SECRET_NAME" --project "$PROJECT_ID" >/dev/null 2>&1; then
    openssl rand -base64 48 | tr -d '\n' | gcloud secrets create "$SECRET_NAME" \
      --project "$PROJECT_ID" --replication-policy=automatic --data-file=-
  fi
  gcloud secrets add-iam-policy-binding "$SECRET_NAME" --project "$PROJECT_ID" \
    --member="serviceAccount:${RUNTIME_SA}" --role="roles/secretmanager.secretAccessor" --quiet >/dev/null
  gcloud secrets add-iam-policy-binding "$SECRET_NAME" --project "$PROJECT_ID" \
    --member="user:${OWNER_EMAIL}" --role="roles/secretmanager.secretAccessor" --quiet >/dev/null

  start_proxy
  npm ci --omit=dev
  ALLOW_PROD=1 REQUIRE_CLOUDSQL_SUPERUSER=1 node scripts/apply-migrations.js --allow-prod
  ALLOW_PROD=1 APP_DB_USER="$RUNTIME_DB_USER" node scripts/grant-iam-app-user.js

  gcloud run deploy "$SERVICE" \
    --project "$PROJECT_ID" \
    --region "$REGION" \
    --source "$ROOT" \
    --service-account "$RUNTIME_SA" \
    --no-allow-unauthenticated \
    --min-instances 0 \
    --max-instances 3 \
    --memory 512Mi \
    --cpu 1 \
    --timeout 60 \
    --set-env-vars "INSTANCE_CONNECTION_NAME=${CONNECTION_NAME},DB_USER=${RUNTIME_DB_USER},DB_NAME=${DB_NAME},DB_IAM_AUTH=1,INTERNAL_AUTH=1,ALLOW_PROD=1,OWNER_EMAIL=${OWNER_EMAIL},PG_POOL_MAX=4" \
    --set-secrets "DATA_API_SECRET=${SECRET_NAME}:latest" \
    --quiet

  SERVICE_URL="$(gcloud run services describe "$SERVICE" --project "$PROJECT_ID" --region "$REGION" --format='value(status.url)')"
  gcloud run services add-iam-policy-binding "$SERVICE" --project "$PROJECT_ID" --region "$REGION" \
    --member="user:${OWNER_EMAIL}" --role="roles/run.invoker" --quiet >/dev/null
  gcloud run services add-iam-policy-binding "$SERVICE" --project "$PROJECT_ID" --region "$REGION" \
    --member="serviceAccount:${INVOKER_SA}" --role="roles/run.invoker" --quiet >/dev/null
  gcloud iam service-accounts add-iam-policy-binding "$INVOKER_SA" --project "$PROJECT_ID" \
    --member="user:${OWNER_EMAIL}" --role="roles/iam.serviceAccountTokenCreator" --quiet >/dev/null

  echo "SERVICE_URL=${SERVICE_URL}"
  echo "Next: CONFIRM_PROD=1 bash scripts/cutover-prod-cloudshell.sh export-check"
}

phase_export_check() {
  need_confirm
  echo "==> export-check: read-only sheet export and tab counts"
  prepare_sheets_api
  node scripts/export-sheet-json.js --ssid "$SSID" --out "$WORKDIR/sheet-preflight.json"
  chmod 600 "$WORKDIR/sheet-preflight.json"
  echo "Export check passed. No Apps Script deploy and no database write."
  echo "Next: CONFIRM_PROD=1 LIVE_SCRIPT_ID=<id> bash scripts/cutover-prod-cloudshell.sh freeze"
}

phase_freeze() {
  need_confirm
  need_script_id
  ensure_clasp
  echo "==> freeze: publish the write-freeze version on the live deployment"
  local source_dir=""
  if source_dir="$(rollback_source)"; then
    echo "Using saved v17 source for the freeze publish"
  else
    if [[ ! -d "$WORKDIR/live-backup" ]]; then
      mkdir -p "$WORKDIR/live-backup"
      (cd "$WORKDIR/live-backup" && clasp clone "$LIVE_SCRIPT_ID")
      if [[ ! -f "$WORKDIR/live-backup/Api.gs" && ! -f "$WORKDIR/live-backup/Code.gs" ]]; then
        nested="$(find "$WORKDIR/live-backup" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
        if [[ -n "$nested" ]]; then
          mv "$nested" "$WORKDIR/live-backup-src"
          rm -rf "$WORKDIR/live-backup"
          mv "$WORKDIR/live-backup-src" "$WORKDIR/live-backup"
        fi
      fi
    fi
    source_dir="$WORKDIR/live-backup"
  fi
  if [[ ! -d "$WORKDIR/live-deployed-v17" ]]; then
    mkdir -p "$WORKDIR/live-deployed-v17"
    cp -a "$source_dir/." "$WORKDIR/live-deployed-v17/"
  fi
  rm -rf "$WORKDIR/live-freeze"
  mkdir -p "$WORKDIR/live-freeze"
  cp -a "$source_dir/." "$WORKDIR/live-freeze/"
  node scripts/inject-maintenance-gate.js "$WORKDIR/live-freeze"
  publish_live "$WORKDIR/live-freeze" "maintenance freeze"
  echo "Published the maintenance gate on deployment ${LIVE_DEPLOYMENT_ID}."
  if (cd "$WORKDIR/live-freeze" && clasp run setMaintenanceOn); then
    echo "MAINTENANCE=1"
  else
    echo
    echo "Browser step:"
    echo "  Open the live Apps Script editor and run setMaintenanceOn."
    echo "  Staff can still view. Saves are refused until unfreeze or rollback."
  fi
  echo "Then: CONFIRM_PROD=1 CONFIRM_FROZEN=1 bash scripts/cutover-prod-cloudshell.sh migrate"
}

phase_migrate() {
  need_confirm
  if [[ "${CONFIRM_FROZEN:-}" != "1" ]]; then
    echo "Refusing to copy until CONFIRM_FROZEN=1, after setMaintenanceOn has been run." >&2
    exit 2
  fi
  echo "==> migrate: export live sheet, copy to ${DB_NAME}, verify"
  prepare_sheets_api
  start_proxy
  node scripts/export-sheet-json.js --ssid "$SSID" --out "$WORKDIR/sheet-before.json"
  ALLOW_PROD=1 node scripts/migrate-sheets-to-pg.js --input "$WORKDIR/sheet-before.json" --allow-prod
  ALLOW_PROD=1 node scripts/apply-prod-permissions.js --allow-prod
  ALLOW_PROD=1 node scripts/verify-sheet-vs-pg.js --input "$WORKDIR/sheet-before.json" --allow-prod
  node scripts/export-sheet-json.js --ssid "$SSID" --out "$WORKDIR/sheet-after.json"
  node scripts/compare-sheet-dumps.js "$WORKDIR/sheet-before.json" "$WORKDIR/sheet-after.json"
  echo "Sheet left unchanged. Export files stay in ${WORKDIR} and must not be committed."
  echo "Next: CONFIRM_PROD=1 LIVE_SCRIPT_ID=<id> bash scripts/cutover-prod-cloudshell.sh switch"
}

phase_switch() {
  need_confirm
  need_script_id
  ensure_clasp
  echo "==> switch: publish proxy backend on the existing live deployment"
  SERVICE_URL="$(gcloud run services describe "$SERVICE" --project "$PROJECT_ID" --region "$REGION" --format='value(status.url)')"
  rm -rf "$WORKDIR/live-switch"
  mkdir -p "$WORKDIR/live-switch"
  cp -a "$ROOT/backend/." "$WORKDIR/live-switch/"
  cat > "$WORKDIR/live-switch/.clasp.json" <<EOF
{"scriptId":"${LIVE_SCRIPT_ID}","rootDir":".","scriptExtensions":[".js",".gs"],"htmlExtensions":[".html"],"jsonExtensions":[".json"]}
EOF
  (cd "$WORKDIR/live-switch" && clasp push --force)
  echo
  echo "Browser steps on the LIVE Apps Script project:"
  echo "  1. Link the project to Google Cloud project ofek-meds if it is not already linked."
  echo "  2. Keep the existing Microsoft properties: MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MS_REFRESH_TOKEN."
  echo "  3. Set these non-secret Script Properties:"
  echo "       DATA_API_URL=${SERVICE_URL}"
  echo "       DATA_API_INVOKER_SA=${INVOKER_SA}"
  echo "       OWNER_EMAIL=${OWNER_EMAIL}"
  echo "       GOOGLE_CLIENT_ID=${GOOGLE_CLIENT_ID}"
  echo "       MAINTENANCE=1"
  echo "  4. Run installProdSecrets once. It copies the prod secret without displaying it."
  echo "  5. Run checkSharePointConfig and confirm it reports that SharePoint is configured."
  echo "  6. Approve the new Cloud Platform scope if asked."
  echo "Then publish the same /exec URL:"
  echo "  cd ${WORKDIR}/live-switch && clasp deploy --deploymentId ${LIVE_DEPLOYMENT_ID} --description 'postgres cutover'"
  echo "Staff URL and config.js stay the same."
  echo "Next: CONFIRM_PROD=1 bash scripts/cutover-prod-cloudshell.sh smoke"
}

phase_smoke() {
  need_confirm
  echo "==> smoke: production API and sheet counts"
  start_proxy
  SERVICE_URL="$(gcloud run services describe "$SERVICE" --project "$PROJECT_ID" --region "$REGION" --format='value(status.url)')"
  IDENTITY_TOKEN="$(gcloud auth print-identity-token \
    --impersonate-service-account="$INVOKER_SA" \
    --audiences="$SERVICE_URL" \
    --include-email)"
  DATA_API_SECRET="$(gcloud secrets versions access latest --secret="$SECRET_NAME" --project="$PROJECT_ID")"
  export DATA_API_URL="$SERVICE_URL"
  export DATA_API_SECRET
  export IDENTITY_TOKEN
  export REQUIRE_CLOUD_RUN_AUTH=1
  export ADMIN_DATABASE_URL="$DATABASE_URL"
  export APP_DB_USER="$RUNTIME_DB_USER"
  if [[ -f "$WORKDIR/sheet-after.json" ]]; then
    export DUMP_PATH="$WORKDIR/sheet-after.json"
  elif [[ -f "$WORKDIR/sheet-before.json" ]]; then
    export DUMP_PATH="$WORKDIR/sheet-before.json"
  fi
  node scripts/smoke-prod-api.js
  echo "If smoke passed, open the live PWA and confirm sign-in, houses, and signed forms."
  echo "Then: CONFIRM_PROD=1 bash scripts/cutover-prod-cloudshell.sh unfreeze"
}

phase_unfreeze() {
  need_confirm
  echo "Browser step: in the live Apps Script editor, run setMaintenanceOff."
  echo "The Google Sheet stays in place as the backup. Do not delete it."
}

phase_rollback() {
  need_script_id
  ensure_clasp
  local source_dir=""
  if ! source_dir="$(rollback_source)"; then
    echo "No v17 live backup found in ${WORKDIR}/live-deployed-v17 or ${WORKDIR}/live-backup" >&2
    exit 2
  fi
  echo "==> rollback: restore the v17 live Apps Script on the same /exec URL"
  echo "Rollback source: ${source_dir}"
  publish_live "$source_dir" "rollback to sheet backend v17"
  echo "Live app is back on the sheet backend. The sheet was not modified."
  echo "If staff saved data after unfreeze, those Postgres writes are not on the sheet."
}

case "$PHASE" in
  deploy-api) phase_deploy_api ;;
  export-check) phase_export_check ;;
  freeze) phase_freeze ;;
  migrate) phase_migrate ;;
  switch) phase_switch ;;
  smoke) phase_smoke ;;
  unfreeze) phase_unfreeze ;;
  rollback) phase_rollback ;;
  *) echo "Unknown phase: $PHASE" >&2; exit 1 ;;
esac
