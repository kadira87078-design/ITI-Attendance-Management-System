# PHASE 7 CORRECTION — MANUAL EMAIL ENTRY AND LOGIN ID AUTHENTICATION (LOCAL ONLY)

- **Date:** 2026-12-21 · **Mode:** Local implementation only. **Nothing deployed** (Hosting still serves the Phase 5 asset `index-CIl1C_jE.js`; `hosting-public` untouched), **no production Firestore/Auth data modified** (one read-only aggregate count was taken for §3), no migration executed, no passwords reset, no accounts deleted.
- **Supersedes:** the automatic-email parts of `PHASE_7_STUDENT_TEACHER_CREDENTIALS_AND_LOGIN_ID_REPORT.md`. Everything else from Phase 7 (ADMIN-only email editing, principal deletion, Student Details Email/LOGIN ID, Login-ID persistence/uniqueness) is retained.

---

## 1. FILES CHANGED

Tracked modifications (20 files, +1049/−150 vs HEAD of the Phase 7 work) plus 2 new files:

| File | Change |
|---|---|
| `backend/server/src/handlers.js` | Manual-email credential resolution (student + teacher provisioning), email collision pre-checks, `resolveUsername` role-gated Login-ID resolution, addition-request manual email + approval wiring (email flows below were Phase 7, retained) |
| `backend/server/src/attendanceSync.js` | Sync-create requires manual email per row (preview + apply) |
| `backend/functions/src/teachers/createTeacher.ts` | Mirror parity: manual email required, never generated |
| `backend/functions/src/students/studentAdditionRequest.ts` | Mirror parity: manual email required, never generated |
| `backend/functions/tests/{teachers,accountProvisioning}.test.ts` | Fixtures supply manual emails; expectations updated |
| `backend/server/tests/{credentials,profilePhone,sync}.test.js` | Manual-email, resolveUsername-role-matrix, sync-email tests |
| `frontend/src/services/studentService.js` | `createStudent` no longer synthesizes email (manual required, throws client-side if blank); password defaults to `student` policy |
| `frontend/src/services/teacherService.js` | `createTeacher` no longer synthesizes email (manual required); password defaults to `teacher` policy |
| `frontend/src/features/shared/students/StudentsPage.jsx` | Email field on create (`Email *`) and edit (ADMIN only), required/format validation |
| `frontend/src/features/shared/teachers/TeacherFormModal.jsx` | Email field always visible (create `Email *`, edit `ADMIN only`), required/format validation |
| `frontend/src/features/shared/requests/RequestsPage.jsx` | Addition-request Email * field + validation |
| `frontend/src/features/auth/pages/Login.jsx` | Email-shaped input signs in directly; non-email identifiers (Login IDs/usernames) resolve via backend |
| `frontend/tests/phoneAndTrades.test.js` | Correction wiring assertions (manual email fields, Login resolution) |
| `attendance-sync/student_master_sync.py` | Optional `Email` column forwarded to the backend payload when present |
| `backend/server/scripts/student-loginid-backfill.cjs` (**new**, Phase 7) | Login-ID audit/backfill, dry-run default — retained, not executed |

Unchanged: Firestore rules (no rules change needed — client profile writes were already denied), `updateOwnProfile` (email is not, and never was, in its allowed field matrix), Principal creation flow (already manual-email), device-sync identifiers, all Phase 2–6 production fixes.

## 2. AUTOMATIC EMAIL-GENERATION LOGIC REMOVED

Removed from every account-creation path in the production (Render) backend and frontend, and mirrored in Functions:

- **Student direct creation:** frontend synthetic `${ROLL}${TRADE}@lmit.edu` deleted (`studentService.createStudent` now throws client-side when email is blank and always sends the manually entered address); backend `generateStudentEmail` deleted.
- **Student bulk import:** `resolveStudentCredentials` fallback generation deleted; a missing/invalid email now fails that row (`invalid-argument`, per-row in bulk import) with “A valid email address is required. Enter the student's email address.”
- **Device sync:** `resolveStudentMasterRow` rejects new-student rows without email in preview **and** apply; the Python client forwards an `Email` column when the sheet provides one. No email is ever synthesized from roll/trade at any layer.
- **Teacher provisioning:** frontend synthetic `trade+year@lmit.edu` and backend `generateTeacherEmail` fallback both deleted (server + Functions mirror).
- **Student addition requests:** generated `student-{roll}@iti.edu` request email deleted (server + mirror); approval now provisions with the manually submitted email.
- Verified by grep: no `@lmit.edu`/`@iti.edu` generation remains in `frontend/src` or `backend/server/src` (only explanatory comments/examples in Login placeholders). Bootstrap scripts (operator-run, explicit literal emails) were not touched and are not app generation paths.

Passwords unchanged by this correction: supplied passwords are validated as before; absent passwords still default to the existing fixed policies (`student` for students incl. bulk/sync rows carrying a manual email, `teacher` for teachers). No existing password was reset or altered.

## 3. MANUAL EMAIL-ENTRY IMPLEMENTATION

- **STUDENT create:** StudentsPage create form has a required Email field (format-validated client-side); `studentService` requires it; backend `provisionStudent` → `resolveStudentCredentials` requires it, normalizes (trim/lowercase), pre-checks uniqueness (Auth + Firestore mirrors via `assertEmailAvailable`), then creates Auth + Firestore with the identical address. Edit: ADMIN-only Email field on the same form, synced Auth↔Firestore with rollback (Phase 7 mechanism retained — Firestore first, Auth second, Firestore rollback on Auth failure, phone rollback preserved).
- **TEACHER create:** TeacherFormModal Email * field; `teacherService` requires it; backend `provisionTeacher` requires `normalizeEmailInput(email)` before any Auth creation (duplicate/invalid → `already-exists`/`invalid-argument`, nothing created). Edit: ADMIN-only email field with the same sync/rollback.
- **PRINCIPAL create/edit:** already manual — retained and re-verified (PrincipalFormModal always shows Email, required + format-validated in both modes; backend `provisionPrincipal` validates and stores the identical normalized email in Auth + `users` doc; `updatePrincipal` email sync from Phase 7 retained).
- **Student addition requests:** new required Email * field in the teacher submission form; backend submission requires a valid manual email (stored normalized on the request); PRINCIPAL approval provisions with that exact email (wired in `approveStudentAdditionRequest`). Legacy pending requests without an email will fail approval with the clear required-email error.
- **Bulk import API:** rows must carry `email` (format-validated by existing row checks + resolver); missing email fails only that row.

## 4. LOGIN ID AUTHENTICATION IMPLEMENTATION

Trust model: the Login ID is resolved to the real Auth email **only** by the trusted backend (`resolveUsername`, public endpoint returning `{email}` and nothing else — no UID, role, token, or password data). The frontend then signs in with Firebase Auth using the resolved email + the user's password. The Login ID is never passed to Firebase Auth as an email.

Backend (`resolveUsername`, rewritten):
- **Email-shaped input** (dot-TLD, e.g. any manually entered address): returned as-is (lowercased) with no DB lookup — this is the unchanged ADMIN and PRINCIPAL path, and one of the two STUDENT/TEACHER paths. No existence signal is added beyond today's behaviour.
- **Login-ID-shaped input** (`ROLL+TRADE@LMIT`, `TRADE@YEAR`, or any non-email `@` input): looked up by stored `loginId` (upper-cased). Resolved **only** for `STUDENT`, `TEACHER`, and `ADMIN` (admin behaviour unchanged) with an existing email and ACTIVE status; **PRINCIPAL is refused** with the generic anti-enumeration error (principals sign in by email only — a stale principal loginId, which equals a former email, therefore can never be used to reach the account; email-shaped stale addresses pass through unmapped and simply fail Firebase password auth against the current email).
- **Username input** (no `@`): unchanged legacy resolution.
- Unknown/inactive/mismatched identifiers all return the same generic `unauthenticated: Invalid username or password.`

Frontend (`Login.jsx`): genuine emails (dot-TLD) sign in directly; everything else (Login IDs, usernames) goes through `resolveUsername` (with existing retry-on-unavailable behaviour). Labels updated to “Email, Login ID or username”. ADMIN login method is byte-for-byte the previous direct-email path.

Login ID generation/storage is unchanged from Phase 7 (persistent `ROLL+TRADE@LMIT` on student + users docs, uniqueness enforced at provision/update/assign, recomputed only on ADMIN roll/trade edits, never on page load). Student Details displays Email + LOGIN ID with Device User ID/Username labels removed (Phase 7, retained); `deviceUserId` still exists internally for sync.

## 5. ADMIN PERMISSIONS AND RESTRICTIONS

| Capability | ADMIN | PRINCIPAL | TEACHER | STUDENT |
|---|---|---|---|---|
| Create student/teacher/principal (manual email) | ✓ | ✗ (backend `requireAdmin`) | ✗ | ✗ |
| View/copy emails (own scope) | ✓ | ✓ (existing read scopes) | scoped reads | own only |
| Edit any email (student/teacher/principal) | ✓ backend-synced | ✗ (`requireAdmin` + field matrix) | ✗ | ✗ |
| Delete principal | ✓ (Phase 7 safeguards) | ✗ | ✗ | ✗ |
| Get Credential (principal reset) | ✓ | ✗ | ✗ | ✗ |
| Sign in by Login ID | ✓ (unchanged) | ✗ backend-refused (email only) | ✓ | ✓ |

Enforcement is server-side on every sensitive handler (Bearer token → ACTIVE role from claims/users doc → target verification); frontend hiding is never the control. `updateOwnProfile` still excludes `email` for every role (tested for student in Phase 6 live tests; matrix unit-tested here).

## 6. TESTS EXECUTED AND EXACT RESULTS

| Suite | Result |
|---|---|
| Backend server full (`npm test`) | **196 pass, 0 fail** — incl. new: manual-email provisioning for student/teacher/principal (Auth params + Firestore email asserted identical), missing-email rejections (student provision + principal), duplicate-email rejection, resolveUsername matrix (student/teacher Login ID, principal Login-ID refusal + email pass-through, admin unchanged, unknown generic), Phase 7 email-sync/deletion tests retained |
| Backend targeted (credentials + sync + phone/profile) | green within the full run |
| Frontend full (`npm test`) | **101 pass, 0 fail** (incl. manual-email field + Login resolution wiring assertions) |
| Frontend build | **success** — local `dist` asset `index-CpFzG74Z.js` only; `hosting-public` and live site untouched (still Phase 5 asset, verified) |
| ESLint (Phase-7-correction changed files) | **clean, exit 0** |
| Functions (`tsc --noEmit` + Jest) | **tsc exit 0; Jest 226 passed, 18 skipped** (mirror fixtures updated to manual emails) |
| Firestore emulator (`rulesClient`, unchanged rules) | **exit 0** (11 tests) |
| Python sync (`test_student_master_sync`, `test_student_master_generator`) | **22 tests OK** (new optional Email column forwarding) |
| Migration gates | both scripts refuse without env (exit 2), re-verified |
| Production read-only count (for §3 of Phase 7 report) | STUDENT accounts = **5** — informational only, no writes |

Behavioural coverage of the 20 requested test points: manual-email creation for all three roles (backend tests), missing/invalid/duplicate email rejection (backend + form validation), Auth/Firestore email identity (asserted in provisioning tests), ADMIN-only editing (handler tests), student/teacher email + Login-ID resolution (resolver tests; actual Firebase sign-in with the resolved email is the unchanged `signInWithEmailAndPassword` step exercised live in Phase 6), principal email-only (resolver refusal test), admin method unchanged (resolver + direct-path tests), singular `student` password (credentials + provision tests assert `passwordForAuth === "student"` and Auth create params), no existing-password changes (no Auth password writes in any changed code path — grep-verified by diff), Login-ID stability (write-path-only generation, unchanged), device identifiers preserved (no sync field changes; tests green), principal-deletion protections (Phase 7 tests retained).

## 7. UNRESOLVED ISSUES

1. **Existing student passwords (5 accounts)** remain whatever they were created with; standardization to `student` still needs the separate approved reset operation (plan + count in the Phase 7 report §3). Not performed.
2. **Shared duplicate phone** (Phase 4): still unresolved operationally — three seeded staff accounts share one number; manual resolution + migration apply remain gated. Unaffected by this correction.
3. **Login-ID backfill script** prepared, not executed (expected 0 fills on current production snapshot).
4. **Functions mirror** email/Login-ID parity: teacher + addition-request generation removed and mirror `resolveUsername` was **not** role-gated in `backend/functions` (mirror remains non-production/stale by design since Phase 1; Render is canonical). If the mirror is ever deployed, apply the same `resolveUsername` gating there first.
5. **Bulk/sync operators** must add the manual Email column for new-student rows (existing sheets without it will now fail those rows per-row with a clear reason; updates to existing students are unaffected).
6. PrincipalFormModal create placeholder still shows an illustrative `principal@institute.edu` hint text — display placeholder only, never used as a generated value.

## 8. CONFIRMATION — NO DEPLOYMENT OR PRODUCTION MODIFICATION

- No Firebase Hosting, Render, Functions, or Firestore-rules deployment was performed. `backend/hosting-public` still contains the Phase 5 asset (`index-CIl1C_jE.js`); the new local build exists only in gitignored `frontend/dist`.
- No production Firestore writes, Auth creations/updates/deletions, password resets, email changes, or migration executions (dry-run or apply) were made in this correction phase. The only production contact was the read-only STUDENT count in §6 (aggregate counts only; no identifiers/passwords/emails recorded from it here) and the Phase 6-era local credential-file presence check (contents never read into logs or reports).
- Working tree is uncommitted (20 tracked modifications + 2 new files, listed in §1); committing/pushing is part of the future approved deployment, not this phase.

*— End of Phase 7 Correction. Stopping here awaiting explicit approval before any deployment.*
