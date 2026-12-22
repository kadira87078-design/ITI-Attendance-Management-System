# Phase 12B — Task 4 Report: Student & Teacher Creation Workflow Fixes

Project: ITI Attendance Management System
Project root: `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
Branch/HEAD: `main` @ `10ff0a0` (unchanged)
Date: 2026-12-22
Status: **PASS**

Fixes reference `PHASE_12B_TASK_3_CREATION_WORKFLOW_AUDIT.md` findings B1–B4. No schemas, collections, rules, Login ID formats, or `backend/functions/` were changed; no production writes, deploys, installs, or commits.

## 1. B1 — Student without Trade (fixed)

Problem: a student created without a trade received `loginId: null` and no registry entry, yet (since Task 2) the login page accepts Login ID only — such students could not sign in until assigned.

Resolution (require trade before direct creation; bulk/sync/update paths untouched):
- Backend: `provisionStudent` gained a `requireTrade` option enforced **before any Auth account is created** (`backend/server/src/handlers.js`, right after roll-number validation): missing trade → `invalid-argument` "Trade is required to create a student account. A Login ID ({RollNumber}{Trade}@LMIT) cannot be generated without a trade." The direct `createStudent` handler passes `requireTrade: true` (alongside existing `checkTradeBatchExists`/`requirePhone`). Bulk import, Excel sync, updates, and `assignStudentToTrade` do not pass the option and keep their existing unassigned-student behavior; no new Login ID format was invented and no incomplete registry entry can be produced by direct creation.
- Frontend service: `studentService.createStudent` throws the same message when `tradeId` is empty (before calling the backend).
- Frontend form: `StudentsPage` submit validation returns the same message when creating without a trade, and the trade select's empty option now reads "Select trade (required)" on create (edit flow unchanged).

## 2. B2 — Student credentials dialog (fixed)

- Backend: `provisionStudent` now returns `initialPassword: passwordForAuth` (the actual password set at creation; returned only to the authenticated ADMIN caller for the one-time handoff, never persisted to Firestore).
- `studentService.createStudent` forwards `loginId` and `initialPassword` from the backend response.
- `StudentsPage` dialog: removed the hard-coded `password: 'student'`; credentials now come entirely from the successful backend response (`result.loginId`, `result.initialPassword`). Dialog rows are Name / Login ID / Password, instruction text is "Sign in using Login ID and Password.", and the existing copy action builds its text from the backend values. Password remains in component state only and is cleared on dialog close.

## 3. B3 — Teacher credentials dialog (fixed)

- Backend: `provisionTeacher` returns `initialPassword: passwordForAuth` under the same rules as B2.
- `teacherService.createTeacher` forwards `loginId` and `initialPassword`.
- `AssignmentsPage.handleCreateTeacher` now stages credentials **only after** a successful `await teacherService.createTeacher(...)` and shows a credential dialog mirroring the student one: Name / Login ID / Password rows, "Sign in using Login ID and Password." instruction, copy button (shared `buildCredentialText`), and clear-on-close. On failure the call throws to the form and no credentials are displayed. (TeachersPage remains edit-only; creation lives on the Assign page.)

## 4. B4 — Test coverage (fixed)

Backend (`backend/server/tests/profilePhone.test.js`, new "Task 4 creation workflow (B1/B4)" suite, 7 tests):
1. Student profile + registry mapping with correct `accountUid`, role `STUDENT`, returned `initialPassword: "student"`.
2. Teacher profile + registry mapping with correct `accountUid`, role `TEACHER`, returned `initialPassword: "teacher"`, Login ID `ELEC15012020@LMIT`.
3. Missing-trade direct `createStudent` rejection **before** Auth creation (asserts `createdUserParams` unchanged, no registry entry).
4. Duplicate student Login ID (registry conflict) rejected before Auth creation.
5. Duplicate teacher Login ID rejected before Auth creation.
6. Student rollback: simulated Firestore batch failure → Auth user deleted, no profile/registry persisted, phone reservation (`phone_index`) released.
7. Teacher rollback: same assertions.

Frontend (`frontend/tests/creationWorkflow.test.js`, 4 tests): student dialog uses backend-returned credentials with no hard-coded password and the Login ID + Password instruction; trade-required guards in service and form; teacher dialog shows backend credentials with copy and is staged only after successful creation (failed creation throws before staging); teacher service forwards credentials.

One pre-existing frontend test updated to the new mandated contract: `profilePhase2.test.js` no longer asserts the hard-coded `password: 'student'` in `StudentsPage` (now asserts `result.initialPassword`).

## 5. Creation flow after fixes

Student: create form (trade now required) → `studentService.createStudent` → backend `requireAdmin` → `provisionStudent(requireTrade)` → Auth `createUser` (password `student` by default) + claim → atomic batch `Students/{uid}` + `login_id_registry/{loginId}` (`accountUid`) → response includes `loginId` + `initialPassword` → credential dialog (backend values, copy, clear-on-close).

Teacher: Assign page form → `teacherService.createTeacher` → backend `requireAdmin` → `provisionTeacher` → Auth `createUser` (password `teacher` by default) + claim → atomic batch `Teachers/{uid}` + registry → response includes `loginId` + `initialPassword` → credential dialog (backend values, copy, clear-on-close). Both: post-Auth Firestore failure deletes the Auth user and releases the phone reservation.

## 6. Authorization verification (Step 5)

No conflict requiring approval — no permissions were changed:
- Backend: `createStudent`/`createTeacher` handlers call `ctx.requireAdmin()` (`handlers.js` ~3036-3049) layered on Bearer-token verified, active-profile enforcement (`authz.js`).
- Frontend permission matrix: PRINCIPAL is read-only (`frontend/src/constants/permissions.js:40-60` — no `student.create`/`teacher.create`); the Assign route (`AppRouter.jsx:41`, roles admin+principal) gives principals view-only access, and the Add Teacher action is gated by `can('teacher.create')` (`AssignmentsPage.jsx:48, 297`), which is false for principals. Students/Teachers create buttons are likewise permission-gated. Frontend and backend therefore agree: creation is ADMIN-only. Unchanged by this task.

## 7. Tests and exact results

| Suite | Result |
|---|---|
| Focused backend (`profilePhone` incl. new Task 4 suite) | 47/47 pass |
| Focused frontend (`creationWorkflow`, `loginIdSuffix`, `credentials`) | 14/14 pass |
| Full backend suite (`npm test`) | **222/222 pass, 0 fail** (215 prior + 7 new) |
| Full frontend suite (`node --test`) | **113/113 pass, 0 fail** (109 prior + 4 new; 1 pre-existing test updated) |
| Frontend production build (`npm run build`) | **success** (`✓ built in 14.13s`; pre-existing chunking warnings only) |

All tests are isolated (in-memory Auth/Firestore shims); no emulator or production accounts were created.

## 8. Git state before and after

- Before: branch `main`, HEAD `10ff0a0`, staged: none; 49 short-status entries (prior-phase modified/untracked work preserved).
- After: branch/HEAD unchanged; staged: none; 53 short-status entries measured before this report (+ this report untracked). Files newly modified by this task beyond prior work: `backend/server/src/handlers.js` (already modified), `frontend/src/services/studentService.js`, `frontend/src/services/teacherService.js`, `frontend/src/features/shared/students/StudentsPage.jsx`, `frontend/src/features/shared/assignments/AssignmentsPage.jsx`, `backend/server/tests/profilePhone.test.js`, `frontend/tests/profilePhase2.test.js`; added: `frontend/tests/creationWorkflow.test.js`, this report. No commit/push.

## 9. Remaining limitations

1. Bulk-import/sync creation paths still allow unassigned students (legacy behavior preserved per scope); such accounts have no Login ID until trade assignment and cannot use the Login-ID-only login page until then. Direct website creation — the workflow audited — now requires a trade.
2. Rollback of the Auth user is best-effort if `deleteUser` itself fails (pre-existing pattern, unchanged).
3. Duplicate checks remain read-then-write (no transaction); the atomic batch `create` still protects the registry, with rollback on conflict.
4. Verification remains code-level + shim unit tests; no emulator/browser end-to-end creation run (out of scope for this task).

## 10. Final status

**PASS** — B1 (trade required, enforced frontend + backend before Auth creation), B2 (backend-returned student credentials, no hard-coding), B3 (teacher credential dialog with copy, success-only), and B4 (registry/rollback/duplicate/missing-trade/display tests) are implemented and verified; authorization verified consistent with no permission changes. No production changes or deployment occurred.
