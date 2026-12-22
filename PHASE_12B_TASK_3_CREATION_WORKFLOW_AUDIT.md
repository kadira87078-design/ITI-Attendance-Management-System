# Phase 12B — Task 3 Report: Student & Teacher Creation Workflow Audit

Project: ITI Attendance Management System
Project root: `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
Branch/HEAD: `main` @ `10ff0a0` (unchanged)
Date: 2026-12-22
Status: **PARTIAL**

> Evidence distinction: **code-level** = verified by reading the implementation plus isolated unit tests with in-memory Auth/Firestore shims. **End-to-end** = a real browser→backend→Auth→Firestore round trip. No end-to-end creation was executed in this audit (would require emulator/production writes; production access is forbidden). Findings are therefore code-level unless marked otherwise.

## 1. Student creation workflow findings

Frontend → backend (code-level ✅):
- `StudentsPage.jsx:229` submits via `studentService.createStudent(form)`.
- `frontend/src/services/studentService.js:62-97` builds the payload (name, tradeId, rollNumber upper-cased, manual email, username, `password: initialPassword || 'student'`, confirmPassword, status, optional phone) and calls the trusted backend via `callFunction('createStudent', payload)` (line 88). The frontend never calls Firebase Auth `createUser*` (grep: no `createUserWithEmailAndPassword` anywhere in `frontend/src`).
- Backend handler `createStudent` (`backend/server/src/handlers.js:3036-3044`) is ADMIN-gated (`ctx.requireAdmin()`) and delegates to `provisionStudent` with `checkTradeBatchExists`, `requirePhone`, and provided-credentials handling.

Login ID generation (code-level ✅, with one designed exception):
- When a trade is supplied: `{normalizedRollNumber}{canonicalTradeId}@LMIT` (`handlers.js:1093-1095`, canonical trade = actual `Trades` doc ID, lines 1011-1022). Roll is numeric-only and upper-cased (lines 964-965).
- Exception: an **unassigned** student (no trade) gets `loginId: null` and **no registry entry** until a trade is assigned (`handlers.js:1090-1095` comment; `assignStudentToTrade` later writes the Login ID + registry entry). See §9-B1 for the login-page consequence.

Initial password (code-level ✅):
- `resolveStudentCredentials` defaults to `"student"` when no password is supplied (`handlers.js:663-714` policy comment; default at ~692); the frontend service likewise defaults to `'student'` (`studentService.js:71`). A supplied password is validated (≥6, confirmation match).

Persistence (code-level ✅):
- Auth: `adminAuth.createUser({email, displayName, password, disabled})` (`handlers.js:1061-1067`), then custom claim `{role:"STUDENT"}` (line 1081).
- Profile: `Students/{uid}` created in the same Firestore batch, doc ID = Auth UID (`handlers.js:1096-1107`), fields `{name, loginId, email, phone, tradeId, rollNumber, isActive, createdAt, updatedAt}` — no `uid` field (legacy fields such as `status` are retained elsewhere in update paths; not written here).
- Registry: same batch creates `login_id_registry/{loginId}` = `{role:"STUDENT", accountUid: uid, createdAt}` (`handlers.js:1108-1114`). Batch `create` is atomic for profile+registry.

Duplicates/conflicts (code-level ✅):
- Roll-number uniqueness query and `assertLoginIdAvailable` (registry doc + profile `loginId` scan) run **before** any Auth user is created (`handlers.js:1031-1044`); email/username availability also fail fast (lines 987-988, 1057). Note: checks are read-then-write without a transaction — a concurrent double-create could race, but the batch `create` on the registry doc would still fail for the loser and trigger rollback (see below).

Partial-failure handling (code-level ✅):
- If claims/phone-reservation/batch fails after Auth creation, the catch block deletes the Auth user and releases the phone reservation, then rethrows `internal` with "The Authentication user was rolled back." (`handlers.js:1117-1133`). Rollback of the Auth delete itself is best-effort (an orphan Auth user is possible if `deleteUser` fails — logged only by omission). Audit-log failure after a successful commit is swallowed (lines 1135-1150) — the account intentionally remains created.

Credential display (code-level ✅ with defect, see §9-B2):
- `StudentsPage.jsx:230-241` stores `{name, email, username: result.loginId || result.username, password:'student'}` in component state only, clears the form, and shows a transient dialog (lines 733-802) with copy-to-clipboard. Password is held in memory, never persisted (`closeCredentials` nulls it, lines 251-254).

Tests (isolated, shim-based):
- `profilePhone.test.js:605-660`: canonical trade ID storage, saved `loginId` (`7001RACS@LMIT`), manual email in Auth+Firestore, Auth password is `"student"`, missing-email rejection **before** Auth creation (`createdUserParams.length === 0`). Passing.

## 2. Teacher creation workflow findings

Frontend → backend (code-level ✅):
- Creation happens from the Assign page (`AssignmentsPage.jsx:155-168` → `teacherService.createTeacher`); `TeachersPage` is edit-only (`submitTeacher` calls `updateTeacher`, `TeachersPage.jsx:76-85`).
- `frontend/src/services/teacherService.js:70-110` builds the payload (name, status, tradeId, phone, canonical `joiningDate` + derived `joiningYear`, manual email, `password || 'teacher'`) and calls `callFunction('createTeacher', payload)` (line 95). Backend handler `createTeacher` is ADMIN-gated (`handlers.js:3046-3049`) → `provisionTeacher` with `requirePhone`.

Login ID generation (code-level ✅):
- `{canonicalTradeId}{DDMMYYYY}@LMIT` via `resolveTeacherLoginId` (`handlers.js:1177-1215`): trade upper-cased; compact date is `DDMMYYYY` rearranged from the canonical stored `joiningDate` (`YYYY-MM-DD` → slice rearrangement). Joining date is collected as DD-MM-YYYY in the form (`TeacherFormModal.jsx:38,70` sends `parseDDMMYYYY` canonical form), so interpretation is consistent end-to-end (code-level).
- Mandatory: a trade without a valid joining date is rejected (`handlers.js:1192-1197`); duplicate detection precedes Auth creation (registry doc + same-trade scan comparing Login ID or derived joining date, `handlers.js:1238-1266`).

Initial password / persistence (code-level ✅):
- Default `"teacher"` when none supplied; supplied password validated ≥6 (`handlers.js:1270-1284`).
- Auth created (`handlers.js:1311-1317`), claim `{role:"TEACHER"}` (line ~1332), same-batch `Teachers/{uid}` profile (`handlers.js:1359-1368`, no `uid` field) + `login_id_registry/{loginId}` with `accountUid` (lines 1369-1375).

Partial-failure handling (code-level ✅): identical pattern to students — Auth user deleted + phone released on failure (`handlers.js:1378-1394`); audit failure after commit is non-fatal (lines 1396-1412).

Credential display (code-level ⚠):
- No dedicated credential dialog/copy flow for teachers. `AssignmentsPage.jsx:158-166` shows a notice banner: ``Teacher created. Login ID: ${result.loginId} (initial password policy: "teacher")``. The `Teachers` list shows the Login ID column (`TeachersPage.jsx:132`). Adequate but weaker than the student dialog (see §9-B3).

Tests (isolated): `profilePhone.test.js:676-694` (manual email, Auth password `"teacher"`, profile email) and `teacherLoginId.test.js` (format derivation/rejections) — passing.

## 3. Exact frontend-to-backend flow

Student: `StudentsPage` form → `studentService.createStudent` (`{name, tradeId, rollNumber, email, username, password:'student', confirmPassword, status, phone?}`) → `callFunction('createStudent')` = `POST /call/createStudent {data}` with Bearer ID token → backend `requireAdmin` → `provisionStudent` → Auth `createUser` + claims → single Firestore batch (`Students/{uid}` + registry) → returns `{uid, studentDocId, email, username, loginId, notice, ...}` → `StudentsPage` credential dialog from the result.

Teacher: `TeacherFormModal` (Assign page) → `teacherService.createTeacher` (`{name, status, tradeId, phone, joiningDate, joiningYear, email, password:'teacher', confirmPassword}`) → `callFunction('createTeacher')` → `requireAdmin` → `provisionTeacher` → Auth `createUser` + claims → batch (`Teachers/{uid}` + registry) → `assignInitialScope` (assignment sync, warnings only) → returns `{uid, email, username, loginId, notice}` → Assign-page notice banner displaying the Login ID.

## 4. Firebase Auth and Firestore persistence verification

Code-level ✅ for both roles: Auth account via Admin SDK `createUser` (server-side only), server-set role claim, profile doc keyed by Auth UID in the approved collection (`Students`/`Teachers`), `isActive` synced from creation status, atomic batch profile+registry write, rollback (Auth delete + phone release) on post-Auth failure. No `uid` field is written by provisioning (verified in the created-doc field lists above). Actual persistence against a live/emulated Firebase project was **not** re-verified in this audit (no emulator run; production forbidden) — only shim-based unit tests.

## 5. Login ID generation verification

- Student: `{RollNumber}{Trade}@LMIT` ✅ (upper-cased roll + canonical trade doc ID); `null` when unassigned by design.
- Teacher: `{Trade}{DDMMYYYY}@LMIT` ✅ (DDMMYYYY consistently derived from canonical `joiningDate`; form collects DD-MM-YYYY and converts once).
- Both generated **only** on the backend; frontend derivations are display-only fallbacks (`teacherService.js` mapTeacher fallback, `TeacherFormModal` preview) and cannot influence the stored value. Frontend-supplied `loginId`/`role` fields are ignored by provisioning (fixed destructuring; Login ID computed server-side, claims hard-coded per role).

## 6. Registry mapping verification

Code-level ✅: `login_id_registry/{loginId}` = `{role, accountUid, createdAt}` written in the same atomic batch as the profile, `accountUid` = Auth UID, no `uid` field. Uniqueness enforced pre-Auth (registry + profile scan) and again structurally by batch `create`. Test coverage gap: no existing test asserts the registry document written by `provisionStudent`/`provisionTeacher` (tests assert profile `loginId` and Auth params; `resolveUsername` tests seed the registry manually) — see §8.

## 7. Authorization and security findings

- ✅ Only ADMIN can create Student/Teacher accounts: both handlers call `ctx.requireAdmin()` (`handlers.js:3037, 3047`) on top of Bearer-token + active-profile enforcement (`authz.js`). Caveat (UX, not security): the Assign page is also reachable by PRINCIPAL (`AppRouter`), whose create attempts will be rejected by the backend — the UI does not specially gate the create actions to ADMIN.
- ✅ Frontend cannot override role/Login ID (server-computed; tested for `verifyLoginId` role-ignoring in Task 2).
- ✅ No plaintext passwords in Firestore or logs: passwords appear only in Admin SDK `createUser` calls; profile/registry/audit writes carry no password fields; audit sanitizer strips password-like keys. Frontend holds the initial password in component state only and clears it on dialog close/form reset.
- ✅ No direct frontend Auth account creation (`createUserWithEmailAndPassword`: zero matches in `frontend/src`); all provisioning goes through the trusted backend with audit logging.
- ✅ Existing role restrictions intact (no rules/schema changes in this audit's scope; rules deny client writes to profile/registry collections, backend-only).

## 8. Tests executed and results

Isolated tests only (in-memory shims; no emulator, no production):

| Suite | Result |
|---|---|
| Backend: `profilePhone`, `credentials`, `teacherLoginId`, `loginIdVerify`, `adminBootstrap` | **74/74 pass** |
| Frontend: `credentials`, `phoneAndTrades`, `loginIdSuffix` | **24/24 pass** |

Coverage assessment:
- Covered: backend generation formats + rejections; Auth params (email/password) and profile fields incl. `loginId`; fail-fast duplicate-email/username/phone checks; canonical trade; credential-resolution policies.
- **Not covered:** (a) registry entry assertedly written by `provisionStudent`/`provisionTeacher`; (b) rollback behavior when the Firestore batch fails after Auth creation; (c) duplicate-Login-ID rejection through the full provisioning path (only the pure `assertLoginIdAvailable` logic is exercised indirectly); (d) frontend credential-dialog content (no component tests); (e) any end-to-end browser→backend→Auth→Firestore creation + Login-ID sign-in run.
- The Phase 9 emulator integration (34/34, historical report) covered provisioning/registry at emulator level, but that harness is not part of the repo suites run here and was not re-run in this audit.

## 9. Missing functionality and identified bugs

- **B1 (workflow gap, medium):** Students created **without a trade** receive no Login ID/registry entry (by design), but since Task 2 the login page accepts Login ID only — such a student cannot sign in until assigned to a trade (username/email paths remain on the backend `resolveUsername` but are no longer used by the login page). Credential dialog wording is also stale ("sign in with either the email address or the username", `StudentsPage.jsx:750`).
- **B2 (display defect, low):** Student credential dialog hard-codes `password: 'student'` (`StudentsPage.jsx:234`) rather than reflecting the password actually sent; a non-default API-supplied password would be misreported. It also shows `Username` as the loginId-or-username fallback (line 233).
- **B3 (UX inconsistency, low):** Teacher creation has no credential dialog/copy flow — only a notice banner with the Login ID (`AssignmentsPage.jsx:160`); the backend notice says to distribute via "credential sheet" (`handlers.js:1421-1422`).
- **B4 (coverage, low):** No tests assert registry writes or rollback on batch failure (§8).
- No code-level defect was found in the core creation sequence (Auth → Login ID → profile → registry) for trade-assigned students or teachers.

## 10. File paths and relevant code references

- Student flow: `frontend/src/features/shared/students/StudentsPage.jsx` (form/submit :229, dialog :733-802), `frontend/src/services/studentService.js:62-97`, `backend/server/src/handlers.js` (`createStudent` :3036, `provisionStudent` :926-1168, `resolveStudentCredentials` :671-714, `assertLoginIdAvailable` :168-184).
- Teacher flow: `frontend/src/features/shared/teachers/TeacherFormModal.jsx`, `frontend/src/features/shared/assignments/AssignmentsPage.jsx:155-168`, `frontend/src/services/teacherService.js:70-110`, `backend/server/src/handlers.js` (`createTeacher` :3046, `resolveTeacherLoginId` :1177-1215, `provisionTeacher` :1222-1424 (approx. line range after Task 2 edits)).
- AuthZ: `backend/server/src/authz.js` (`requireAdmin` guards), dispatcher `backend/server/server.js:63-157, 296-301`.
- Tests: `backend/server/tests/profilePhone.test.js`, `credentials.test.js`, `teacherLoginId.test.js`, `loginIdVerify.test.js`; `frontend/tests/credentials.test.js`, `phoneAndTrades.test.js`, `loginIdSuffix.test.js`.

## 11. Git state before and after

- Before: branch `main`, HEAD `10ff0a0`, staged: none; 48 short-status entries (29 tracked modified from prior phases + untracked reports/code).
- After: branch/HEAD unchanged; staged: none; 48 entries + this report (untracked). No code modified by this audit (READ-ONLY).

## 12. Final status

**PARTIAL** — code-level evidence confirms both workflows correctly create the Auth account, backend-generated Login ID, UID-keyed profile, and `accountUid` registry mapping, with sound duplicate rejection and rollback; isolated tests pass (74 backend + 24 frontend). It is not a full PASS because (a) no end-to-end verification was performed, (b) unassigned students have no usable Login ID under the Login-ID-only login (B1), and (c) registry-write/rollback test coverage is missing (B4). No fixes were implemented (audit only, per instructions).
