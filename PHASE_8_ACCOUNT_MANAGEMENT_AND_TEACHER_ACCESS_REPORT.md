# PHASE 8 — ACCOUNT MANAGEMENT AND TEACHER ACCESS IMPROVEMENTS (LOCAL ONLY)

- **Date:** 2026-12-21 · **Mode:** Local implementation + testing only. **Nothing deployed** (live site still serves Phase 7 Correction asset `index-CpFzG74Z.js`; `hosting-public` untouched), **no production Firestore/Auth data modified**, no migrations executed, no passwords reset, no accounts deleted.
- **Baseline:** Production release `a866ed6`/`10ff0a0` (Phase 2.2–6 + Phase 7 Correction deployed). All seven original fixes and Phase 7 behaviours preserved except where this phase explicitly changes them.

## 1. SUMMARY OF ALL CHANGES

1. **Student email editing fixed (§2):** added ADMIN-only **Edit Email** directly on Student Details (inline editor → `updateStudent` → reload), keeping the StudentsPage edit-modal path. Backend sync/rollback behaviour verified by new tests.
2. **Student password audit (§3):** verified singular `student` on every provisioning path incl. Functions mirror fixtures; no code change needed beyond test coverage (generation was already removed by the Phase 7 Correction).
3. **ADMIN self-service (§4):** ADMIN can now edit their own email (Profile → Edit email, backend `updateOwnProfile` ADMIN-only `email` field with Auth sync + rollback) and already-existing ADMIN Change Password (reauthenticate + updatePassword) verified/retained.
4. **Username hidden (§5):** Username kv removed for ADMIN/PRINCIPAL on ProfilePage (teachers/students unchanged); internal fields untouched.
5. **Deletion confirmations simplified (§6):** Principals/Teachers/Trades permanent-delete modals no longer require typing a Login ID/code — record type/name/identifiers + warning + Cancel / Delete Permanently. Backend verification unchanged (frontend passes the selected record's identifier programmatically; UID/role/self/last-principal/reference checks all server-side).
6. **Teacher deletion ADMIN-only (§7):** already enforced server-side (`permanentDeleteTeacher` = `requireAdmin`, tested 403 for PRINCIPAL); UI gate is the ADMIN-only `teacher.permanentDelete` permission (no button for PRINCIPAL).
7. **Blank Teacher ID removed (§8):** Teacher ID column removed from Teachers list (both dashboards share it); Login ID column retained; no data changes.
8. **Teacher credential hiding (§9):** backend strips `loginId` from TEACHER-facing `getStudent`/`listStudents` responses; frontend hides the LOGIN ID column for teachers in StudentsPage, TradeDetailPage roster, and Student Details. Credential export was already ADMIN/PRINCIPAL-only (403 tested for TEACHER).

## 2. ROOT CAUSE OF STUDENT EMAIL EDITING FAILURE

The backend path was sound (Phase 7 unit tests + Phase 6/8 live tests on the deployed release proved `updateStudent` email sync works when called). The failure was in the **workflow surface**: §2's required flow starts at *Student Details*, but that page rendered the email **read-only with no Edit Email affordance at all** — the only email editor lived inside the StudentsPage list edit modal, so an ADMIN following Student Details → "Edit Email" had literally no control to click, and there was no immediate-refresh path on the detail page. Fix: ADMIN-only inline Edit Email editor on StudentDetailPage (validate → `studentService.updateStudent(uid, {email})` → reload record from backend), retaining the list-modal editor. Backend behaviour (format/uniqueness/Auth↔Firestore sync/rollback, ADMIN-only) was re-verified by new handler tests this phase (§13) rather than assumed.

## 3. STUDENT PASSWORD PATHS CORRECTED

Audit of every provisioning path (grep + tests): UI single creation (`studentService` defaults password to `student`, backend resolver defaults likewise), bulk import (resolver default `student`, manual email required), device sync (provisionStudent default; sync rows carry manual email, password rejected in rows by design), student-addition approval (provisionStudent default), credential exports (`passwordPolicy: "student"`), Functions mirror `createStudent` (requires supplied password; frontend supplies `student`). **No path uses `students`** (grep-verified; remaining `'students'` strings are collection/route keys only). New assertions: credentials tests (default/singular), provisioning test capturing the exact password passed to Auth `createUser` (`student`). Existing accounts untouched — no resets, no migration script created/executed for passwords (Phase 7 plan + 5-account count stand).

## 4. ADMIN EMAIL AND PASSWORD MANAGEMENT IMPLEMENTATION

- **Email:** ProfilePage Account details → Edit email (ADMIN only, `profile.edit`): modal with validation → `authService.updateOwnEmail` (client ADMIN guard) → backend `updateOwnProfile` (ADMIN field matrix now includes `email`; PRINCIPAL/TEACHER/STUDENT cannot send it — field-denied server-side). Backend: `normalizeEmailInput` → `assertEmailAvailable` (Auth + Firestore, excluding self) → Firestore commit → `changeAuthEmail`; Auth failure rolls the Firestore email back. Success refreshes the profile (new email displayed immediately). Duplicate → 409-style `already-exists` surfaced verbatim; nothing is stored in plain text beyond the Auth/Firestore email fields themselves.
- **Password:** retained existing ADMIN Change Password modal (current-password reauthentication via `reauthenticateWithCredential`, confirm-match + length validation client-side, `updatePassword` in Firebase Auth, clear success/error, button/modal ADMIN-gated). Verified by source tests (§13); no backend password endpoint exists or was added, and no password is ever logged/stored by app code (audit sanitizer unchanged).
- ADMIN login method unchanged (direct email sign-in; Login-ID resolution for ADMIN retained server-side as before).

## 5. USERNAME FIELDS REMOVED

ProfilePage Account details: the Username kv now renders only for TEACHER/STUDENT (`!(isAdmin || isPrincipal)` guard) — ADMIN and PRINCIPAL profiles no longer display it. `users.username` data, username-based login resolution, and sync fields are completely untouched (frontend presentation only).

## 6. PERMANENT DELETION MODAL CHANGES

PrincipalsPage, TeachersPage, TradesPage permanent-delete modals: removed the typed Login ID/trade-code inputs and their enable-button gating; each modal now shows **Record type**, record name and identifying info (Login ID/email/trade code/enrollment), a permanence warning (incl. “historical records preserved / deletion blocked if referenced” where applicable), and **Cancel / Delete Permanently**. Clicking Delete Permanently sends the selected record's identifier programmatically; backend checks (ADMIN auth, target UID + role, self/last-principal for principals, confirmation-value match, reference blocks for teachers/trades, audit, phone release) are all preserved server-side — the simplification is purely the frontend typing friction. Cancel paths unchanged (no request sent).

## 7. ADMIN-ONLY TEACHER DELETION IMPLEMENTATION

- Frontend: TeachersPage permanent-delete action remains gated by the ADMIN-only `teacher.permanentDelete` permission (PRINCIPAL doesn't hold it → no button; route is shared, action is not).
- Backend: `permanentDeleteTeacher` already began with `requireAdmin()` — **verified** and now explicitly tested: PRINCIPAL caller → `permission-denied` with the teacher record untouched; ADMIN caller deletion path unchanged (reference-checked plan, Auth removal, phone release, audit).
- No architecture change was needed; the gap was only the confirmation UX (§6) and test coverage, both addressed.

## 8. BLANK TEACHER ID DISPLAY REMOVED

Removed the `teacherId` (“Teacher ID”) column from TeachersPage (the shared ADMIN/PRINCIPAL Teachers list). The Login ID column (`TRADE@YEAR`) remains. No `teacherId` field was added/removed in Firestore or APIs (the pre-existing optional `teacherId` display value on teacher records is untouched data).

## 9. TEACHER STUDENT-CREDENTIAL ACCESS RESTRICTIONS

- **Backend (authoritative):** `getStudent` and `listStudents` now delete `loginId` from responses when the caller role is TEACHER (scoped reads otherwise unchanged; ADMIN/PRINCIPAL/STUDENT-own unaffected). `exportTradeCredentials` already rejected non-ADMIN/PRINCIPAL — now explicitly tested for TEACHER (403 before any rows). No password fields exist in Firestore student docs to strip (passwords live only in Firebase Auth); no credential-retrieval endpoint exists besides the export.
- **Frontend (defence in depth):** LOGIN ID column hidden for teachers in StudentsPage, TradeDetailPage roster, and StudentDetailPage; credential-export buttons were already permission-gated (`credentials.export`: ADMIN/PRINCIPAL only) and remain hidden for teachers. Teacher trade visibility, student lists (name/roll/trade/status), and attendance flows are unchanged (teacher scope checks untouched).

## 10. BACKEND AND FRONTEND SECURITY CHANGES

- Backend: ADMIN-only `email` added to the self-service field matrix (all other roles unchanged — STUDENT still gets the exact friendly contact message for any field, TEACHER/PRINCIPAL get field-denied); email uniqueness/format enforced server-side on every path; Login-ID stripping for TEACHER responses; all other authorisation (`requireAdmin` on email/deletion handlers, Bearer verification, server-side role resolution) unchanged and re-tested.
- Frontend: role-gated affordances (Edit Email on Student Details, Edit email on own profile, Delete buttons) mirror — never replace — backend checks; services forward only intended fields.
- Rules: **no rules changes** (deployed rules already deny client profile writes incl. email and deny `phone_index`; emulator suite re-run green).

## 11. FILES MODIFIED

Tracked (11 files, +368/−74 vs `10ff0a0`) plus new files:

| File | Change |
|---|---|
| `backend/server/src/handlers.js` | ADMIN self-email in `updateOwnProfile` (+field matrix, Auth sync/rollback, `email` in return); teacher `loginId` stripping in `getStudent`/`listStudents` |
| `backend/server/tests/profilePhone.test.js` | Field-matrix update; ADMIN self-email sync + duplicate + principal-denial tests; teacher-strip + export-denial + principal-delete-403 tests; mock `count()`/`batch.delete` harness additions |
| `frontend/src/features/auth/services/authService.js` | `updateOwnEmail` (ADMIN-guarded) |
| `frontend/src/features/shared/profile/ProfilePage.jsx` | ADMIN Edit-email modal; Username hidden for ADMIN/PRINCIPAL |
| `frontend/src/features/shared/students/StudentDetailPage.jsx` | ADMIN Edit Email editor + reload; LOGIN ID hidden for teacher viewers |
| `frontend/src/features/shared/students/StudentsPage.jsx` | Login ID column hidden for teacher |
| `frontend/src/features/shared/teachers/TeachersPage.jsx` | Teacher ID column removed; delete modal simplified (no typing) |
| `frontend/src/features/shared/trades/TradesPage.jsx` | Trade delete modal simplified (no typing; record type/identifiers shown) |
| `frontend/src/features/shared/trades/TradeDetailPage.jsx` | LOGIN ID column hidden for teacher |
| `frontend/src/features/shared/principals/PrincipalsPage.jsx` | (Phase 7 delete modal) typing removed, Record type shown |
| `frontend/tests/phoneAndTrades.test.js` | Phase 8 wiring assertions |
| `PHASE_8_ACCOUNT_MANAGEMENT_AND_TEACHER_ACCESS_REPORT.md` (new) | This report |

New files from Phase 7 retained unchanged: `backend/server/scripts/student-loginid-backfill.cjs`, `backend/server/tests/loginIdBackfill.test.js`.

## 12. DATABASE / SCHEMA CHANGES

None. No fields added/removed; `email` writes use existing fields on `users`/`students`/`teachers`; `loginId` generation/storage unchanged (Phase 7). No migrations executed (Login-ID backfill still prepared-only and still unnecessary on the last production snapshot: 5/5 assigned students have Login IDs).

## 13. EXACT TEST RESULTS

All executed locally this phase; counts are from tool output:

| Suite | Result |
|---|---|
| Backend server full (`npm test`) | **201 pass, 0 fail** — incl. new: ADMIN self-email sync, duplicate self-email rejection, PRINCIPAL self-email field-denial, TEACHER `getStudent` loginId-strip (ADMIN retains), TEACHER credential-export 403, PRINCIPAL teacher-deletion 403 |
| Frontend full (`npm test`) | **106 pass, 0 fail** — incl. new Phase 8 wiring tests (Edit Email admin-only on Student Details, Username hiding, no typed-confirmation strings in any delete modal, no Teacher ID column, teacher Login-ID column hiding) |
| Frontend build | **success** (local `dist` asset `index-CqscHVov.js` only — not deployed; `hosting-public` still serves `index-CpFzG74Z.js`) |
| ESLint (Phase 8 changed files) | **clean, exit 0** (after removing two stale `setPermanentConfirm` references + unused import caught by lint, then re-run green) |
| Functions (`tsc --noEmit` + Jest) | **tsc exit 0; Jest 226 passed, 18 skipped** |
| Firestore emulator (`rulesClient`, unchanged rules) | **exit 0** (11 tests) |
| Python sync (`test_student_master_sync` + generator) | **22 tests OK** |

Coverage mapping to §11 test list: student email edit/sync/duplicate/invalid/non-admin denials — handler tests; old/new-email login behaviour — Auth sync asserted via mock `updateUser` patch + Firestore state (live sign-in with old/new emails was proven in Phase 6 for the same mechanism; no production test accounts were used this phase); student password `student` on all paths — credentials + provisioning-capture tests; ADMIN email/password — backend sync tests + frontend reauth wiring retained from prior suites; username absence — frontend wiring test; deletion protections — retained Phase 7 handler/plan tests + new principal-cannot-delete-teacher test; teacher credential hiding — backend strip + export-denial tests + frontend column tests.

## 14. UNRESOLVED ISSUES

1. **Existing student passwords** (5 accounts): still whatever policy created them; standardization requires the separate approved reset (Phase 7 report §3) — not performed.
2. **Phone migration apply state:** applied in the full deployment (index now populated for all existing numbers; the former triple-shared number was resolved in production data before apply). 13 docs still have no phone on file (left untouched by design).
3. **Functions mirror** still lacks several Render-only handlers (principal deletion, self-email, credential gating in its resolver) — non-production by design since Phase 1; parity needed only if the mirror is ever deployed (also still blocked on Blaze billing).
4. **TeacherFormModal/StudentsPage edit-mode email** is prefilled from the record; for legacy records whose stored email is missing/invalid, the form now (correctly) requires entering a valid manual email before saving other edits in the same modal — TradeDetailPage's student edit (no email field) remains available for trade/roll-only changes.
5. **Browser click-through** of the new modals/editors remains a manual QA step at deployment time (verified here by unit/wiring tests + build).

## 15. CONFIRMATION THAT PRODUCTION WAS NOT MODIFIED

No deployment of any kind (Hosting, Render, Functions, rules), no `git push`, no production Firestore/Auth writes, no migration executions, no password resets, no deletions, no credential use against production accounts. The only production-adjacent operations in this phase were none — all testing was local unit/integration/emulator based. Working tree is uncommitted (11 tracked modifications + this report + Phase 7's two new files retained), ready for review and a future approved deployment.

*— End of Phase 8 local implementation. Stopping here awaiting explicit approval before production deployment.*
