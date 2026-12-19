# PHASE 5 — FIREBASE HOSTING DEPLOYMENT REPORT

- **Date:** 2026-12-19 · **Project/site:** `iti-attendance-system-dd901` (Firebase Hosting only; **no Netlify deploy performed**)
- **Status: DEPLOYED AND VERIFIED LIVE**

## Build & preparation (all verified before deploy)
- Frontend tests: **96 pass, 0 fail**. ESLint on all changed files: **clean (exit 0)**.
- Production build (`npm run build`, `.env.production`): success, 2257 modules, asset **`assets/index-CIl1C_jE.js`** (1,556,730 bytes), CSS `index-sNW5SQgs.css`, `xlsx-Cznzrv2E.js`, `logo.png`. Production API base verified in bundle/config: `https://iti-attendance-backend.onrender.com`; Firebase project/app config from `.env.production` (values not recorded here).
- Synced `frontend/dist` → `backend/hosting-public` (the directory `backend/firebase.json` hosting.public points to), removed the stale Dec-19 asset `index-V0FBwNaT.js`; `hosting-public/index.html` references only `assets/index-CIl1C_jE.js`. Final hosting-public: 5 files (index.html + 4 assets) — matching the known-good Dec-19 deployment shape.

## Deployment
- `firebase deploy --only hosting --project iti-attendance-system-dd901` from `backend/`: found 5 files, upload complete, version finalized, release complete — “Deploy complete”.

## Live verification (actual responses)
- `GET https://iti-attendance-system-dd901.web.app/` (and `.firebaseapp.com` alias checked in Phase 1 for prior build) → 200, serves `assets/index-CIl1C_jE.js`.
- `GET /login` → 200 (SPA rewrite intact, direct-route refresh works).
- New bundle content checks: `updateOwnProfile` ×4, `Get Credential` ×3, exact student contact message ×2, `Phone number is required` present, `Your assigned trade` present, Render URL ×2 — confirming the Phase 2 frontend (not the older build) is live.
- Auth connectivity exercised live in Phase 6 (real sign-ins for four created test accounts against production Auth + Render backend calls all succeeded).

## Notes / remaining issues
- Browser-console/visual testing was performed at HTTP/asset/API level in this environment (no interactive browser session); rendering behaviour covered by the 96 frontend unit tests and Phase 6 API-level live tests. Recommend a human click-through on a desktop + phone viewport post-release (mobile WebView untouched by design).
- The `hosting-public` sync remains a manual copy step (no sync script in repo) — deployment order for future releases: build → sync → deploy hosting (after backend when phone-required contracts change; see Phase 2.1 §8).

## Rollback
Redeploy previous hosting assets: previous build files are in git history (`backend/hosting-public` at `a9db359` contained `index-V0FBwNaT.js` — note that directory is build output; simplest rollback is checkout prior commit's hosting-public/dist build and `firebase deploy --only hosting`), then verify live asset hash returns to the prior file. Pair with backend/rules rollback only if fully reverting Phase 2 (see Phase 3/4C reports).
