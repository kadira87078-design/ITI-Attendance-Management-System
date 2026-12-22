# Phase 12 — Step 1: Environment & Production Inventory Readiness Report

Read-only preparation only. **No production access, no inventory taken, no backup created, nothing deployed or modified.** Stop here pending explicit authorization for Step 2.

## 1. Verified project location [FACT]
- Project root (verified live, not assumed): `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
- Frontend: `frontend/` · Authoritative backend: `backend/server/` (`server.js`, Express, port `PORT||8081`) · Legacy: `backend/functions/` (present on disk, **excluded from deployment** — see §3)
- Firebase project: `iti-attendance-system-dd901` (`backend/.firebaserc` default+production) · Database: `(default)` (no named-database usage anywhere in source)

Reports read this phase: `PHASE_10_PRODUCTION_READINESS_AUDIT.md`, `PHASE_11_PRODUCTION_MIGRATION_PLAN.md` (plus Phase 7–9 reports on file).

## 2. Git and release status [FACT]
- Branch: `main` · HEAD: `10ff0a0` ("Full production deployment report: Render a866ed6 live, Hosting … live …") — i.e. HEAD is the *previously deployed legacy* code.
- Working tree: **27 modified files, 10 untracked, 0 staged.** All Phase 1–9 implementation changes (schema migration, rules, security hardening, tests, reports) remain **uncommitted**; Phase 10–11 reports and `backend/server/src/collections.js`, `frontend/src/firebase/collections.js`, `scripts/` are untracked.
- Consequence [FACT]: there is currently **no committed release** representing the approved architecture; a production deploy from this tree requires an explicit commit/tag decision first (not performed; committing is out of scope for this step and needs instruction).
- Hosting: `backend/firebase.json` `hosting.public = "hosting-public"` — **directory does not exist** (`backend/hosting-public` absent; build output is `frontend/dist`). Hosting deploy from `backend/` remains blocked (Phase 10 C3, unchanged).
- Production backend URL: `frontend/.env.production` **does not exist locally**; `.env.production.example` still contains the placeholder `VITE_BACKEND_API_URL` (value not reproduced here). `frontend/.env.local` also absent locally. A production build/runtime therefore still lacks a confirmed backend URL (Phase 10 H1, unchanged).

## 3. Firebase configuration findings [FACT]
- `backend/firebase.json`: no top-level `functions` deployment block (removed Phase 8; the only `functions` key is the emulator port under `emulators`) → `backend/functions/` cannot be deployed by current config ✓. `firestore` rules/indexes and `storage` rules wired ✓. Emulators: auth 9099 / firestore 8080 / functions 5001 / storage 9199.
- `backend/.firebaserc`: `default` and `production` both `iti-attendance-system-dd901` ✓ (no secondary project).
- Backend runtime (`backend/server/render.yaml`): Render web service `iti-attendance-backend`, `rootDir: backend/server`, `npm install --omit=dev`, `npm start`, **free plan**. Required server env names (from `backend/server/.env.example`, values never printed): `PORT`, `FIREBASE_PROJECT_ID`, `GOOGLE_APPLICATION_CREDENTIALS` (secret file), `ALLOWED_ORIGINS`; emulator hosts must be **empty** in production.
- Frontend required env names (from `.env.production.example`): `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_MEASUREMENT_ID`, `VITE_FIREBASE_USE_EMULATORS` (must be `false`), `VITE_BACKEND_API_URL` (real deployed backend URL — currently placeholder).
- No CI workflows (`.github/workflows` absent) [FACT]: deploys are manual CLI/Render operations.

## 4. Production access prerequisites (for Step 2 authorization)
All of the following are **required before any inventory/backup** and none were used or verified in this step:
1. **Operator identity**: a named human operator with Firebase project access (not a shared credential), recorded in the run log.
2. **Read-only credentials for inventory**: a service account (or `gcloud`/`firebase login` operator session) with *read* roles only for Step 2a: `roles/datastore.viewer` (or Firestore export permission for backup), `roles/firebaseauth.viewer`, `roles/storage.objectViewer` (inventory only), plus `roles/firebase.viewer`-equivalent for rules/indexes snapshot. **No write roles** until a separately approved migration window.
3. **Backup destination**: a GCS bucket (versioning enabled) in the same project for Firestore export + a restricted location for Auth-identity export (uid/email/claims/disabled only — no passwords exist to export); operator-held encryption/retention settings recorded.
4. **Maintenance window**: agreed date/time + rollback decision-maker named (inventory itself is read-only and needs no window; backup export ideally low-traffic).
5. **Release decision**: explicit instruction to commit/tag the Phase 1–9 tree (or a named commit range) so the inventoried target architecture matches a reproducible build.

## 5. Inventory & backup preparation checklist (Step 2 scope — not executed)
**Inventory exports to capture (read-only):**
- [ ] Firestore: collection list + per-collection doc counts; per-collection field-presence sample (keys only, incl. legacy `users/students/teachers/trades/batches/...` + subcollection presence `students/{id}/attendance`)
- [ ] Attendance shapes present: doc-ID patterns (subject-suffixed?), `studentUid` values referencing missing students, lean subcollection existence
- [ ] Auth: user count; per-user uid/email/claims(role)/disabled/displayName (no secrets); users without profiles; profiles without Auth users; duplicate Login IDs; `users.role` distribution; missing-`uid` student docs
- [ ] Storage: bucket + object inventory (names/sizes only)
- [ ] Config snapshots: serving rules + indexes (read-back), Render service env *names* and secret-file presence (values never printed), live hosting build hash

**Backup to create & verify (after inventory):**
- [ ] Managed Firestore export to backup bucket; record export ID/time
- [ ] Auth identity export (as §4.3) to restricted storage
- [ ] Storage bucket mirror (if objects exist)
- [ ] Rules/indexes snapshot + release commit tag recorded
- [ ] **Verification:** export manifest vs inventory counts (difference = 0); restore rehearsal into an isolated demo project/emulator with count parity + per-role login checks (Phase 11 §8 criteria) recorded with timings

## 6. Blockers
- **B1 (release):** Phase 1–9 changes uncommitted — no reproducible approved-architecture release exists yet. *Needs operator instruction to commit/tag.*
- **B2 (config):** `hosting.public` → non-existent directory; `VITE_BACKEND_API_URL` placeholder; no local `.env.production`. *Needs values/decisions, not code guesses.*
- **B3 (access):** no production credentials/window used or verified in this step — by design. *Needs §4 prerequisites supplied by the operator.*
- **B4 (backup):** `backups/` contains only empty `auth/`/`firestore/` directories — no existing backup to rely on [FACT].

## 7. Exact next actions (awaiting explicit authorization)
1. Operator confirms §4 prerequisites (identity, read-only credentials, backup bucket, window, commit instruction).
2. Step 2a: run the §5 inventory exports (read-only) and record counts/conflict lists — **no writes**.
3. Step 2b: create + verify the backup (§5 verification + isolated restore rehearsal).
4. Only then: Phase 11 §8 rehearsal, then a separately approved cutover plan.

**Confirmation:** Step 1 is complete and stopped here. No production Firestore/Auth/Storage access occurred, no scripts were run against production, nothing was deployed, and no files were modified other than this report.
