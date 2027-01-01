#!/usr/bin/env bash
# Idempotent TEST deploy for ofek_test only. Run in Google Cloud Shell as
# moshe@ofek.care in project ofek-meds. Never touches ofek_prod.
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-ofek-meds}"
REGION="${REGION:-me-west1}"
INSTANCE="${INSTANCE:-ofek-db}"
CONNECTION_NAME="${PROJECT_ID}:${REGION}:${INSTANCE}"
DB_NAME="ofek_test"
SERVICE="ofek-data-api-test"
RUNTIME_SA_ID="ofek-data-api"
INVOKER_SA_ID="ofek-api-invoker"
OWNER_EMAIL="${OWNER_EMAIL:-moshe@ofek.care}"
SECRET_NAME="ofek-data-api-test-secret"
PROXY_PORT="${PROXY_PORT:-5433}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SMOKE_ONLY=0
if [[ "${1:-}" == "--smoke-only" ]]; then
  SMOKE_ONLY=1
fi

if [[ "${DB_NAME}" != "ofek_test" ]]; then
  echo "Refusing to deploy: database must be ofek_test" >&2
  exit 2
fi

cd "$ROOT"

echo "==> Using project ${PROJECT_ID}, region ${REGION}, database ${DB_NAME}"
gcloud config set project "$PROJECT_ID" >/dev/null

echo "==> Enabling APIs"
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  sqladmin.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  --project "$PROJECT_ID"

RUNTIME_SA="${RUNTIME_SA_ID}@${PROJECT_ID}.iam.gserviceaccount.com"
INVOKER_SA="${INVOKER_SA_ID}@${PROJECT_ID}.iam.gserviceaccount.com"
RUNTIME_DB_USER="${RUNTIME_SA_ID}@${PROJECT_ID}.iam"

ensure_sa() {
  local id="$1" display="$2"
  if ! gcloud iam service-accounts describe "${id}@${PROJECT_ID}.iam.gserviceaccount.com" --project "$PROJECT_ID" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$id" --display-name "$display" --project "$PROJECT_ID"
  fi
}

echo "==> Service accounts"
ensure_sa "$RUNTIME_SA_ID" "Ofek data API test"
ensure_sa "$INVOKER_SA_ID" "Ofek Apps Script invoker for test API"

bind_project_role() {
  local member="$1" role="$2"
  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member "$member" --role "$role" --quiet >/dev/null
}

bind_project_role "serviceAccount:${RUNTIME_SA}" "roles/cloudsql.client"
bind_project_role "serviceAccount:${RUNTIME_SA}" "roles/cloudsql.instanceUser"
bind_project_role "serviceAccount:${RUNTIME_SA}" "roles/secretmanager.secretAccessor"
bind_project_role "user:${OWNER_EMAIL}" "roles/cloudsql.client"
bind_project_role "user:${OWNER_EMAIL}" "roles/cloudsql.instanceUser"
bind_project_role "user:${OWNER_EMAIL}" "roles/run.admin"
bind_project_role "user:${OWNER_EMAIL}" "roles/iam.serviceAccountUser"
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
COMPUTE_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
# Source deploys use Cloud Build as the default compute service account.
bind_project_role "serviceAccount:${COMPUTE_SA}" "roles/run.builder"

echo "==> IAM database users"
ensure_sql_user() {
  local name="$1" type="$2"
  if gcloud sql users list --instance="$INSTANCE" --project="$PROJECT_ID" --format='value(name)' | grep -Fxq "$name"; then
    echo "sql user exists: ${name}"
  else
    if [[ "$type" == "cloud_iam_user" ]]; then
      gcloud sql users create "$name" --instance="$INSTANCE" --project="$PROJECT_ID" \
        --type=cloud_iam_user --database-roles=cloudsqlsuperuser
    else
      gcloud sql users create "$name" --instance="$INSTANCE" --project="$PROJECT_ID" \
        --type=cloud_iam_service_account
    fi
  fi
}
ensure_sql_user "$OWNER_EMAIL" "cloud_iam_user"
ensure_sql_user "$RUNTIME_DB_USER" "cloud_iam_service_account"
# IAM users get no database roles by default. cloudsqlsuperuser is not SUPERUSER,
# but it is required for the owner to migrate and grant. Assign it every run.
echo "==> Assign cloudsqlsuperuser to owner IAM user ${OWNER_EMAIL}"
gcloud sql users assign-roles "$OWNER_EMAIL" --instance="$INSTANCE" --project="$PROJECT_ID" \
  --type=cloud_iam_user --database-roles=cloudsqlsuperuser
# App IAM user must stay least-privilege. Strip cloudsqlsuperuser if Cloud SQL added it.
gcloud sql users assign-roles "$RUNTIME_DB_USER" --instance="$INSTANCE" --project="$PROJECT_ID" \
  --type=cloud_iam_service_account --revoke-existing-roles --database-roles="" >/dev/null 2>&1 || true

echo "==> Secret Manager"
if ! gcloud secrets describe "$SECRET_NAME" --project "$PROJECT_ID" >/dev/null 2>&1; then
  # Generate straight into Secret Manager. The value is never printed.
  openssl rand -base64 48 | tr -d '\n' | gcloud secrets create "$SECRET_NAME" \
    --project "$PROJECT_ID" --replication-policy=automatic --data-file=-
fi
gcloud secrets add-iam-policy-binding "$SECRET_NAME" \
  --project "$PROJECT_ID" \
  --member="serviceAccount:${RUNTIME_SA}" \
  --role="roles/secretmanager.secretAccessor" --quiet >/dev/null
gcloud secrets add-iam-policy-binding "$SECRET_NAME" \
  --project "$PROJECT_ID" \
  --member="user:${OWNER_EMAIL}" \
  --role="roles/secretmanager.secretAccessor" --quiet >/dev/null

echo "==> Cloud SQL Auth Proxy (IAM)"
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
"$PROXY_BIN" --auto-iam-authn --port "$PROXY_PORT" "$CONNECTION_NAME" >/tmp/ofek-sql-proxy.log 2>&1 &
PROXY_PID=$!
cleanup() { kill "$PROXY_PID" >/dev/null 2>&1 || true; }
trap cleanup EXIT

for i in $(seq 1 30); do
  if pg_isready -h 127.0.0.1 -p "$PROXY_PORT" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required in Cloud Shell" >&2
  exit 1
fi

OWNER_DB_USER_ENC="$(python3 -c "import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=''))" "$OWNER_EMAIL")"
export DATABASE_URL="postgres://${OWNER_DB_USER_ENC}@127.0.0.1:${PROXY_PORT}/${DB_NAME}"

echo "==> npm ci"
npm ci --omit=dev

if [[ "$SMOKE_ONLY" -eq 0 ]]; then
  echo "==> migrations, grants, synthetic seed"
  REQUIRE_CLOUDSQL_SUPERUSER=1 node scripts/apply-migrations.js
  APP_DB_USER="$RUNTIME_DB_USER" node scripts/grant-iam-app-user.js
  node scripts/generate-sample-data.js
  node scripts/migrate-sheets-to-pg.js --input tests/data/sample-sheets.json

  echo "==> Deploy Cloud Run ${SERVICE}"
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
    --set-env-vars "INSTANCE_CONNECTION_NAME=${CONNECTION_NAME},DB_USER=${RUNTIME_DB_USER},DB_NAME=${DB_NAME},DB_IAM_AUTH=1,INTERNAL_AUTH=1,OWNER_EMAIL=${OWNER_EMAIL},PG_POOL_MAX=4" \
    --set-secrets "DATA_API_SECRET=${SECRET_NAME}:latest" \
    --quiet
else
  echo "==> Smoke-only: skipping migrations and Cloud Run deploy"
fi

SERVICE_URL="$(gcloud run services describe "$SERVICE" --project "$PROJECT_ID" --region "$REGION" --format='value(status.url)')"

gcloud run services add-iam-policy-binding "$SERVICE" \
  --project "$PROJECT_ID" --region "$REGION" \
  --member="user:${OWNER_EMAIL}" --role="roles/run.invoker" --quiet >/dev/null
gcloud run services add-iam-policy-binding "$SERVICE" \
  --project "$PROJECT_ID" --region "$REGION" \
  --member="serviceAccount:${INVOKER_SA}" --role="roles/run.invoker" --quiet >/dev/null
gcloud iam service-accounts add-iam-policy-binding "$INVOKER_SA" \
  --project "$PROJECT_ID" \
  --member="user:${OWNER_EMAIL}" \
  --role="roles/iam.serviceAccountTokenCreator" --quiet >/dev/null

echo "==> Smoke test"
# Mint the identity token as the invoker SA, matching the Apps Script path.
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
SMOKE_JSON="$(node scripts/smoke-deployed-api.js)"

echo
echo "SERVICE_URL=${SERVICE_URL}"
echo "SMOKE=${SMOKE_JSON}"
echo "TEST Apps Script properties to set (secret is installed by installTestSecrets, not printed):"
echo "  DATA_API_URL=${SERVICE_URL}"
echo "  DATA_API_INVOKER_SA=${INVOKER_SA}"
echo "  OWNER_EMAIL=${OWNER_EMAIL}"
echo "  GOOGLE_CLIENT_ID=<test OAuth web client id>"
