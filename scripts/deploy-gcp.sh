#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

export PATH="/opt/google-cloud-cli/bin:$PATH"

[[ -f .env.gcp ]] || { echo 'Copy .env.gcp.example to .env.gcp and run npm run setup:gcp first.' >&2; exit 1; }
set -a
# shellcheck source=/dev/null
source .env.gcp
set +a

for name in GCP_PROJECT_ID GCP_REGION GCP_SERVICE GCP_SERVICE_ACCOUNT FIREBASE_PROJECT_ID FIREBASE_API_KEY FIREBASE_AUTH_DOMAIN FIREBASE_APP_ID GUEST_COOKIE_SECRET_NAME; do
  [[ -n "${!name:-}" ]] || { echo "Missing deployment setting: $name" >&2; exit 1; }
done

if [[ "$GCP_PROJECT_ID" != "$FIREBASE_PROJECT_ID" ]]; then
  echo 'GCP_PROJECT_ID and FIREBASE_PROJECT_ID must match.' >&2
  exit 1
fi

echo "==> Running type-check, unit/API tests, and production build..."
npm run check
if [[ "${SKIP_E2E_ON_DEPLOY:-0}" != "1" ]]; then
  npm run test:e2e
fi

runtime_identity="${GCP_SERVICE_ACCOUNT}@${GCP_PROJECT_ID}.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$runtime_identity" --project "$GCP_PROJECT_ID" >/dev/null

deploy_dir="$(mktemp -d)"
temp_firebase_cfg="$PWD/.firebase.deploy.json"
trap 'rm -rf "$deploy_dir" "$temp_firebase_cfg"' EXIT
deploy_env_file="$deploy_dir/env.yaml"

umask 077
python3 - "$deploy_env_file" <<'PY'
import json, os, sys
env = {
    'NODE_ENV': 'production',
    'STORAGE_MODE': 'firestore',
    'AUTH_MODE': 'firebase',
    'GCP_PROJECT_ID': os.environ['GCP_PROJECT_ID'],
    'FIREBASE_PROJECT_ID': os.environ['FIREBASE_PROJECT_ID'],
    'FIREBASE_API_KEY': os.environ['FIREBASE_API_KEY'],
    'FIREBASE_AUTH_DOMAIN': os.environ['FIREBASE_AUTH_DOMAIN'],
    'FIREBASE_APP_ID': os.environ['FIREBASE_APP_ID'],
    'APP_ORIGIN': f"https://{os.environ.get('APP_DOMAIN') or (os.environ['GCP_PROJECT_ID'] + '.web.app')}",
}
for opt in ('APP_DOMAIN', 'DISCORD_CLIENT_ID', 'TWITCH_CLIENT_ID', 'OPENVERSE_CLIENT_ID'):
    if os.environ.get(opt):
        env[opt] = os.environ[opt]
with open(sys.argv[1], 'w') as fh:
    for k, v in env.items():
        fh.write(f"{k}: {json.dumps(str(v))}\n")
PY

resolve_secret_version() {
  local secret_name="$1"
  local wanted_ver="${2:-latest}"
  local meta
  meta="$(gcloud secrets versions describe "$wanted_ver" --secret "$secret_name" --project "$GCP_PROJECT_ID" --format='value(name,state)')"
  IFS=$'\t' read -r resource state <<< "$meta"
  local ver="${resource##*/}"
  [[ "$state" == "ENABLED" ]] || { echo "Secret $secret_name version $wanted_ver is not ENABLED" >&2; exit 1; }
  echo "${secret_name}:${ver}"
}

secret_bindings=()
secret_bindings+=("GUEST_COOKIE_SECRET=$(resolve_secret_version "$GUEST_COOKIE_SECRET_NAME" "${GUEST_COOKIE_SECRET_VERSION:-latest}")")

if [[ -n "${DISCORD_SECRET_NAME:-}" ]]; then
  secret_bindings+=("DISCORD_CLIENT_SECRET=$(resolve_secret_version "$DISCORD_SECRET_NAME" "latest")")
fi

twitch_secret_name="${TWITCH_SECRET_NAME:-}"
if [[ -z "$twitch_secret_name" && -n "${TWITCH_CLIENT_ID:-}" && -n "${TWITCH_CLIENT_SECRET:-}" ]]; then
  twitch_secret_name="tierbrawl-twitch-secret"
fi

if [[ -n "$twitch_secret_name" ]]; then
  if [[ -n "${TWITCH_CLIENT_SECRET:-}" ]]; then
    gcloud secrets describe "$twitch_secret_name" --project "$GCP_PROJECT_ID" >/dev/null 2>&1 || \
      gcloud secrets create "$twitch_secret_name" --project "$GCP_PROJECT_ID" \
        --replication-policy=user-managed --locations="$GCP_REGION" --quiet
    gcloud secrets add-iam-policy-binding "$twitch_secret_name" \
      --project "$GCP_PROJECT_ID" \
      --member="serviceAccount:$runtime_identity" \
      --role=roles/secretmanager.secretAccessor --condition=None --quiet >/dev/null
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
  secret_bindings+=("TWITCH_CLIENT_SECRET=$(resolve_secret_version "$twitch_secret_name" "latest")")
fi

openverse_secret_name="${OPENVERSE_SECRET_NAME:-}"
if [[ -z "$openverse_secret_name" && -n "${OPENVERSE_CLIENT_ID:-}" && -n "${OPENVERSE_CLIENT_SECRET:-}" ]]; then
  openverse_secret_name="tierbrawl-openverse-secret"
fi

if [[ -n "$openverse_secret_name" ]]; then
  if [[ -n "${OPENVERSE_CLIENT_SECRET:-}" ]]; then
    gcloud secrets describe "$openverse_secret_name" --project "$GCP_PROJECT_ID" >/dev/null 2>&1 || \
      gcloud secrets create "$openverse_secret_name" --project "$GCP_PROJECT_ID" \
        --replication-policy=user-managed --locations="$GCP_REGION" --quiet
    gcloud secrets add-iam-policy-binding "$openverse_secret_name" \
      --project "$GCP_PROJECT_ID" \
      --member="serviceAccount:$runtime_identity" \
      --role=roles/secretmanager.secretAccessor --condition=None --quiet >/dev/null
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
  secret_bindings+=("OPENVERSE_CLIENT_SECRET=$(resolve_secret_version "$openverse_secret_name" "latest")")
fi

joined_secrets="$(IFS=,; echo "${secret_bindings[*]}")"

echo "==> Deploying $GCP_SERVICE to Cloud Run ($GCP_REGION, \$0/mo idle scale-to-zero)..."
gcloud run deploy "$GCP_SERVICE" \
  --source . \
  --project "$GCP_PROJECT_ID" \
  --region "$GCP_REGION" \
  --service-account "$runtime_identity" \
  --allow-unauthenticated \
  --env-vars-file "$deploy_env_file" \
  --set-secrets "$joined_secrets" \
  --port 8080 \
  --cpu 1 \
  --memory 512Mi \
  --min-instances 0 \
  --max-instances 3 \
  --concurrency 80 \
  --timeout 60 \
  --cpu-throttling \
  --cpu-boost \
  --startup-probe 'httpGet.path=/api/health,httpGet.port=8080,timeoutSeconds=3,periodSeconds=5,failureThreshold=24' \
  --quiet

service_url="$(gcloud run services describe "$GCP_SERVICE" --project "$GCP_PROJECT_ID" --region "$GCP_REGION" --format='value(status.url)')"

# Ensure Artifact Registry keeps only latest 3 images (0.5 GB free tier)
if gcloud artifacts repositories describe cloud-run-source-deploy --location="$GCP_REGION" --project="$GCP_PROJECT_ID" >/dev/null 2>&1; then
  cat > "$deploy_dir/ar-cleanup.json" <<'JSON'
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
    --policy="$deploy_dir/ar-cleanup.json" --quiet >/dev/null 2>&1 || true
fi

# Ensure Cloud Run hostname + web.app are authorized domains and email/password + anonymous auth stay disabled
run_host="${service_url#https://}"
run_host="${run_host%%/*}"
python3 - "$GCP_PROJECT_ID" "$run_host" "${APP_DOMAIN:-}" <<'PY'
import json, subprocess, sys, urllib.request
proj, run_host, app_domain = sys.argv[1], sys.argv[2], sys.argv[3]
token = subprocess.check_output(['gcloud', 'auth', 'print-access-token'], text=True).strip()
url = f"https://identitytoolkit.googleapis.com/admin/v2/projects/{proj}/config"
req = urllib.request.Request(url, headers={'Authorization': f'Bearer {token}', 'x-goog-user-project': proj})
cfg = json.loads(urllib.request.urlopen(req).read().decode())
domains = set(cfg.get('authorizedDomains', []))
www_domain = f'www.{app_domain}' if app_domain and not app_domain.startswith('www.') else ''
for d in ('localhost', f'{proj}.firebaseapp.com', f'{proj}.web.app', run_host, app_domain, www_domain):
    if d:
        domains.add(d)
patch_body = {
    'authorizedDomains': sorted(domains),
    'signIn': {
        'email': {'enabled': False, 'passwordRequired': False},
        'anonymous': {'enabled': False},
    },
}
patch_req = urllib.request.Request(
    url + '?updateMask=authorizedDomains,signIn.email,signIn.anonymous',
    data=json.dumps(patch_body).encode(),
    headers={'Authorization': f'Bearer {token}', 'x-goog-user-project': proj, 'Content-Type': 'application/json'},
    method='PATCH',
)
urllib.request.urlopen(patch_req).read()
PY

python3 - "$temp_firebase_cfg" <<'PY'
import json, os, sys
config = json.load(open('firebase.json'))
config['hosting']['site'] = os.environ['GCP_PROJECT_ID']
config['hosting']['rewrites'][0]['run'].update(
    serviceId=os.environ['GCP_SERVICE'],
    region=os.environ['GCP_REGION'],
)
with open(sys.argv[1], 'w') as fh:
    json.dump(config, fh, indent=2)
PY

echo "==> Publishing pinned Firebase Hosting release & Firestore rules/indexes..."
GOOGLE_CLOUD_QUOTA_PROJECT="$GCP_PROJECT_ID" \
FIREBASE_TOKEN="${FIREBASE_TOKEN:-$(gcloud auth print-access-token)}" \
npx -y firebase-tools@latest deploy --only hosting,firestore --project "$GCP_PROJECT_ID" --config "$temp_firebase_cfg" --non-interactive

echo "==> Running direct Cloud Run health & origin-guard check ($service_url)..."
node scripts/smoke-deployment.mjs "$service_url" --health-only

hosting_url="https://${GCP_PROJECT_ID}.web.app"
echo "==> Running smoke tests against live Firebase Hosting ($hosting_url)..."
node scripts/smoke-deployment.mjs "$hosting_url"

echo ""
echo "=================================================================="
echo "TIER BRAWL LIVE DEPLOYMENT VERIFIED!"
if [[ -n "${APP_DOMAIN:-}" ]]; then
  echo "  Custom Domain:       https://${APP_DOMAIN}"
fi
echo "  Website (CDN + SSL): $hosting_url"
echo "  Cloud Run Origin:    $service_url"
echo "=================================================================="
