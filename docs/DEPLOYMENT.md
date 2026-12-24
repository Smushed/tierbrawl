# Tier Brawl: GCP & Firebase Production Deployment Guide

## $0.00/Month Idle Cost Architecture
- **Cloud Run (`us-central1`, Node 24)**: `min-instances: 0`, `max-instances: 3`, `concurrency: 80`, `--cpu-throttling`, `--cpu-boost`. Zero VPC connector, zero Cloud NAT, zero static IPv4.
- **Firestore Standard (`(default)`, `us-central1`)**: Free tier (50k reads / 20k writes / 1 GiB storage per day). All client SDK access is blocked via `firestore.rules` (`allow read, write: if false`); Express Admin SDK serves all data behind bounded 500-entry LRU caches and viewer-scoped `ETag` (`304 Not Modified`).
- **Firebase Hosting CDN**: Serves `/assets/**` with 1-year `immutable` caching and proxies dynamic HTML + API routes to Cloud Run via `pinTag: true` for `tierbrawl.com` and `tierbrawl-live.web.app`.
- **Secret Manager**: Stores the pinned `__session` HMAC secret (`tierbrawl-session-secret`) with single-region `user-managed` replication.
- **Zero JSON Service-Account Keys**: Runtime SA `tierbrawl-runtime@<project>.iam.gserviceaccount.com` uses IAM ADC (`roles/datastore.user`, `roles/firebaseauth.admin`, `roles/iam.serviceAccountTokenCreator`).

## One-Time Setup & Deploy
1. Copy `.env.gcp.example` to `.env.gcp` and populate project & Firebase Web SDK values.
2. Run `npm run setup:gcp` to enable APIs, create the runtime service account, provision Firestore & Secret Manager, and deploy rules + auth config.
3. Run `npm run deploy` to execute `npm run check`, `npm run test:e2e`, build & deploy Cloud Run, verify smoke checks, and publish a pinned Firebase Hosting release.

## Authentication, OAuth & AdSense
- **OAuth-Only Accounts**: Email/Password and Anonymous Auth are disabled in Firebase Identity Platform (`firebase.json`, `scripts/provision-firebase.mjs`, `scripts/deploy-gcp.sh`) and rejected by the backend token verifier. Guests join rooms without creating an account.
- **Google Sign-In**: Enabled via `firebase.json` / Firebase Console → Authentication → Sign-in method.
- **Discord OAuth2**: Set `DISCORD_CLIENT_ID` and `DISCORD_SECRET_NAME` in `.env.gcp` and add callback URL `https://tierbrawl.com/api/auth/discord/callback` in the Discord Developer Portal.
- **Twitch OAuth2 / OIDC**: Register a **Confidential** app in the Twitch Developer Console (`https://dev.twitch.tv/console/apps`) with callback URL `https://tierbrawl.com/api/auth/twitch/callback`, then set `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET` (auto-synced to Secret Manager as `tierbrawl-twitch-secret`) or `TWITCH_SECRET_NAME` in `.env.gcp`.
- **Local Dev Workaround**: `AUTH_MODE=local` is strictly restricted to non-production, non-cloud, memory-only loopback (`127.0.0.1`) sessions backed by an ephemeral per-process HMAC secret. Production omits `/api/auth/local-signin` completely.
- **Google AdSense**: Set `ADSENSE_CLIENT_ID`, `ADSENSE_LEADERBOARD_SLOT`, `ADSENSE_RECTANGLE_SLOT`, and `ADS_TXT_LINE` in `.env.gcp` and redeploy; CSP headers expand automatically.
