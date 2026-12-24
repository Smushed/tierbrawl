#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

export PATH="/opt/google-cloud-cli/bin:$PATH"

[[ -f .env.gcp ]] || { echo 'Copy .env.gcp.example to .env.gcp first.' >&2; exit 1; }
set -a
# shellcheck source=/dev/null
source .env.gcp
set +a

for name in GCP_PROJECT_ID GCP_REGION GCP_SERVICE_ACCOUNT GUEST_COOKIE_SECRET_NAME; do
  [[ -n "${!name:-}" ]] || { echo "Missing setup setting: $name" >&2; exit 1; }
done

command -v gcloud >/dev/null || { echo 'Install Google Cloud CLI first.' >&2; exit 1; }

[[ "$(gcloud billing projects describe "$GCP_PROJECT_ID" --format='value(billingEnabled)')" == True ]] || {
  echo 'Attach billing to the project first; see docs/DEPLOYMENT.md.' >&2; exit 1;
}

echo "==> Enabling required GCP & Firebase APIs on $GCP_PROJECT_ID..."
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  firestore.googleapis.com \
  firebase.googleapis.com \
  firebasehosting.googleapis.com \
  identitytoolkit.googleapis.com \
  secretmanager.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  --project "$GCP_PROJECT_ID" --quiet

runtime_identity="$GCP_SERVICE_ACCOUNT@$GCP_PROJECT_ID.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$runtime_identity" --project "$GCP_PROJECT_ID" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$GCP_SERVICE_ACCOUNT" \
    --display-name='Tier Brawl Cloud Run runtime' \
    --project "$GCP_PROJECT_ID" --quiet

echo "==> Granting least-privilege IAM roles to $runtime_identity (zero JSON keys)..."
for role in roles/datastore.user roles/firebaseauth.admin; do
  gcloud projects add-iam-policy-binding "$GCP_PROJECT_ID" \
    --member="serviceAccount:$runtime_identity" \
    --role="$role" --condition=None --quiet >/dev/null
done

# Self-binding token creator role so Discord & Twitch OAuth2 custom tokens work via ADC without JSON keys
gcloud iam service-accounts add-iam-policy-binding "$runtime_identity" \
  --member="serviceAccount:$runtime_identity" \
  --role="roles/iam.serviceAccountTokenCreator" \
  --project "$GCP_PROJECT_ID" --quiet >/dev/null

project_number="$(gcloud projects describe "$GCP_PROJECT_ID" --format='value(projectNumber)')"
compute_sa="$project_number-compute@developer.gserviceaccount.com"
gcloud projects add-iam-policy-binding "$GCP_PROJECT_ID" \
  --member="serviceAccount:$compute_sa" \
  --role=roles/run.builder --condition=None --quiet >/dev/null

# Remove broad Editor role from default Compute SA if auto-granted
if [[ -n "$(gcloud projects get-iam-policy "$GCP_PROJECT_ID" --flatten='bindings[].members' \
  --filter="bindings.role=roles/editor AND bindings.members=serviceAccount:$compute_sa" \
  --format='value(bindings.role)')" ]]; then
  gcloud projects remove-iam-policy-binding "$GCP_PROJECT_ID" \
    --member="serviceAccount:$compute_sa" \
    --role=roles/editor --condition=None --quiet >/dev/null
fi

echo "==> Ensuring Firestore Standard (free-tier) database exists..."
gcloud firestore databases describe --database='(default)' --project "$GCP_PROJECT_ID" >/dev/null 2>&1 || \
  gcloud firestore databases create --location="$GCP_REGION" --type=firestore-native --project "$GCP_PROJECT_ID" --quiet

echo "==> Ensuring pinned __session HMAC secret exists in Secret Manager..."
if ! gcloud secrets describe "$GUEST_COOKIE_SECRET_NAME" --project "$GCP_PROJECT_ID" >/dev/null 2>&1; then
  gcloud secrets create "$GUEST_COOKIE_SECRET_NAME" \
    --project "$GCP_PROJECT_ID" \
    --replication-policy=user-managed \
    --locations="$GCP_REGION" --quiet
  node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))" | \
    gcloud secrets versions add "$GUEST_COOKIE_SECRET_NAME" --data-file=- --project "$GCP_PROJECT_ID" --quiet
fi

gcloud secrets add-iam-policy-binding "$GUEST_COOKIE_SECRET_NAME" \
  --project "$GCP_PROJECT_ID" \
  --member="serviceAccount:$runtime_identity" \
  --role=roles/secretmanager.secretAccessor --condition=None --quiet >/dev/null

twitch_secret_name="${TWITCH_SECRET_NAME:-}"
if [[ -z "$twitch_secret_name" && -n "${TWITCH_CLIENT_ID:-}" && -n "${TWITCH_CLIENT_SECRET:-}" ]]; then
  twitch_secret_name="tierbrawl-twitch-secret"
fi

openverse_secret_name="${OPENVERSE_SECRET_NAME:-}"
if [[ -z "$openverse_secret_name" && -n "${OPENVERSE_CLIENT_ID:-}" && -n "${OPENVERSE_CLIENT_SECRET:-}" ]]; then
  openverse_secret_name="tierbrawl-openverse-secret"
fi

for optional_secret in "${DISCORD_SECRET_NAME:-}" "$twitch_secret_name" "$openverse_secret_name"; do
  [[ -n "$optional_secret" ]] || continue
  gcloud secrets describe "$optional_secret" --project "$GCP_PROJECT_ID" >/dev/null 2>&1 || \
    gcloud secrets create "$optional_secret" --project "$GCP_PROJECT_ID" \
      --replication-policy=user-managed --locations="$GCP_REGION" --quiet
  gcloud secrets add-iam-policy-binding "$optional_secret" \
    --project "$GCP_PROJECT_ID" \
    --member="serviceAccount:$runtime_identity" \
    --role=roles/secretmanager.secretAccessor --condition=None --quiet >/dev/null
done

if [[ -n "$twitch_secret_name" && -n "${TWITCH_CLIENT_SECRET:-}" ]]; then
  existing_hash=""
  if existing_val="$(gcloud secrets versions access latest --secret "$twitch_secret_name" --project "$GCP_PROJECT_ID" 2>/dev/null)"; then
    existing_hash="$(printf '%s' "$existing_val" | sha256sum | awk '{print $1}')"
    unset existing_val
  fi
  desired_hash="$(printf '%s' "$TWITCH_CLIENT_SECRET" | sha256sum | awk '{print $1}')"
  if [[ "$existing_hash" != "$desired_hash" ]]; then
    echo "==> Syncing Twitch client secret to Secret Manager ($twitch_secret_name)..."
    printf '%s' "$TWITCH_CLIENT_SECRET" | \
      gcloud secrets versions add "$twitch_secret_name" --data-file=- --project "$GCP_PROJECT_ID" --quiet >/dev/null
  fi
fi

if [[ -n "$openverse_secret_name" && -n "${OPENVERSE_CLIENT_SECRET:-}" ]]; then
  existing_hash=""
  if existing_val="$(gcloud secrets versions access latest --secret "$openverse_secret_name" --project "$GCP_PROJECT_ID" 2>/dev/null)"; then
    existing_hash="$(printf '%s' "$existing_val" | sha256sum | awk '{print $1}')"
    unset existing_val
  fi
  desired_hash="$(printf '%s' "$OPENVERSE_CLIENT_SECRET" | sha256sum | awk '{print $1}')"
  if [[ "$existing_hash" != "$desired_hash" ]]; then
    echo "==> Syncing Openverse client secret to Secret Manager ($openverse_secret_name)..."
    printf '%s' "$OPENVERSE_CLIENT_SECRET" | \
      gcloud secrets versions add "$openverse_secret_name" --data-file=- --project "$GCP_PROJECT_ID" --quiet >/dev/null
  fi
fi

echo "==> Configuring Artifact Registry cleanup policy to stay within 0.5 GB free tier..."
if gcloud artifacts repositories describe cloud-run-source-deploy --location="$GCP_REGION" --project="$GCP_PROJECT_ID" >/dev/null 2>&1; then
  policy_file="$(mktemp)"
  cat > "$policy_file" <<'JSON'
[
  {
    "name": "keep-latest-3",
    "action": { "type": "Keep" },
    "mostRecentVersions": { "keepCount": 3 }
  },
  {
    "name": "delete-old-untagged",
    "action": { "type": "Delete" },
    "condition": { "olderThan": "604800s" }
  }
]
JSON
  gcloud artifacts repositories set-cleanup-policies cloud-run-source-deploy \
    --location="$GCP_REGION" \
    --project="$GCP_PROJECT_ID" \
    --policy="$policy_file" --quiet || true
  rm -f "$policy_file"
fi

echo "==> Ensuring Firebase & Identity Platform are active on $GCP_PROJECT_ID..."
node scripts/provision-firebase.mjs "$GCP_PROJECT_ID"

echo "==> Deploying Firestore security rules, indexes, and Firebase Auth providers..."
GOOGLE_CLOUD_QUOTA_PROJECT="$GCP_PROJECT_ID" \
FIREBASE_TOKEN="$(gcloud auth print-access-token)" \
npx -y firebase-tools@latest deploy --only firestore,auth --project "$GCP_PROJECT_ID" --non-interactive

echo "==> Enabling Firestore TTL policies on rooms.ttlAt and guest_links.ttlAt..."
gcloud firestore fields ttls update ttlAt \
  --collection-group=rooms \
  --enable-ttl \
  --project "$GCP_PROJECT_ID" --quiet || true
gcloud firestore fields ttls update ttlAt \
  --collection-group=guest_links \
  --enable-ttl \
  --project "$GCP_PROJECT_ID" --quiet || true

echo "Setup complete for $GCP_PROJECT_ID! Run 'npm run deploy' to deploy live."
