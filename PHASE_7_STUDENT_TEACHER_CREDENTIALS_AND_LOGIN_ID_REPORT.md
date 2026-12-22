# PHASE 7 — STUDENT & TEACHER CREDENTIALS, LOGIN ID AND ADMIN CONTROLS (LOCAL ONLY)

- **Date:** 2026-12-21 · **Mode:** Local implementation only — **nothing deployed, no production data/Auth changed** (one read-only production count was taken for §3; details below).
- **Baseline preserved:** Commits `c1d2531` + `0f0ef74` (Phase 2–6 production release) are the parent state. All seven Phase-2 fixes remain intact; this release builds on them.
- **Production references (unchanged, not deployed to):** `https://iti-attendance-system-dd901.web.app`, Render `https://iti-attendance-backend.onrender.com`, project `iti-attendance-system-dd901`. Local frontend build produced asset `index-BDh8LCfk.js` in `frontend/dist` only — `hosting-public` and the live site still serve the Phase 5 asset.

---

## 1. EXISTING ARCHITECTURE FINDINGS

- **Frontend:** React+Vite SPA; shared pages under `frontend/src/features/shared/*` (no per-role page folders in use). Transport: `callFunction(name,data)` → Render `POST /call/:name` when `VITE_BACKEND_API_URL` set (production), else Firebase httpsCallable emulator. Role from Auth custom claims → `users/{uid}` doc; frontend permissions are UX only.
- **Backend:** Express trusted backend (`backend/server/server.js` dispatcher, `src/handlers.js` ~6.8k lines, `src/authz.js` Bearer verification + server-side role resolution, `src/attendanceSync.js` device/sync). Firebase Cloud Functions in `backend/functions/src` remain a stale mirror (not the production path; unchanged this phase).
- **Auth/Firestore sync model (pre-existing):** provisioning creates the Auth user, sets the `role` claim, and batch-creates `students/{studentKey}` + `users/{uid}` (teachers: `teachers/{uid}` + `users/{uid}`); `ensureUserProfile` on the client only fills a missing users doc. Emails were already synthetic in the UI flows (see §4) but the bulk/sync student fallback used a *different* convention (`student-{roll}@iti.edu`) — unified in this phase.
- **Student identity:** doc ID = `studentKey` (`slug(name)_ROLL`), Auth UID in `uid` field; `rollNumber` unique; `tradeId` canonical trade doc ID (Phase 2.2 B2); `loginId` = `ROLL+TRADE@LMIT` persisted on student + users docs when assigned, `null` when unassigned; recomputed on roll/trade change (existing documented behaviour in TradeDetailPage modal).
- **Teacher identity:** doc keyed by Auth UID; Login ID `TRADE@JOINING_YEAR`; synthetic email `trade+year@lmit.edu`.
- **Principal identity:** only a `users/{uid}` doc; Login ID = email; created by ADMIN (`createPrincipal`, ≥12-char password, phone required since Phase 2). No principal role-document collection exists.
- **Device sync:** `attendance-sync/student_master_sync.py` → device-authenticated `syncStudentMaster` → `provisionStudent` (create) / direct update path (Phase 2 hardened for phones). `deviceUserId` remains a backend/sync field (`updateStudent` accepts it, sync uses it for matching) — only its *label* was removed from Student Details UI (§10).

## 2. EVERY MODIFIED FILE

Tracked modifications (11 files, +700/−34, plus 2 new files):

| File | Change summary |
|---|---|
| `backend/server/src/handlers.js` | Email helpers (`normalizeEmailInput`, `assertEmailAvailable`, `changeAuthEmail`, `rollbackAuthEmail`, `assertLoginIdAvailable`), `generateStudentEmail`/`generateTeacherEmail` (unified student convention), email pre-checks in provisioning, ADMIN email sync in `updateStudent`/`updateTeacher`/`updatePrincipal`, `planPrincipalPermanentDeletion` + `permanentDeletePrincipal`, Login-ID uniqueness checks, registrations in both export maps |
| `backend/server/tests/credentials.test.js` | Bulk-email expectation updated to unified convention |
| `backend/server/tests/profilePhone.test.js` (+123) | Mock `count()`/`batch.delete`/`getUserByEmail`; tests: email generation, student/teacher/principal email sync, duplicate rejection, non-ADMIN rejection, principal-deletion plan + handler (incl. phone release) |
| `backend/server/scripts/student-loginid-backfill.cjs` (**new**) | §14 migration/audit script (prepared, not executed) |
| `backend/server/tests/loginIdBackfill.test.js` (**new**) | Planner tests (7) |
| `frontend/src/features/shared/students/StudentDetailPage.jsx` | Email + LOGIN ID display, copy-email button, Device/Username removed, case-insensitive teacher guard/trade lookup |
| `frontend/src/features/shared/students/StudentsPage.jsx` | ADMIN email field in edit form + validation; edit prefill includes email |
| `frontend/src/features/shared/teachers/TeacherFormModal.jsx` | Email field in edit mode + validation/prefill |
| `frontend/src/features/shared/principals/PrincipalFormModal.jsx` | Email always visible (create + edit), validated both modes |
| `frontend/src/features/shared/principals/PrincipalsPage.jsx` | Email forwarded on edit, **Copy email**, **Delete** with typed-Login-ID confirmation modal |
| `frontend/src/services/studentService.js` | `updateStudent` forwards `email` |
| `frontend/src/services/teacherService.js` | `updateTeacher` forwards `email` |
| `frontend/tests/phoneAndTrades.test.js` | Phase 7 wiring assertions (+3 tests) |

No Firestore rules files changed (existing deny-all client profile writes already enforce the model — see §13). No `attendanceSync.js`, Functions, CSS/layout, or Live Camera/WebView code changed.

## 3. STUDENT PASSWORD CHANGES

- Policy remains singular **`student`** everywhere (verified by grep: no `passwordForAuth: "students"`, `passwordPolicy: "students"`, or frontend `'students'` password literal exists; remaining `'students'` strings are only collection/route keys).
- Consistent across all generation paths: UI single creation (frontend supplies `student`), backend bulk fallback (`resolveStudentCredentials` → `"student"`), device-sync fallback (same resolver), credential sheets (`exportTradeCredentials` → `"student"`), teacher policy remains `"teacher"`.
- **Existing accounts: exact affected count = 5 STUDENT accounts** (read-only count this phase: `users` role STUDENT = 5, Auth users total = 11, student docs = 5 — matches Phase 4 snapshot; no marker in Firestore distinguishes which policy each was created under, and passwords are unreadable by design).
- **Separate reset plan (NOT executed, requires explicit approval):** in a maintenance window, for each of the 5 STUDENT UIDs (from `users where role==STUDENT`), Admin SDK `updateUser(uid, {password: "student"})`, then verify one sign-in per account via Login ID resolution + `student`, notify students/teachers, re-export sheets. Rollback note: old passwords are unknown per account, so “rollback” can only be a second reset to the legacy value for all — i.e. the operation is effectively irreversible per-account; this is why it is approval-gated. `adminResetPassword` intentionally still refuses STUDENT targets (unchanged).

## 4. STUDENT EMAIL-GENERATION IMPLEMENTATION

- **Convention (existing, not invented):** frontend already synthesized `${ROLL}${TRADE}@lmit.edu`; backend bulk fallback used a divergent `student-{roll}@iti.edu`. Phase 7 unifies the backend fallback onto the same existing convention via new exported `generateStudentEmail(roll, tradeId)` → lower-cased sanitized `ROLL+TRADE@lmit.edu` (trade omitted when unassigned), used by `resolveStudentCredentials` (bulk/sync) with the **canonical** trade ID passed from `provisionStudent`.
- Uniqueness: roll uniqueness (pre-checked) + Auth `email-already-exists` mapping + new pre-creation `assertEmailAvailable` (Auth `getUserByEmail` when available + Firestore `users/students/teachers` email scan). Normalization: lower-case trim everywhere (frontend supplies, backend `resolveStudentCredentials`/provision lower-cases provided emails too). Auth and Firestore receive the identical `normalizedEmail` in the same provisioning batch.
- Display: creation confirmation modal already shows the backend-returned email; Student Details (§8) and profile show the stored email. Manual emails on existing accounts are untouched (generation only applies when no credentials are supplied, exactly as before).

## 5. TEACHER EMAIL-GENERATION IMPLEMENTATION

- Existing convention retained and factored into exported `generateTeacherEmail(canonicalTradeId, joiningYear)` → `trade+year@lmit.edu`, used by the backend fallback (identical output to before). Frontend synthetic generation already matched. Collision pre-check added in `provisionTeacher` (Auth + Firestore mirrors) before Auth creation; duplicate Login-ID checks unchanged. Manually supplied emails (legacy API callers) still honoured and normalized.

## 6. ADMIN EMAIL-MANAGEMENT FUNCTIONALITY

Backend (all handlers are `requireAdmin` server-side; frontend role values are never trusted):
- `updateStudent` / `updateTeacher` / `updatePrincipal` now accept `email`: validated (`normalizeEmailInput`), uniqueness-checked (`assertEmailAvailable`, excluding self), written to Firestore mirrors first, then synchronized to Firebase Auth (`changeAuthEmail` → `auth.updateUser`). If the Auth update fails (e.g. email taken between check and write), Firestore email fields are rolled back to the previous value and the phone reservation (when also changed) is rolled back by the existing catch path — **an existing email is never lost by a failed update**. Same-email submits are no-ops (no Auth call).
- Frontend: ADMIN-only edit affordances — StudentsPage edit form “Email (ADMIN only)”, TeacherFormModal edit-mode “Email (ADMIN only)”, PrincipalFormModal always-visible Email (Principals/Assign pages are ADMIN-gated). View/copy: Student Details copy button (§8); Principals list Copy email action (§7); Teachers list already shows Login email.
- PRINCIPAL/TEACHER/STUDENT: no email edit UI; their `updateOwnProfile` field matrix excludes `email` (server rejects), and `updateStudent/Teacher/Principal` reject non-ADMIN callers before any email handling (tested).

## 7. PRINCIPAL DELETION AND EMAIL MANAGEMENT

- **View/Copy/Edit email:** Email column already existed on PrincipalsPage; added **Copy email** action; edit via PrincipalFormModal (email now always visible/editable, validated). Backend `updatePrincipal` email sync per §6. Get Credential unchanged (ADMIN-only modal from Phase 2).
- **Delete (new):** `permanentDeletePrincipal` (ADMIN-only) + pure `planPrincipalPermanentDeletion`:
  - Verifies target `users` doc exists with role `PRINCIPAL` (non-principals → `not-found`, untouched).
  - Self-deletion refused (`permission-denied`); **last-principal deletion refused** (`failed-precondition` — pending holiday/addition approvals would have no decider).
  - Confirmation: typed Login ID must match the record (email fallback identifiers accepted, case-insensitive — principal Login IDs are emails).
  - Dependencies counted for audit (holiday decisions, addition decisions/creations by this principal) and **preserved** — historical decision/audit records are never deleted or rewritten; they reference the UID historically.
  - Deletes only the `users/{uid}` doc (principals have no role doc), then the Auth user (existing `removeStudentAuthUser` helper, partial-failure audit + retry semantics mirroring teacher deletion), then releases the phone reservation (owner-checked). Audit: `USER_DELETED` with `role: PRINCIPAL`, loginId, reference counts, actor.
  - Frontend: Delete button (ADMIN-only actions column) → confirmation modal identifying name/Login ID/email, requiring typed Login ID to enable the destructive button, loading + error states, list reload on success.
- PRINCIPAL role gains nothing: route remains ADMIN-only, `principal.manage` remains ADMIN-only, backend remains `requireAdmin`.

## 8. STUDENT DETAILS EMAIL DISPLAY

StudentDetailPage now shows, from the fresh backend `getStudentById` record (no client cache): **Email** (or “Not assigned” empty state, with Copy button when present), Roll number, Trade, **LOGIN ID** (or “Not assigned”), then Phone/DOB/etc. as before. The record is re-fetched on mount/navigation, so an ADMIN email change made in StudentsPage is reflected on next visit to the detail page (and the list row is reloaded after edit). Access remains role-scoped (student own only — existing guard, now case-insensitive for teachers; backend `getStudent` enforces the same server-side). No editing controls added to this page (editing lives in the ADMIN-only StudentsPage form).

## 9. LOGIN ID GENERATION AND STORAGE

- Authoritative components (verified): roll = `students.rollNumber` (unique, numeric-only enforced; collisions rejected at provision/update), trade = canonical trade doc ID. Format `${ROLL}${TRADE}@LMIT`, upper-case, persisted on both `students/{studentKey}.loginId` and `users/{uid}.loginId` at provision/assign/update time (existing behaviour, retained); `null` when unassigned.
- **Uniqueness now explicit:** new `assertLoginIdAvailable` wired into `provisionStudent` (assigned), `updateStudent` login-ID resync, and `assignStudentToTrade` pre-check. Existing valid Login IDs are preserved everywhere (no regeneration on read/refresh — generation happens only on write paths above).
- **Trade-change policy (documented, unchanged):** changing roll or trade recomputes the Login ID (student + users mirror) with a collision check; unassigning clears it to `null`; editing never unassigns. This is the pre-existing behaviour already described in the TradeDetailPage edit modal — Login IDs therefore change **only** on an ADMIN roll/trade edit, never on page load/refresh.
- Missing components handled safely: no roll → provision/update rejects; no trade → `null` Login ID (reported as unassigned, §14 script lists them); unknown trade → rejected at write (`not-found`).

## 10. REMOVED DEVICE USER ID / USERNAME UI FIELDS

StudentDetailPage: removed the “Device user ID” kv and the conditional “Username” kv; replaced by the single **LOGIN ID** kv (§8). Student list already had a Login ID column (retained). Backend/database fields `deviceUserId` and `username` are **preserved untouched** for device-sync matching and resolution (sync still matches by roll/deviceUserId server-side); only the user-facing labels were removed. `mapStudent` still carries the fields internally.

## 11. BACKEND API CHANGES

No new transport/routes; changes inside existing handlers + one new handler:

| Endpoint | Change |
|---|---|
| `updateStudent` | Accepts `email` (ADMIN-only sync + rollback); returns `email`, `loginId`; Login-ID collision check on resync |
| `updateTeacher` | Accepts `email` (same sync/rollback); returns `email` |
| `updatePrincipal` | Accepts `email` (same sync/rollback) |
| `permanentDeletePrincipal` (**new** handler, registered in dispatcher + exports) | §7 semantics; errors: `permission-denied` (self/non-admin), `not-found` (missing/non-principal), `failed-precondition` (last principal), `invalid-argument` (confirmation), `internal` (Auth partial failure) |
| `provisionStudent`/`provisionTeacher` | Email collision pre-check; unified student fallback email; Login-ID collision check (student) |
| `resolveStudentCredentials` | New `tradeId` input; fallback email via `generateStudentEmail` |
| `adminResetPassword`, `updateOwnProfile` | Unchanged (verified: reset still ADMIN-only, ≥12, TEACHER/STUDENT targets refused; profile matrix still excludes `email`) |

Every sensitive handler re-verifies Bearer auth → ACTIVE server-side role → target existence/role → authorization, and never trusts frontend role values (existing `authz.js` pattern, followed throughout).

## 12. FIREBASE AUTHENTICATION CHANGES

Local code only (no production Auth changes made): email updates call `adminAuth.updateUser(uid, {email})` after Firestore commit with rollback on failure; principal deletion calls `adminAuth.deleteUser` via the existing helper after Firestore deletion; provisioning pre-checks use `getUserByEmail` when available (guarded for test doubles) with Auth `createUser` remaining authoritative. No password changes anywhere in this phase (student passwords: code policy only, §3).

## 13. FIRESTORE SCHEMA / RULES CHANGES

- **Schema:** no new fields or collections. `email` and `loginId` already exist on `users` (+ role docs for students/teachers' email mirrors — write paths now keep them synchronized on email change). No `emailGenerationStatus` field added (generation state is fully derivable: `email` present/absent; adding a redundant field was unnecessary).
- **Rules:** **no rules file changes in this phase.** The deployed Phase 4C rules already deny all client profile writes (incl. email) on `users`/`students`/`teachers` and deny `phone_index` client access; email edits flow exclusively through the ADMIN backend handlers. Emulator rules suites re-run green (§15) against the unchanged rules file.

## 14. MIGRATION SCRIPTS PREPARED

**`backend/server/scripts/student-loginid-backfill.cjs`** (new, dry-run default):
- Pure exported planner (`planLoginIdBackfill`, `expectedLoginId`) + Admin-SDK main with the same gate pattern as the phone migration (refuses without emulator/credentials env *before* SDK load; `--apply` requires `ITI_LOGINID_MIGRATION_APPLY=1` — verified refusal this session).
- Reports per student: planned fills, already-correct, **divergent existing Login IDs (preserved, manual review)**, unresolved-owner (no `uid`), missing roll, unassigned, inconsistent-unassigned (loginId without trade), unknown trade, duplicate-candidate conflicts. Writes only the planned `loginId` fields (student + users mirror) transactionally per record with failure collection; records previous values in the report.
- Rollback: `--rollback --report=<apply-report>` (lists by default; `--execute` + env gate restores recorded previous values).
- **Not executed** against production or emulator data in this phase (planner unit tests only). Production snapshot for context (read-only counts, §3): 5 students, 2 assigned — both assigned docs already carry a Login ID from provisioning, so expected dry-run outcome is 0 fills, 2 already-correct, 3 unassigned (to be confirmed when the institute approves running it).
- Student **password** standardization intentionally has **no script** in this phase (see §3 plan; creating a mass-reset artifact without approval was judged unsafe). Phone migration script from Phase 2.2 remains as-is (apply still gated on resolving the one shared-number conflict).

## 15. TESTS EXECUTED AND ACTUAL RESULTS

| Suite | Result |
|---|---|
| Backend server full (`node --test tests/`) | **187 pass, 0 fail** (was 173; +7 Phase-7 handler/planner tests in `profilePhone`, +7 `loginIdBackfill` planner tests, credentials expectation updated) |
| Targeted: credentials + phoneMigration + profilePhone | included above (46 in the pre-full-run subset) |
| Frontend full (`npm test`) | **99 pass, 0 fail** (incl. 3 new Phase-7 wiring tests) |
| Frontend build (`npm run build`) | **success** — local `dist` asset `index-BDh8LCfk.js` (not deployed; `hosting-public`/live still serve the Phase 5 asset) |
| ESLint (all Phase-7-changed frontend files) | **clean, exit 0** |
| Functions (`npx tsc --noEmit` + Jest) | **tsc exit 0; Jest 226 passed, 18 skipped** (3 emulator suites self-skip by design) |
| Firestore emulator — `rulesClient` (seeded throwaway `demo-iti` fixtures, unchanged rules) | **exit 0** (11 tests, as Phase 4C) |
| Migration gates | both scripts refuse without env (exit 2), verified by execution |
| Production read-only counts (Admin SDK, no writes) | STUDENT users = **5** (password-affected count, §3); students 5 (5 with email, 2 assigned with loginId); Auth users total 11 — unchanged from Phase 6 baseline |

No test was claimed without execution; the one initial failure during development (stale roll-email expectation in `credentials.test.js`, and a mock-store gap for `count()`/`batch.delete` in the new handler tests) was fixed in the test harness/expectation and re-run green.

## 16. FAILED TESTS AND UNRESOLVED ISSUES

- **Failed tests:** none outstanding (see §15 note on the two harness fixes made en route).
- **Unresolved / approval-gated:**
  1. **Existing student passwords** (5 accounts): standardization to `student` requires the §3 reset plan + explicit approval. Until then, legacy accounts keep whatever policy they were created under (documented procedure in `docs/legacy-student-credentials-procedure.md`).
  2. **Phone duplicate** from Phase 4 (one number shared by ADMIN/PRINCIPAL/TEACHER seeded accounts): still unresolved; migration apply remains gated. Unaffected by this phase.
  3. **Login-ID backfill execution**: prepared (§14), not run; production snapshot suggests no fills needed, to be confirmed by an approved dry-run in the deployment window.
  4. **Functions mirror** still lacks the new handlers (email sync, principal deletion) — production uses Render exclusively; mirror parity remains a separate decision (unchanged from Phase 2).
  5. **Bootstrap-created accounts** (scripts) bypass email/phone generation flows — unchanged, documented Phase 2.

## 17. PRODUCTION DEPLOYMENT REQUIREMENTS

When approved, deploy in this order (same-release, minutes apart):
1. Commit + push this tree (single commit; exclude untracked login JSONs/xlsx/bootstrap artifacts as before).
2. Hosting **or** backend first is now safe either way for email features (new fields are additive; old backend ignores unknown `email` payload keys on updateStudent/updateTeacher — verify: old `updateStudent` destructures known fields and ignores `email`, old `updatePrincipal` ignores it too), but keep the gap minimal and in a maintenance window since `createStudent` phone/email behaviour tightens server-side. Recommended: backend (Render via push) → hosting → re-probe `/health` + endpoint 401s (incl. new `permanentDeletePrincipal`).
   - Note: `permanentDeletePrincipal` will 404 until the backend lands — do not announce the feature until both are live.
3. Rules: **no rules deploy required** (file unchanged); optionally re-verify live ruleset read-back equals repo file.
4. Run the Login-ID backfill **dry-run** in production, review counts (expect 0 fills), apply only if fills appear and are reviewed.
5. Student password reset (`student` ×5 accounts): only with separate explicit approval per §3.
6. Smoke with test accounts: admin email change on a test student (Auth + Firestore + detail page), principal copy/delete on a disposable test principal, login-ID display, duplicate-email rejection.

## 18. ROLLBACK PROCEDURE

- **Code:** revert the Phase 7 commit(s) and redeploy Render (git) + Hosting (prior `hosting-public` build). Email addresses changed via the new flows remain valid in both Auth and Firestore (they were synchronized) — rollback does not need to undo them; if an undesired email change must be undone, ADMIN re-edits it (same flow, either version once backend is reverted — old backend has no email handler, so do email corrections before reverting the backend).
- **Principal deletion:** irreversible by design (Auth user + profile deleted; audit/history preserved). Rollback = recreate the principal via Assign page with a new password (new UID — references by old UID in historical records remain as history).
- **Login-ID backfill (if ever applied):** `--rollback --report=<apply-report> --execute` with env gate restores recorded previous `loginId` values (owner-checked by construction — only recorded (doc, previous) pairs are restored).
- **Passwords:** no changes made this phase; the §3 future reset is irreversible per-account except by re-reset (see §3).

*— End of Phase 7 local implementation. Nothing deployed, no production data modified. Stopping here awaiting approval.*
