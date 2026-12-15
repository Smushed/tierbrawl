# Tier Brawl — Multiplayer Blind Tier-List & Consensus Reveal

**Multiplayer Tier Lists** — Rank privately with friends, then reveal the group average and compare picks. Live at **https://tierbrawl.com**

Tier Brawl is a fast, competitive multiplayer tier-list war room where a group ranks 15–30 items simultaneously in complete secrecy and reveals their mathematically averaged consensus board, broadcast superlatives, ballot comparison matrix, and shareable 1200px PNG posters.

## Key Features
- **30-Second Multiplayer Setup**: Signed-in hosts pick from 12 curated Starter Packs (25–28 items each), 18 Ready-to-Rank Group Chat Suggestions, or build a custom list via Smart Autocomplete (local index + Wikimedia thumbnails), bulk paste, and client-side `112×112` WebP image crop/upload.
- **Zero-Signup Guest Join**: Friends click the 6-character invite link (`/r/:code`), enter a nickname, and start ranking immediately via an HMAC-signed `__session` cookie. Signing in later seamlessly claims their ballots and fan votes with zero double-voting.
- **True Blind Simultaneous Ranking**: Opponent placements are strictly redacted on the server until reveal. Features desktop drag-and-drop, keyboard shortcuts (`S`–`F`), and a rapid **1-tap mobile tier bar** engineered for zero horizontal overflow on `390px` phones.
- **Consensus Reveal & Superlatives**: Weighted mean (`S=5`..`F=0`), exact tie-breaking, controversy/unanimous badges, 6 broadcast awards (*Biggest Hater*, *Biggest Glazer*, *Wildest Hot Take*, *Room Hive-Mind*, *Most Polarizing*, *Unanimous Lock*), Ballot Comparison Matrix, live chirps (`VALID`, `CRIMINAL`, `BASED`, `RIGGED`), and Public Fan Poll.
- **Solo Mode vs. Global Crowd**: Instant zero-signup solo ranking against live Crowd Tier averages with Contrarian Index scoring.
- **1200px PNG Poster Export & 1-Click Rematch**: Native `<dialog>` share studio exporting *Group Consensus + Superlatives* or *My Personal Ballot ("Roast My Tiers")* posters.
- **Privacy & Commercial Transparency**: Plain-English `/terms` and `/privacy` with working CCPA/CPRA **Do Not Sell or Share** toggle, `Sec-GPC: 1` enforcement, secret-redacted Cloud Logging, and instant self-service account deletion (`DELETE /api/me`).

## Development
```bash
npm install
npm run dev      # Express API on :8080 + Vite frontend on :5173
npm run check    # Type-check + unit/API integration tests + production build
npm run test:e2e # Multi-context Playwright desktop + 390px mobile E2E tests
```

## Production Architecture
Deployed on Google Cloud Run (scale-to-zero `$0/mo` idle) + Firestore Standard (free tier, server-only Admin SDK) + Firebase Hosting CDN + Firebase Auth. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
