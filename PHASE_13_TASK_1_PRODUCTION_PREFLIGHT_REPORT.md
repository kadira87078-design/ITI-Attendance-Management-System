# Phase 13 — Task 1 Report: Production Preflight Audit (READ-ONLY)

Project: ITI Attendance Management System
Project root (verified): `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
Firebase project: `iti-attendance-system-dd901`
Date: 2026-12-22
Overall verdict: **NOT READY for production deployment** — implementation is in strong shape, deployment/packaging blockers remain (§12).

This audit was strictly read-only: no code or config changes, no deploys, no production writes (one public GET of the hosting `/login` page), no installs, no Git mutations. Safe local checks only (unit suites + production build).

## 1. Executive Summary

| Area | Status |
|---|---|
| Implementation completeness (code, tests, emulator E2E incl. browser) | PASS |
| Database architecture compliance (nine collections, IDs, fields) | PASS |
| Authentication / Login ID system | PASS |
| Backend readiness (handlers registered, authz, rollback) | PASS |
| Security rules (repo) | PASS (repo) / NOT VERIFIED (deployed text) |
| Hosting configuration | **FAIL** (`hosting.public` wrong; live site serves legacy build) |
| Production env configuration | **FAIL** (backend URL placeholder; no `.env.production`) |
| Release reproducibility (Git) | **FAIL** (all work uncommitted; HEAD is legacy) |
| Backup & recovery | **FAIL** (none exists or tested) |
| Production data state | PARTIAL (Firestore verified empty in Step 2A; Auth inventory still blocked) |

Verified facts are marked **[FACT]**; inferences **[INFERENCE]**; unknowns **[UNKNOWN]**.

## 2. Verified Project Environment — PASS

- Actual root confirmed as the previously verified path (PWD + git rooted there). **[FACT]**
- All six required prior reports exist and were read: `PHASE_12_STEP_1_READINESS_REPORT.md`, `PHASE_12_STEP_2A_PRODUCTION_INVENTORY_REPORT.md`, `PHASE_12A_APPLICATION_INTEGRATION_AUDIT.md`, `PHASE_12B_TASK_5_E2E_TEST_REPORT.md`, `PHASE_12B_TASK_5A_BROWSER_E2E_REPORT.md`, `PHASE_12B_TASK_6_REPORT.md`. **[FACT]**

## 3. Git Status — FAIL (for deployment reproducibility)

- Branch `main`, HEAD `10ff0a0` (the December legacy deployment commit). **[FACT]**
- Staged: **0 files**. Working tree: 33 tracked files modified + 26 untracked entries at audit start (56 short-status entries; 59 after local build outputs). **All Phase 1–12B implementation exists only as uncommitted working-tree changes.** HEAD therefore does **not** contain the approved implementation, and no release tag/commit exists to deploy from reproducibly. **[FACT]**
- No reset/stash/checkout/clean was performed. **[FACT]**

## 4. Firebase Production Configuration — PARTIAL

- `.firebaserc`: `default` and `production` both → `iti-attendance-system-dd901`. ✅ **[FACT]**
- `backend/firebase.json` top-level keys: `emulators, firestore, storage, hosting` — **no top-level `functions` deploy block** (legacy `backend/functions/` is not deployable from this config; only the emulator port key exists under `emulators`). ✅ **[FACT]**
- Firestore config points at repo `firestore.rules` + `firestore.indexes.json` (7 indexes). Single `(default)` database per Step 2A inventory (no second database found there); `backend/server/src/admin.js` defaults project id but emulator-gates by env hosts. ✅ (code + Step 2A) **[FACT]/[INFERENCE for live DB list]**
- `.firebaserc` targets empty; hosting site is implicit default site. **[FACT]**

## 5. Hosting Readiness — FAIL

- `backend/firebase.json:28`: `hosting.public = "hosting-public"` — **wrong**; that directory does not exist (real build output is `frontend/dist`, build verified locally). A `firebase deploy --only hosting` from `backend/` would fail or publish nothing. **[FACT]**
- Live check (read-only GET): `https://iti-attendance-system-dd901.web.app/login` → HTTP 200 serving asset `index-CpFzG74Z.js`, matching the **old** December deployment report (Hosting `CpFzG74Z`). The live website therefore still serves the **legacy build**, not the current implementation. **[FACT]** `[INFERENCE: asset hash equality with the December report identifies it as the legacy bundle]`

## 6. Backend Deployment Readiness — PARTIAL

PASS items **[FACT, code-inspected + tested]**:
- `backend/server/` is the sole authoritative backend (Express, `npm start` = `node server.js`, port env `PORT` default 8081; 81 handlers registered incl. `listTrades`, `verifyLoginId`, `createStudent`, `createTeacher`).
- Login-ID-first auth (Task 2/2A/6): `verifyLoginId` → registry `accountUid` → profile role/active checks; password verification by Firebase Auth only; sequential ADMIN/PRINCIPAL IDs; approved initial passwords (student/teacher defaults; principal default; admin `admin123` via bootstrap).
- Provisioning for all four roles with rollback (Auth delete + phone release) and audit logging; attendance (doc ID `{uid}_{date}`, exact 5 fields, duplicate/manual precedence), holidays (+ retained `holiday_requests` workflow), trades/assignments callables.
- Env requirements documented in `backend/server/.env.example` (`PORT, FIREBASE_PROJECT_ID, GOOGLE_APPLICATION_CREDENTIALS, ALLOWED_ORIGINS, *_EMULATOR_HOST`); Admin init fails fast on malformed/absent credentials in production mode.

PARTIAL:
- **Production frontend env unresolved (FAIL-side):** `frontend/.env.production.example:19` still has `VITE_BACKEND_API_URL=https://REPLACE-WITH-DEPLOYED-BACKEND-URL.example.com` and **no `frontend/.env.production` exists**. Building with that placeholder makes privileged callables fall back to `httpsCallable` (Functions emulator path), which has no deployed functions — account provisioning would fail in production. **[FACT]**
- **Backend deployment state NOT VERIFIED:** whether a current-code backend is deployed anywhere (Render or otherwise) was not inspected in this pass (no dashboard/API access attempted); the December report's Render URL describes the legacy deployment. **[UNKNOWN]**
- Remaining direct frontend Firestore reads (fallback/own-profile class, documented since Phase 12A): `attendanceService` direct `attendance_records` queries + `onSnapshot` (backend-first with direct fallback), `holidayService` direct `Holidays` list fallback, profile `getDoc` probes, and the now-unused `utils/teacherScope.js` legacy read. None block the primary flows post-Task 6, but they are residual hybrid surface. **[FACT]**

## 7. Database Architecture Compliance — PASS (code/rules level)

- Exactly the nine approved collections in code constants (`backend/server/src/collections.js`, `frontend/src/firebase/collections.js`) and rules match blocks (10 `match` incl. parent). Profile doc ID = Auth UID; `login_id_registry` keyed by Login ID with `accountUid`; no `uid` fields written by provisioning; no plaintext passwords in Firestore (verified Tasks 3–6).
- Student suffix `@LMIT` everywhere (Task 1); teacher `{Trade}{DDMMYYYY}@LMIT`; attendance IDs `{FirebaseAuthUID}_{YYYY-MM-DD}` with exactly `{studentId, date, inTime, outTime, status}` (Task 3/5 evidence).
- Students without a trade: direct creation now **requires** a trade (Task 4 B1) — no Login ID/password issued pre-assignment; bulk/sync legacy unassigned behaviour preserved.
- Legacy collections (`users`, `batches`, `teacher_assignments`, `phone_index`, `device_*`, `*_requests` except retained `holiday_requests`) still have backend write paths from pre-existing workflows — preserved deliberately; retirement requires a separate approved migration (not a deployment blocker if the empty-DB greenfield path in §13 is chosen, but must be consciously accepted).

## 8. Authentication and Login Readiness — PASS

- Login page is Login ID + Password only (all roles); email is internal-only identity. `verifyLoginId` (pre-login, rate-limited transport) + Firebase Auth password verification; inactive/conflicting/missing mappings rejected; frontend role spoofing ignored (Tasks 2/5/6 evidence, incl. browser logins for admin/student/teacher in emulator).
- Session/logout verified in-browser (Task 5A/6). Role enforcement: backend `requireAdmin` for creation, permission matrix unchanged (Task 6 Step 5 verification).

## 9. Security and Rules Readiness — PARTIAL

- Repo `firestore.rules`: deny-by-default, only the nine collections matched, claim + profile `isActive==true`, Holidays get/list split with trade scoping, `audit_logs` closed to clients. ✅ **[FACT, repo]**
- Repo `firestore.indexes.json`: 7 indexes matching current queries; no legacy indexes. ✅ **[FACT, repo]**
- `storage.rules`: 3 paths, but retains a **legacy `match /users/{userId}/profilePictures/{fileName}`** block (line 28) referencing the retired `users` scheme — harmless under deny-by-default for other paths, but should be corrected to the approved scheme before any storage use. ⚠️ **[FACT]**
- **Deployed rules/indexes text: NOT VERIFIED** — no read-only CLI/API path was available in Step 2A to fetch serving rules; repo files are the only evidence. Deploying current rules would replace whatever is live (live rules may still be the legacy set that the current code's data shape contradicts). **[UNKNOWN]**

## 10. Backup and Recovery Readiness — FAIL

- **No verified Firestore backup exists** (Step 2A: `firestore:backups:list` → none). No Storage buckets exist to back up (Step 2A). Auth inventory/export **blocked** (no service-account credentials provided; counts/claims/disabled still unknown). No restore has ever been tested. **[FACT]**
- Mitigating fact: production Firestore was verified **empty** (Step 2A) and Storage empty — current-loss exposure is minimal *if* Auth also proves empty **[UNKNOWN]**.
- Before any deployment/initialization, required: Firestore export to a versioned GCS bucket, Auth identity export (uid/email/claims/disabled only — never hashes in chat/reports), storage listing, and a restore verification in an isolated project/emulator.

## 11. Test and Build Results — PASS (local, non-production)

| Check | Result |
|---|---|
| Backend unit suite (`npm test`, shim-isolated) | **229/229 pass** |
| Frontend unit suite (`node --test`) | **119/119 pass** |
| Frontend production build | **success** (10.40s) |
| Emulator API E2E (Task 5) | PASS (creation→registry→login, negatives) |
| Browser E2E (Tasks 5A/6) | PASS after Task 6 fix (admin/student/teacher UI flows, dialogs, dashboards, logout) |
| TypeScript checks | NOT APPLICABLE (no TS in authoritative trees; legacy `backend/functions` TS not built/deployed) |
| Production verification | NOT PERFORMED (forbidden in this phase; live site checked read-only only) |

## 12. Production Blockers

1. **No committed release.** Everything since `10ff0a0` is uncommitted (33 modified + 26 untracked). Deployment from HEAD would ship legacy code. → Commit + tag the approved state first.
2. **Hosting config wrong.** `hosting.public = "hosting-public"` (missing dir) instead of `frontend/dist`. → Fix config (or the repo's documented manual sync) before any hosting deploy.
3. **Production backend URL unresolved.** `VITE_BACKEND_API_URL` placeholder; no `.env.production`. The documented real backend URL (December reports) must be confirmed current and baked into the production build — otherwise privileged callables cannot work live. → Decide/verify the deployed backend for current code.
4. **No backup/restore.** No Firestore export, no Auth export strategy executed, no restore test. → Complete Step 2B prerequisites (operator credentials + bucket), export, and verify restore in isolation.
5. **Auth production state unknown.** User count/claims/disabled still blocked (Step 2A §2). If Auth has accounts while Firestore is empty, they have no profiles and need identity mapping before go-live. → Operator-supplied read-only credentials locally (never via chat).
6. **Deployed rules/indexes unverified.** Live serving rules may be legacy; current code assumes new rules. Deploying new rules/indexes is part of cutover and must be sequenced with backend/hosting (Phase 11 plan).
7. **Live website is the legacy build** (asset `CpFzG74Z`). Any "go-live" claim before redeploy would be false. **[FACT]**

Non-blocking advisories: `storage.rules` legacy `users/…` block; dead `teacherScope.js` util; residual direct-read fallbacks (§6); backend counting scans (scale note, Task 6 §12).

## 13. Recommended Next Steps (in order; each needs explicit approval)

1. **Commit + tag** the current working tree (all Phase 1–12B work) — creates the reproducible release. *(Approval-gated; not done here.)*
2. **Fix hosting config** (`public` → `frontend/dist`) and create real `frontend/.env.production` with the confirmed backend URL; rebuild and re-run frontend suite/build.
3. **Step 2B backup:** operator provides local read-only service-account credentials + backup bucket; export Firestore/Auth(identity-only)/storage listing; verify restore in an isolated demo project.
4. **Confirm Auth state:** if Auth is empty too → greenfield cutover (rules+indexes → backend → hosting → bootstrap admin → smoke tests per Phase 11). If Auth has users → identity-mapping workstream first.
5. **Cutover rehearsal** on the restored/isolated copy (Phase 11 criteria), then coordinated production deployment in a maintenance window, followed by smoke tests (admin/student/teacher Login-ID logins).
6. **Post-deploy advisories:** correct `storage.rules` legacy path; decide retirement of legacy-collection write paths; remove dead `teacherScope.js` util.

## 14. Compliance statement

Read-only audit. No production deployment, writes, deletes, migrations, config changes, installs, or Git mutations occurred. Local test/build execution used shims only (no production contact; the single production interaction was an unauthenticated GET of the public `/login` page and CLI-free config inspection). Working tree preserved exactly as found (build outputs aside).

**Final status: NOT VERIFIED-READY — implementation PASS, deployment readiness FAIL (blockers §12). Do not deploy until §13 steps 1–4 are approved and complete.**
