# Tier Brawl — Agent & Maintainer Guide

Tier Brawl (`tierbrawl.com`) is a Multiplayer Blind Tier-List & Consensus Reveal war room deployed on Google Cloud Run (scale-to-zero) + Firestore Standard (free tier) + Firebase Hosting CDN + Firebase Authentication.

## Architecture & Cost Invariants
- **$0.00/month idle baseline**: Cloud Run `min-instances: 0`, `max-instances: 3`, `concurrency: 80`, `--cpu-throttling`, no VPC connector, no Cloud NAT, no static IPv4; Firestore Standard `(default)` free tier.
- **Zero JSON service-account keys**: Runtime identity (`tierbrawl-runtime@<project>.iam.gserviceaccount.com`) uses IAM ADC (`roles/datastore.user`, `roles/firebaseauth.admin`, `roles/iam.serviceAccountTokenCreator`).
- **Blind Ranking Security Invariant**:
  - `firestore.rules` denies all client SDK reads/writes (`allow read, write: if false`).
  - While `room.phase !== 'revealed'`, `GET /api/rooms/:code`, HTML SSR payloads, and `/api/og/room/:code.svg` MUST NEVER include any opponent placements, `ownerUid`, `guestId`, `guestTokenHash`, or emails.
- **Zero `zod` in Client Bundle**: `zod` is strictly restricted to `@tierbrawl/backend`; `@tierbrawl/frontend` and `shared/` have zero `zod` imports.
- **Browser Support Policy**: Baseline Widely Available + progressive enhancement with lightweight feature-detected fallbacks for `<dialog closedby>`, `overscroll-behavior`, and Async Clipboard (`ClipboardItem`).

## Canonical Commands
- `npm run check` — Type-checks frontend + backend, runs unit + API integration tests, builds production bundles.
- `npm run test:e2e` — Runs isolated multi-context Playwright E2E tests against an ephemeral memory-backed server on port `4190`.
- `npm run setup:gcp` — Idempotently provisions GCP APIs, IAM, Secret Manager, Firestore, and Firebase Auth.
- `npm run deploy` — Runs validation gates, deploys Cloud Run, runs HTTP/SEO smoke checks, and publishes a pinned Firebase Hosting release.
