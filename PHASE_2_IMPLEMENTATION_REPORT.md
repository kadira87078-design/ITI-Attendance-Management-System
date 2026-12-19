# PHASE 2 — IMPLEMENTATION REPORT (LOCAL ONLY, NOTHING DEPLOYED)

- **Project:** ITI Attendance Management System · `iti-attendance-system-dd901`
- **Source audit:** `PHASE_1_SEVEN_ISSUES_AUDIT.md`
- **Date:** 19 December 2026
- **Constraints honoured:** No Firebase Hosting deploy, no Render deploy, no Cloud Functions deploy, no production Firestore/Auth writes, no production migration executed. The local `frontend/dist` was rebuilt for testing only (`backend/hosting-public` untouched). Live Camera code does not exist in this repo and mobile WebView/responsive behaviour was not changed beyond the pre-existing working-tree CSS already present.
- **Approved decisions implemented:** (1) ADMIN issues/resets Principal credentials from the Principals page — no new PRINCIPAL permissions. (2) Every new registration requires a valid, globally unique phone (server-enforced); existing users without one are never forced or invented values. (3) New student credentials use singular `student`. (4) No forced reset of existing student passwords. (5) Existing accounts/records preserved.

> **Starting point note:** the working tree already contained an uncommitted Phase 1–4 fix attempt (19 modified files vs HEAD `a9db359`, the same state recorded in the Phase 1 audit). Phase 2 reviewed, retained, completed and tested that work and added the missing pieces (Issue 2 in full, phone-required registrations, sync bypass, deletion release, migration script, tests). §1 distinguishes pre-existing working-tree changes from Phase 2 session edits.

---

## 1. ALL MODIFIED FILES

### 1a. Files modified in this Phase 2 session

| File | Issues |
|---|---|
| `backend/server/src/handlers.js` | 1, 3, 4 (backend half), 5, 6, 7 (12-char reset already WT; verified) |
| `backend/server/src/attendanceSync.js` | 3 (sync bypass) |
| `backend/firestore.rules` | 3, 5, 6 (explicit `phone_index` deny added Phase 2; profile-write denials pre-existing WT) |
| `backend/server/tests/profilePhone.test.js` (untracked) | 1, 3, 5, 6 tests extended |
| `backend/server/tests/sync.test.js` | 3 sync tests |
| `backend/server/tests/rulesClient.test.js` | 3 (phone_index rules test added) |
| `backend/server/scripts/phone-uniqueness-migration.cjs` (**new**) | 3 migration script (prepared, not executed) |
| `backend/server/tests/phoneMigration.test.js` (**new**) | 3 planner tests |
| `frontend/src/utils/phone.js` (**new**) | 3 client validation helper |
| `frontend/src/features/auth/services/authService.js` | 1, 2, 6 (+ display-name guard 5) |
| `frontend/src/features/shared/profile/ProfilePage.jsx` | 1 (diff-only), 6 (exact message) |
| `frontend/src/features/shared/trades/TradesPage.jsx` | 2 |
| `frontend/src/features/shared/trades/TradeDetailPage.jsx` | 2 (guard pre-existing WT CSS only; guard/stat Phase 2) |
| `frontend/src/services/tradeService.js` | 2 |
| `frontend/src/features/shared/students/StudentsPage.jsx` | 3 (phone field), 4 (already singular in WT) |
| `frontend/src/services/studentService.js` | 3 (forward phone create/update) |
| `frontend/src/features/shared/teachers/TeacherFormModal.jsx` | 3 |
| `frontend/src/services/teacherService.js` | 3 |
| `frontend/src/features/shared/principals/PrincipalFormModal.jsx` | 3 |
| `frontend/src/features/shared/principals/PrincipalsPage.jsx` | 7 (pre-existing WT, verified; + phone on edit submit) |
| `frontend/src/features/shared/assignments/AssignmentsPage.jsx` | 3 (principal create passes phone) |
| `frontend/src/features/shared/requests/RequestsPage.jsx` | 3 (addition-request phone) |
| `frontend/tests/phoneAndTrades.test.js` (**new**) | 2, 3 tests |
| `frontend/tests/profilePhase2.test.js` (untracked, pre-existing) | updated for new message/payload |
| `docs/legacy-student-credentials-procedure.md` (**new**) | 4 legacy procedure |

### 1b. Pre-existing working-tree modifications retained after review (not edited this session)

`frontend/src/components/common/DataTable.jsx`, `frontend/src/components/layout/{AppShell,Navbar,Sidebar}.jsx`, `frontend/src/styles/global.css` (responsive/mobile — left untouched per brief), `frontend/src/features/shared/holidays/HolidaysPage.jsx`, `backend/functions/tests/students.rules.test.ts`, `backend/server/tests/credentials.test.js`. These were part of the deployed frontend build / earlier local phases and pass the current test suites; no Phase 2 changes were made to them.

---

## 2. CHANGES MADE FOR EACH OF THE SEVEN ISSUES

### Issue 1 — ADMIN/PRINCIPAL home address
- Backend `updateOwnProfile` (WT, reviewed): ADMIN/PRINCIPAL `address` persisted to `users/{uid}` (≤500 chars), TEACHER mirrored to `teachers/{uid}`; success only after batch commit.
- Frontend (Phase 2): `ProfilePage.saveContact` now sends a **diff-only payload** (only changed `phone`/`address` vs loaded profile) and disables Save when unchanged — an unchanged legacy-format phone can no longer block an address-only save, and editing address can no longer clear phone. Errors surface verbatim; no success message on failure (server-confirmed only).
- Regression test added: ADMIN/PRINCIPAL address-only saves persist without touching phone.

### Issue 2 — Student trade visibility (all four audit defects)
1. **Retrieval:** student branch of `authService.readUserProfile` already resolves via backend `getStudent`; retained.
2. **`profile.trades[]`:** student branch now sets `profile.trades = profile.tradeId ? [profile.tradeId] : []` (mirrors teacher).
3. **Enrollment-count lookup:** `tradeService.getTrades` student branch no longer reads `students/{uid}` (wrong key for `studentKey` docs); uses cached profile `tradeId`, falling back to backend `getStudent`. TradesPage no longer shows a fabricated enrollment count to students ("Your assigned trade").
4. **TradeDetailPage authorization:** guard extended — TEACHER **and** STUDENT may open only their own assigned trade (`TradeDetailPage.jsx`), else the existing not-found card. For students the first KPI now shows **"Your attendance"** (own status) instead of a roster count; the table contains only their own row by construction (student branch of `attendanceService` returns own row only). TradesPage visibility scoped to own trades for students with an unassigned empty-state message. No rules change (trades catalogue is reference data; student peer data remains own-only via existing rules/backend — see audit §3.5).

### Issue 3 — Global phone uniqueness
- Canonical policy (WT, retained): trim → allowed charset → digits-only → 7–15 digits; stored as normalized `phone` + `phoneNormalized`; uniqueness via transactional `phone_index/{digits}` + cross-collection conflict scan (owner = Auth UID across `users`/`students`/`teachers`; same-person mirrors don't self-conflict).
- **New in Phase 2 — phone required for new registrations** (`requirePhoneNumber`): direct `createStudent`/`createTeacher`, `bulkImportStudents` creates (per-row invalid, batch continues), device-sync creates (per-row invalid in preview **and** apply), student-addition submission + approval provisioning, and `createPrincipal`. UI forms for students/teachers/principals/addition-requests now collect phone (required on create, optional-but-validated on edit) via a shared `frontend/src/utils/phone.js` helper; services forward it.
- **Device-sync bypass fixed:** `attendanceSync.js` update path now normalizes + reserves through the injected handlers helpers (rollback on write failure; `already-exists` → per-row `duplicate`, invalid → per-row `invalid`); sync create passes `requirePhone: true`; sync preview validates phone format and create-time presence.
- **Permanent deletion release:** `permanentDeleteStudent`/`permanentDeleteTeacher` release the `phone_index` entry (owner-checked) after successful Auth removal. Soft-delete deliberately keeps the reservation (record retained).
- **Principal phone completeness:** `provisionPrincipal` requires + reserves + stores phone; `listPrincipals`/`updatePrincipal` expose/update phone (validated, unique, rollback-safe).
- Concurrency: unchanged transactional design; existing mock concurrency test (exactly one of two simultaneous claims wins) still passes.
- Migration script prepared (§6); **not executed**.

### Issue 4 — Singular `student`
- All four audit occurrences now singular in code: `studentService` synthetic password, StudentsPage modal/text, `resolveStudentCredentials` fallback, `exportTradeCredentials` `passwordPolicy`. Remaining `'students'` strings in `frontend/src` are only collection/route keys — verified by grep.
- **No existing passwords changed** (approved). Legacy handling documented in `docs/legacy-student-credentials-procedure.md`: mixed legacy population, helpdesk check (`student` then legacy `students` once), no ad-hoc Auth edits, bulk reset only with separate approval.

### Issue 5 — Display-name editing removed for TEACHER/STUDENT
- UI: ADMIN/PRINCIPAL only (WT, live-verified in Phase 1). Phase 2 adds a client guard in `authService.updateDisplayName(name, role)` (defence-in-depth).
- Backend (WT): `updateOwnProfile` field matrix — TEACHER name → permission-denied; STUDENT everything → permission-denied.
- Rules (WT): all client profile updates denied on `users`/`students`/`teachers`; verified under emulator (§7). Existing names untouched; ADMIN-managed renames retained.

### Issue 6 — Student contact details locked, friendly message
- Exact approved message now used consistently: **"Your contact details cannot be edited directly. Please contact your administrator for assistance."** — ProfilePage read-only notice, `authService` guard, and server `STUDENT_CONTACT_MESSAGE` (single constant in `handlers.js`, exported for tests).
- Enforcement at all layers (UI read-only card incl. DOB/guardian phone; client guard; server rejects every key for STUDENT including `dateOfBirth`/`parentGuardianPhone` — explicitly tested; WT rules deny direct writes — emulator-tested). ADMIN correction path via `updateStudent` preserved.

### Issue 7 — Principal Get Credential (ADMIN-only Principals page)
- WT modal retained and verified: `principal.manage` (ADMIN-only) action column on the ADMIN-only `/principals` route; sets a new ≥12-char password via the existing audited `adminResetPassword` (WT server also ≥12; refuses TEACHER/STUDENT targets), shows Name/Login ID/Password once with copy, memory-only, cleared on close. Correct-principal binding: credential is issued for `credentialTarget.uid` from the selected row and the issued display echoes that principal's name/Login ID.
- **No PRINCIPAL-role permissions granted** (approved interpretation A). Phase 2 only added `phone` to the principal edit submit on this page.
- Frontend tests assert ADMIN-only gating, no persistence of the secret, 12-char + confirmation, clear-on-close.

---

## 3. BACKEND API CHANGES

No new endpoints/collections created. Contract changes (all on the existing Render callable-compatible transport `POST /call/:name`):

| Endpoint | Change |
|---|---|
| `updateOwnProfile` | Existed in WT (now guaranteed deployed with Phase 2); student message = exact approved text; exported helpers `requirePhoneNumber/reservePhoneNumber/releasePhoneNumber/STUDENT_CONTACT_MESSAGE` |
| `createStudent` | `requirePhone: true` — payloads without a valid phone now fail `invalid-argument` |
| `createTeacher` | `requirePhone: true` |
| `bulkImportStudents` | Created rows require phone (per-row `invalid`); upsert rows validate/reserve when phone supplied |
| `syncStudentMaster` / `previewStudentMasterSync` | Creates require phone (per-row `invalid` `Phone number is required…`); updates normalize+reserve phones, duplicate → per-row `duplicate` |
| `studentAdditionRequest` | Phone required at submission (stored normalized) |
| `approveStudentAdditionRequest` | Provisions with `requirePhone: true` (legacy requests without phone will fail approval with the clear required-phone error until re-submitted with one) |
| `createPrincipal` | Requires `phone`; reserves it; returns it |
| `updatePrincipal` | Accepts optional `phone` (validated/unique/rollback); returns `phone` |
| `listPrincipals` | Rows now include `phone` |
| `permanentDeleteStudent/Teacher` | Release `phone_index` entry after successful Auth removal |
| `exportTradeCredentials` | Student `passwordPolicy: "student"` (WT, now covered by deployed-with-Phase-2 backend) |
| `adminResetPassword` | ≥12 chars (WT) |

Frontend payloads updated in lockstep: `createStudent`/`updateStudent` forward `phone`; `createTeacher`/`updateTeacher` forward `phone`; principal create/edit forward `phone`; addition-request forwards `phone`; profile contact sends diff-only `{phone?, address?}`.

---

## 4. FIRESTORE SECURITY RULE CHANGES

Working-tree rules vs HEAD (deploy as one release with backend — see §9):
- `users`, `students`, `teachers`: all client updates denied (`allow update: if false`) — profile/contact/name writes only via trusted backend. (STUDENT direct tradeId/role edits likewise denied.)
- **`phone_index/{phoneId}` (new in Phase 2): explicit `allow read, write: if false`** — no client role can read (enumeration oracle) or write reservations.
- Everything else unchanged (trades read-any-active retained deliberately, §2 Issue 2; audit/device collections denied; no catch-all).
- Indexes: no new composite index required (`phoneNormalized ==` single-field; `phone_index` is doc-ID lookup).

---

## 5. DATABASE SCHEMA CHANGES

No new collections except the already-designed `phone_index` (docs: `{phoneNormalized, uid, updatedAt}`, doc ID = normalized digits). No fields removed/renamed. New/consistent fields now written by server flows: `users.phoneNormalized` (students/teachers/principals/admins via profile + provisioning), `students/teachers.phoneNormalized`, principal `users.phone/phoneNormalized`. `parentGuardianPhone` intentionally **not** normalized/uniqueness-checked (guardian may have multiple children) — unchanged. Existing documents are untouched until next written by a server flow or the migration (§6).

---

## 6. MIGRATION SCRIPTS PREPARED (NOT EXECUTED)

**`backend/server/scripts/phone-uniqueness-migration.cjs`** — dry-run by default; `--apply` additionally requires `ITI_PHONE_MIGRATION_APPLY=1`; refuses to start without emulator env or Admin credentials; pure exported planner (`planPhoneMigration`, unit-tested):
- Groups every non-empty phone by owner UID across `users`/`students`/`teachers` (mirrors), normalizes, and classifies: `reservations` (safe to backfill), `conflicts` (same number, 2+ owners), `divergent` (same owner, different numbers per mirror), `invalid` (un-normalizable legacy values), `missing` (no phone — listed, **never invented**).
- Apply mode: transactional `phone_index` writes that **never overwrite a foreign owner**, then idempotent `phoneNormalized` mirroring; JSON report (`--report=<path>`, default `./phone-migration-report.json`) for audit. Report contains phone numbers → treat as sensitive; do not commit it.
- Phase 2 executed **only** the planner unit tests. No production (or emulator) migration run was performed against real data. Production execution sequence is in §9.

No Auth migration: student passwords deliberately untouched (approved); see `docs/legacy-student-credentials-procedure.md`.

---

## 7. TESTS EXECUTED AND ACTUAL RESULTS

All runs below were actually executed in this Phase 2 session. Counts are from tool output.

| Suite | Result |
|---|---|
| Backend server, full default suite (`npm test` in `backend/server`) | **169 pass, 0 fail** (rulesClient suite self-skips without emulator flags) |
| Backend subset `profilePhone + phoneMigration + credentials` | **35 pass, 0 fail** (incl. new: requirePhone matrix, exact student message for all keys, address-only persistence, migration planner ×5) |
| Backend subset `sync + profilePhone + phoneMigration + credentials` | **91 pass, 0 fail** (sync now 56 incl. new phone-required create + phone-normalizing update tests) |
| Firestore rules — `rulesClient.test.js` under emulators (seeded throwaway `demo-iti` emulator fixtures; WT rules) | **11 pass, 0 fail** (incl. new PHONE INDEX deny test for admin/principal/teacher/student/unauthenticated) |
| Functions rules suites under emulators (`students/trades/batches.rules.test.ts`, `RULES_TEST_PROJECT_ID=demo-iti`) | **18 pass, 0 fail** (3 suites) |
| Functions Jest default (`npm test` in `backend/functions`) | **226 passed, 18 skipped, 0 failed** (20 suites passed; 3 emulator suites skipped by design) |
| Functions TypeScript (`npx tsc --noEmit`) | **exit 0** |
| Frontend tests (`npm test` in `frontend`) | **95 pass, 0 fail** (incl. new `phoneAndTrades.test.js` + updated `profilePhase2.test.js`) |
| Frontend build (`npm run build`) | **success** (2257 modules; local `dist` only — not deployed; pre-existing chunk-size warning only) |
| ESLint on all Phase-2-changed frontend files | **clean (exit 0)** |
| Python attendance-sync (`tests.test_student_master_sync`, `tests.test_student_master_generator`) | **22 tests OK** (unchanged Python; server contract documented in §8) |

Rules-emulator seeding note: `rulesClient.test.js` needs fixture Auth users that are not in the repo; a throwaway seed script was run **only against the local `demo-iti` emulator** (never production) for this session and is not committed.

---

## 8. REMAINING ISSUES / KNOWN LIMITATIONS

1. **Nothing is deployed.** Production still runs the skewed state from the Phase 1 audit (live frontend WT + HEAD backend + HEAD rules) until the §9 sequence is executed and approved. In particular the live `updateOwnProfile` 404 persists on handle until backend deployment.
2. **Functions mirror divergence (deliberate non-action):** `backend/functions/src` still lacks `updateOwnProfile`, phone uniqueness, principal management, credential export/reset. Production does not use it (Render transport), and Phase 2 brief forbids duplicate APIs; the mirror should be ported or formally retired at deployment time. Emulator `httpsCallable` flows for those features remain unavailable locally.
3. **Legacy student passwords** remain mixed (`student`/`students`) by approved decision; procedure in `docs/legacy-student-credentials-procedure.md`. Credential sheets print the current policy for all rows.
4. **Existing users without phones** remain phoneless until set via profile/admin flows/imports (no invention, per brief). Uniqueness applies to every non-empty number once the migration + deployment land; legacy duplicates need the §6 conflict report + manual resolution.
5. **Addition requests created before Phase 2 without a phone** will fail approval (`requirePhone`) with a clear error; re-submit with phone.
6. **Permanent-delete phone release edge:** release happens after successful Auth removal; if Auth deletion fails after Firestore deletion, a retry has no snapshot phone to release (index entry orphaned until the migration/manual cleanup). Safe direction (never frees a live account's number), documented here.
7. **Sync-create phone requirement** is a behaviour change for the Excel master flow: new-student rows without a Phone cell now return per-row `invalid` (preview shows this before apply). Existing-student updates without phone are unaffected.
8. **Bootstrap-created ADMIN/PRINCIPAL accounts** (scripts in `backend/server/scripts/bootstrap-*.cjs`, `backend/functions/bootstrap-*.cjs`) bypass phone capture — untouched; set phones via `updatePrincipal`/profile after creation if required.
9. **Netlify status** remains unverified from the repo (Phase 1 audit §1.2) — confirm before deployment so no second, stale frontend is live at another host.
10. `findPhoneConflict` still does legacy full-collection scans (≤5000/collection/reservation) — correct but costly at bulk scale; remove the scan only **after** the §6 backfill, in a follow-up change.

---

## 9. PRODUCTION DEPLOYMENT SEQUENCE (FOR APPROVAL — NOT EXECUTED)

1. **Reconcile versions:** commit this working tree (review diff first); confirm Render's deployed commit and any Netlify site; read back currently deployed Firestore rules and diff against `backend/firestore.rules`.
2. **Phone migration dry-run** on production (read-only): `node scripts/phone-uniqueness-migration.cjs --report=<secure path>` (default dry-run). Review `conflicts`/`divergent`/`invalid`/`missing` with institute staff; resolve duplicates manually (change one number via ADMIN flows after step 4, or re-run dry-run after corrections). **Do not skip people in `missing` — collect numbers operationally if the institute wants them.**
3. **Maintenance window:** announce student sign-in behaviour (legacy passwords unchanged; new policy `student`).
4. **Deploy backend (Render) from the committed tree first**, verify: `GET /health` 200; unauthenticated `POST /call/updateOwnProfile` now **401** (not 404); `exportTradeCredentials` still 401 unauthenticated.
5. **Apply phone migration** (`ITI_PHONE_MIGRATION_APPLY=1 … --apply`) — backfills `phoneNormalized` + `phone_index` for non-conflicted numbers only. Re-run dry-run to confirm zero new reservations.
6. **Deploy Firestore rules** (`firebase deploy --only firestore:rules`), then read back and diff against the committed file.
7. **Deploy frontend** (sync fresh `frontend/dist` → `backend/hosting-public`, `firebase deploy --only hosting`); verify asset hash matches the built asset.
8. **Smoke tests with approved test accounts per role:** ADMIN/PRINCIPAL address+phone save persists across reload; TEACHER contact save works, name edit absent+denied; STUDENT read-only contact card with exact message, direct writes denied; student sees only own trade, own-trade detail shows own attendance; duplicate phone rejected on create/profile/import with friendly message; ADMIN Get Credential for a test principal works and old password dies; credential sheet for a trade shows `student`.
9. Monitor Render logs + audit log creation for `updateOwnProfile`, `CREDENTIALS_EXPORTED`, `PASSWORD_RESET_ADMIN`, `STUDENT_DELETED/TEACHER_DELETED` during rollout.

---

## 10. RISKS AND ROLLBACK INSTRUCTIONS

**Risks**
- *Version-skew recurrence* (the Phase 1 headline): deploying any single layer (hosting/backend/rules) alone re-creates mismatches — e.g. new rules without the backend locks profile writes entirely; new backend without rules leaves direct-write bypasses. §9 ordering is mandatory.
- *Phone-required breakage:* bulk/sync rows and legacy addition requests without phones will fail per-row/per-request (by design, with clear messages). Mitigate by pre-announcing the Phone column requirement to sync operators and checking the dry-run `missing` list.
- *Migration conflicts:* pre-existing duplicate numbers block reservation for those owners (both skipped) until manually resolved; during the window the legacy scan in `findPhoneConflict` still prevents *new* duplicates.
- *Credential sheets vs legacy passwords:* sheets print `student` for everyone post-deploy; legacy bulk-created students need the documented `students` first-try procedure (`docs/legacy-student-credentials-procedure.md`).
- *Performance:* legacy-scan cost per phone write until backfill + scan removal (§8.10); watch bulk-import durations in rollout.
- *Privacy:* migration report + `phone_index` doc IDs contain phone numbers; restrict access, never commit the report.

**Rollback (per layer, in reverse deployment order)**
1. **Frontend:** redeploy previous `hosting-public` build (`firebase deploy --only hosting` with the prior assets) — restores prior UI behaviour; backend/rules remain compatible with the old frontend for reads, and old profile **direct writes will fail once WT rules are live** — if full rollback is required, roll back rules next (step 2) before/within the same window.
2. **Firestore rules:** `firebase deploy --only firestore:rules` from the previous committed rules file (HEAD version in git history: restore `backend/firestore.rules` from `a9db359` in a scratch checkout and deploy only rules). Note: this re-opens direct owner profile writes — only as part of a full rollback.
3. **Backend (Render):** redeploy previous commit from the Render dashboard/Git revert; verify `/health` and the `updateOwnProfile` probe. `phone_index` reservations/`phoneNormalized` fields written meanwhile are harmless to the old backend (ignored fields/docs).
4. **Phone migration:** no destructive rollback needed — it only adds `phoneNormalized` fields and `phone_index` docs; to undo, delete `phone_index` collection docs created by the run (identify via report timestamps) in a maintenance window. Raw `phone` values were never rewritten by the migration.
5. **Auth passwords:** Phase 2 changed none; rollback never needs password restoration. (If a future approved reset is rolled back, affected users must be re-reset — passwords cannot be unread.)

After any rollback, re-run the §9.8 smoke checks and confirm the unauthenticated probes return the expected codes for the restored versions.

*— End of Phase 2 local implementation. Nothing deployed. Stopping here per brief, awaiting approval.*
