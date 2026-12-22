# Phase 8 — Architecture Consolidation & Implementation Report

## 1. Confirmed project path
`C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project` (backend: `backend/server/` authoritative; frontend: `frontend/`). Git working tree preserved; pre-existing Phase 1–7 changes untouched except files listed in §8.

## 2. Backend consolidation results (IMPLEMENTED)
- `backend/server/` (Express, `server.js` callable-style dispatch on `PORT||8081`) is confirmed as the single authoritative backend. All Phase 1–6 migrations live there; frontend (`VITE_BACKEND_API_URL` / callable transport) depends only on it.
- Reference search (`backend/functions`, `firebase.json`, `.firebaserc`, package scripts, docs, reports): no CI workflows exist (`.github/workflows` absent); `.firebaserc` (`backend/.firebaserc`) only maps project IDs; deployment references to the legacy backend are confined to `backend/firebase.json` (removed, §3), `backend/functions/package.json` `deploy` script (now inert — no functions config), and historical reports/docs.
- **Architectural gap (reported, not bridged):** the Express server is *not* Firebase-Functions-compatible as-is (no `firebase-functions` entry point, no Gen2 exports). Hosting it on Firebase Functions would require wrapping `server.js` export in an `onRequest` handler and a separate codebase config — **not done** (would be redirecting deployment to an unverified backend). Production transport remains the standalone Express service.

## 3. Legacy Functions disposition & deployment safety (IMPLEMENTED, files preserved)
- `backend/functions/` tree (58 TS files + tests) **preserved on disk**, not deleted.
- Removed the `functions` block from `backend/firebase.json` — `firebase deploy` can no longer accidentally deploy the divergent legacy codebase (which targets `users`/lowercase collections). Emulator/firestore/storage/hosting config untouched.
- `backend/functions/bootstrap-principal.cjs` (production-targeted, hardcoded UID/email, legacy `users` write) now **throws immediately on load** with a pointer to the server script. Verified: running it fails before any Firebase init.
- No active frontend/backend workflow depends on `backend/functions` (verified by reference search: only comments/docs/historical reports).

## 4. Profile fixes (IMPLEMENTED)
- **Bug fixed:** `updateStudent` (`backend/server/src/handlers.js` ~L5977) wrote `status` (and `usersSync.status`) without maintaining approved `isActive`. Now writes `updateData.isActive` + `usersSync.isActive` (`status === "ACTIVE"`), matching `provisionStudent` update-object path, `updateTeacher`, and `updatePrincipal` (verified equivalent paths already maintain `isActive`; `applyAccountStatus`/soft-deletes already write `isActive` only).
- Legacy fields (`status` etc.) intentionally **retained** where workflows depend on them (§6).
- Regression tests added (`profilePhone.test.js`): INACTIVE→`isActive:false` and ACTIVE→`isActive:true` for Students, plus Teachers/Principals equivalents — all pass.

## 5. Admin provisioning (IMPLEMENTED as hardened operator script; not executed)
Existing `backend/server/scripts/bootstrap-admin.cjs` was already well-guarded (one-time, env-supplied credentials, refuse-if-any-admin, promote-mode restricted to one email, claims rollback) but wrote legacy `users/{uid}` (`role/status/uid`). Updated to approved schema:
- Existing-admin check now queries `admins` collection.
- Create/promote modes write, via a single Firestore batch: `admins/{uid}` (`name, loginId=email, email, phone:"", isActive:true, createdAt, updatedAt`) + `login_id_registry/{email}` (`role:"ADMIN", accountUid, createdAt`); Auth custom claim set first with rollback on failure (existing behaviour preserved); duplicate bootstrap refused (admins doc / existing account checks retained).
- No public/self-service endpoint created; no credentials invented; password only via operator env var (create mode) and never printed.
- `bootstrap-principal.cjs` (server) updated identically: `Principals/{uid}` approved fields incl. `mustChangePassword:true` + registry entry, atomic batch.
- **Not executed** against any project in this phase (no production access; emulator run of bootstrap is a Phase 9 recommendation).

## 6. Legacy field & collection findings (no removals made)
Fields audited — all still load-bearing, none removed: `status` (legacy readers/frontend mapping), `username` (login resolution fallback), `batchId` (validation/scoping), `phoneNormalized` (conflict scans), `deviceUserId` (machine matching), `joiningYear` (Login ID derivation), `address` (self-profile UI). Safe cleanup requires reader migration first (future phase, per-field).
Collections preserved untouched: `teacher_assignments` (teacher scope authorization), `batches` (validation), `phone_index` (phone uniqueness), `device_registrations`, `device_sessions`, `student_addition_requests`, `attendance_permission_requests`, `holiday_requests` (approval workflow → creates `Holidays`). None silently conflict: all remain backend-only (Admin SDK) with rules denying client access by default (no match blocks).

## 7. Attendance ID consistency (VERIFIED, unchanged)
All writers use `{FirebaseAuthUID}_{YYYY-MM-DD}` (`attendanceSync.js attendanceDocId` L95 + callers; `handlers.js attendanceDocId` L728 + manual/RFID/machine callers). Readers query by `studentId` field; frontend subscription keyed by Auth UID. Roll-number changes cannot orphan history (doc ID independent of roll). No documents renamed/copied/backfilled/deleted. No roll-based IDs introduced.

## 8. Files changed (Phase 8)
- `backend/server/src/handlers.js` — `updateStudent` `isActive` maintenance
- `backend/server/scripts/bootstrap-admin.cjs` — approved-schema writes + registry, batch atomicity
- `backend/server/scripts/bootstrap-principal.cjs` — approved-schema writes + registry, batch atomicity
- `backend/functions/bootstrap-principal.cjs` — retired guard (throws on load)
- `backend/firebase.json` — removed legacy `functions` deploy block
- `backend/server/tests/profilePhone.test.js` — 4 new isActive-transition regression tests
- `PHASE_8_IMPLEMENTATION_REPORT.md` — this report

## 9. Test results
- Backend full suite: **199 pass / 0 fail** (includes 4 new regression tests; sync suite 56/56 within it)
- Frontend tests: **101 pass / 0 fail**; production build: **succeeds** (~24s, chunk-size warning only)
- Syntax checks: `node --check` pass on all modified JS/CJS files
- Retired-script guard verified by execution (immediate throw, no Firebase init)
- Emulator integration: not re-run this phase (Phase 6 rules suite remains the evidence); bootstrap scripts not executed

## 10. Remaining risks & Phase 9 recommendations
- **Proposed (not implemented):** per-field legacy-profile cleanup with reader migration + tests; emulator end-to-end run of both bootstrap scripts (demo project) before any production use; Functions-emulator callable suite only if/when a Functions codebase is deliberately revived (currently none — Express is canonical); formal removal decision for `backend/functions` tree (files preserved per instructions).
- **Blocked:** none for Phase 8 scope. Production admin/principal bootstrap execution requires operator credentials and an approved maintenance window — intentionally not performed.
- Residual risks unchanged from Phase 7: excluded-but-active collections need one-workflow-at-a-time migration decisions; sync superset-update can overwrite status-only manual attendance (approved schema has no source marker).

**Confirmation:** No deployment, no production Firestore/Auth access or modification, no legacy files deleted, no credentials exposed.
