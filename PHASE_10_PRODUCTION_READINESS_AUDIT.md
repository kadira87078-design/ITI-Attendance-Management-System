# Phase 10 — Final Production Readiness Audit (Read-Only)

## 1. Confirmed project path
`C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project` · Firebase project `iti-attendance-system-dd901` · `(default)` Firestore · frontend `frontend/`, authoritative backend `backend/server/`, legacy `backend/functions/` excluded from deployment (Phase 8: `functions` block removed from `backend/firebase.json`).

## 2. Production configuration verification
- `backend/.firebaserc`: default/production = `iti-attendance-system-dd901` ✓. No secondary database configured anywhere (no `getFirestore(app, '<name>')` named-DB usage; `(default)` targeted) ✓.
- `backend/firebase.json`: firestore rules/indexes wired; **hosting `public: "hosting-public"` — that directory does not exist** (frontend build output is `frontend/dist`). `firebase deploy --only hosting` from `backend/` would serve nothing/fail. ✗ BLOCKER
- `frontend/.env.production.example` contains the real public Firebase *web* config (web API key/app ID are public identifiers by design in Firebase) **and a placeholder** `VITE_BACKEND_API_URL=https://REPLACE-WITH-DEPLOYED-BACKEND-URL.example.com` with an explicit TODO. `frontend/.env.production` **does not exist locally**. A clean production build therefore starts with no backend URL (privileged callables would fall back to `httpsCallable` → Functions that do not exist) and, without injected env, `frontend/src/firebase/config.js` throws at runtime. ✗ BLOCKER
- Legacy Functions excluded from deployment ✓ (Phase 8). No CI workflows exist (`.github/workflows` absent) — deployments are manual CLI/Render operations with no automated gate.

## 3. Authentication security findings
- Role resolution: server `getCallerUser` trusts custom claims first, then profile collection by Auth UID (`collections.js findProfile`); frontend mirrors this. No public admin registration; `assignRole` rejects ADMIN/PRINCIPAL targets; bootstrap scripts are operator-only, one-time, emulator/production-guarded (§5 Phase 8). No self-promotion path found in server code.
- Inactive handling: Auth `disabled` + rules require profile `isActive==true` (Phase 5); verified in emulator (Phase 6/9).
- Login-ID resolution is unauthenticated by necessity (pre-login) but returns only an email, is rate-limited (`sensitive` bucket, 15/min/IP), and uses a generic error — acceptable, but it is an account-enumeration-adjacent surface (email disclosure for valid Login IDs). MEDIUM.
- No secrets in frontend code found; service-account handling is server-side via `GOOGLE_APPLICATION_CREDENTIALS` file (`admin.js` validates shape, never logs contents). Real web-config values sit in `.env.production.example` (public identifiers; LOW).

## 4. Backend readiness (`backend/server/`)
- Startup: `server.js` listens on `PORT||8081`; **no SIGTERM/graceful shutdown handler** — deploys will drop in-flight requests. MEDIUM.
- AuthN/Z: Bearer ID-token verification on every callable; `requireRole` family centralised in `authz.js`; handlers consistently use ctx helpers. Input validation is extensive (per-handler). Error envelope consistent (`HttpError` → status/body), no stack leakage observed.
- CORS: manual middleware, allow-list from `ALLOWED_ORIGINS` with safe production defaults (web.app + firebaseapp + localhost dev origins); wildcard only if operator sets `*`. OK.
- Rate limiting: in-memory fixed-window per process (`rateLimit.js`) — effective only for a single instance; resets on restart. MEDIUM (Render free = single instance, so currently adequate; breaks silently if scaled).
- Logging: `console.*` only (~21 sites in server/handlers), no structured logging/monitoring/alerting evidence in repo. MEDIUM.
- Runtime: `render.yaml` targets Render free plan, `rootDir: backend/server`, `npm install --omit=dev`, `PORT=8081` pinned, secrets via dashboard sync vars. Free plan spin-down/limits are an availability risk for a login-critical service. HIGH (operational).
- No localhost-only assumptions in production paths found (emulator use is gated by env + `env.DEV` on frontend).

## 5. Frontend readiness
- Build: `vite build` succeeds (Phase 9; not re-run in Phase 10 to keep audit read-only — `dist/` present). Runtime config requires injected `VITE_FIREBASE_*` + real `VITE_BACKEND_API_URL` (§2 blocker).
- Auth state via `AuthProvider`/session cache; role-based routing in `AppRouter.jsx`. SPA rewrites configured (`** → /index.html`) ✓ refresh-safe.
- No sensitive data beyond public web config in frontend bundle/sources found.

## 6. Firestore & Storage security
- Rules (`backend/firestore.rules`): nine approved collections only, **no catch-all → everything else denied by default**; role helpers require claim + profile existence + `isActive==true`; Holidays trade-scoped via trusted profile `tradeId`; attendance read scoped by `studentId`/teacher trade; all client writes denied (Admin SDK only). Indexes match approved-schema queries (`Students/Teachers` by trade, `attendance_records` by studentId+date, `Holidays` by date, audit by performedBy/action+createdAt).
- **Critical interaction:** these rules deny the *legacy-shaped production data* (see §9-C1/C2).
- Storage rules rewritten to claims + role-collection `isActive` (no legacy `users`); owner-only profile pictures, staff-only reports. Each check performs up to 4 Firestore `get`s (`isActive()` fan-out) — correctness fine, cost/latency note only. LOW.
- Legacy workflows (`teacher_assignments`, `batches`, `phone_index`, device collections, request collections) have **no rules match blocks** → client-denied, Admin-SDK-only — consistent with server-mediated design; no breakage for backend flows, but any direct-SDK frontend reads of those (`teacher_assignments` in `assignmentService`/`teacherScope`) **will be denied under current repo rules**. HIGH (frontend/backend rules mismatch for assignment reads) — verify intended transport before deploy.

## 7. Operational readiness
- Required env (server): `PORT`, `FIREBASE_PROJECT_ID`, `GOOGLE_APPLICATION_CREDENTIALS` (secret file), `ALLOWED_ORIGINS`. Frontend: `VITE_FIREBASE_*`, `VITE_BACKEND_API_URL` (real URL missing — §2).
- Secrets: Render secret-file/dashboard vars per `render.yaml` + Phase 3 report; no evidence in repo of rotation/alerting. 
- Backups: `backups/` contains only empty `auth/` and `firestore/` directories — **no backup artefacts, schedule, or restore procedure evidenced**. Firestore PITR/exports not configured in any file inspected. HIGH.
- Rollback: git HEAD (`10ff0a0`) is the previously deployed code; Render rollback = redeploy prior commit (documented in Phase 3 report). No rollback plan exists for the *schema* transition itself. HIGH.
- Monitoring: health endpoint exists (`/health`); no uptime/alerting configuration in repo. MEDIUM.

## 8. Existing test evidence (distinguishing sources)
- **Independently rerun in Phase 10 (read-only execution):** backend unit suite **199/199 pass**; frontend unit suite **101/101 pass**. (No build/emulator/production access in this phase.)
- **Previously executed & reported (accepted as evidence, not rerun):** Phase 6 emulator rules 17/17; Phase 8 regression additions; Phase 9 emulator integration 34/34 + frontend production build success.
- **Not performed:** browser/UI automation (ever), physical RFID device verification, production smoke tests, load testing.

## 9. Findings (classified)

### CRITICAL
- **C1 — Deployed production ≠ repo code ≠ production data shape.** Repo reports (Phase 3/5, HEAD `10ff0a0`) state Render backend + Hosting were deployed 2026-12-19 running the *pre-Phase-1* schema code (`users`, lowercase collections) with production data in that shape. The Phase 1–9 working tree (27 files changed, **uncommitted**) implements the approved schema against data that does not yet exist in that shape. *Impact:* deploying any single layer (frontend only, backend only, or rules only) breaks production auth/data access. *Resolution:* sequenced migration — commit/release → backup → data migration (legacy→approved collections, dual-read window) → backend → rules → frontend, each verified. **Blocks deployment.**
- **C2 — Current repo rules would lock out legacy-shaped production data** (no match for `users`/lowercase collections → default deny). Deploying `firestore.rules` before data migration = total client data outage. **Blocks deployment** (deploy rules only after C1 migration).
- **C3 — Hosting target directory missing** (`hosting-public` does not exist). Hosting deploy from `backend/` cannot serve the React build. **Blocks hosting deployment** until `public` points at the real build output (or a documented copy step).

### HIGH
- **H1 — No real `VITE_BACKEND_API_URL`** (placeholder in example; no `.env.production`). **Blocks frontend deployment.**
- **H2 — No committed release / no schema rollback plan.** Phase 1–9 work uncommitted; rollback to HEAD restores old code but not a partially migrated database. **Blocks deployment.**
- **H3 — No evidenced backup/restore capability** (empty `backups/`). **Blocks data migration** (C1) until a verified backup exists.
- **H4 — `teacher_assignments` direct SDK reads vs deny-by-default rules** (§6). **Blocks** until transport is confirmed/intended.

### MEDIUM
- M1. No graceful shutdown; in-memory rate limiting (single-instance only).
- M2. Console-only logging; no monitoring/alerting configuration.
- M3. Render free-plan availability/limits for a login-critical backend.
- M4. Unauthenticated Login-ID→email resolution surface (mitigated by rate limit + generic errors).

### LOW
- L1. Public web config committed in `.env.production.example` (public by design; keep secrets out regardless).
- L2. Large JS chunk warning; storage-rules `get` fan-out cost; unused legacy helpers.

## 10. Deployment blockers
C1, C2, C3, H1, H2, H3 (and H4 pending confirmation). Each is independently sufficient to block.

## 11. Recommended remediation plan (in order)
1. Commit Phase 1–9 work as a release candidate; tag it.
2. Take & verify a full production backup (Firestore export + Auth user list); test restore into an emulator/demo project.
3. Build a rehearsed data-migration (legacy → approved collections) with dual-read compatibility window; dry-run on a restored copy.
4. Fix hosting config (`public` → real build output) and inject real `VITE_BACKEND_API_URL` + `.env.production` at build time; verify preview build boots.
5. Resolve H4 (assignment reads transport) and deploy sequence: backup → data migration → backend (Render) → rules/indexes → hosting, with per-step verification and a rehearsed rollback (prior build + prior ruleset + pre-migration backup).
6. Add graceful shutdown, decide backend plan tier, minimal uptime alerting on `/health`.

## 12. Final verdict
**NOT READY.** The application code is well-tested (199/199 backend, 101/101 frontend, emulator-validated), but deployment is blocked by the un-migrated production data/codebase mismatch, the missing hosting target and backend URL, and absent backup/rollback evidence. No partial-layer deployment is safe.

## 13. Confirmation
Read-only audit: **no production resources accessed or modified, nothing deployed, no source/configuration changed, no secrets exposed.** Evidence is from local files and previously reported test results, with unit suites independently rerun (§8).
