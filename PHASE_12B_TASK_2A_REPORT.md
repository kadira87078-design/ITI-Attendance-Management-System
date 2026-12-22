# Phase 12B — Task 2A Report: Admin Initial Password Correction

Project: ITI Attendance Management System
Project root: `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
Branch/HEAD: `main` @ `10ff0a0` (unchanged)
Date: 2026-12-22
Status: **PASS**

## 1. Objective

Complete the remaining Admin initial-password requirement from Task 2. Approved Admin credentials: Login ID `ADMIN001@LMIT` (sequential allocation, already implemented) and initial password `admin123` (user-approved; satisfies Firebase Auth's 6-character minimum). This resolves limitation #1 in `PHASE_12B_TASK_2_REPORT.md`.

## 2. Git state

Before this task:
- Branch `main`, HEAD `10ff0a0` (pre-existing legacy commit).
- Staged: **nothing**.
- Modified (unstaged, pre-existing Phases 1–12B Task 2 work): 29 tracked files including `backend/server/scripts/bootstrap-admin.cjs`, `backend/server/src/handlers.js`, frontend auth files.
- Untracked: phase reports, `backend/server/src/collections.js`, `backend/server/tests/loginIdVerify.test.js`, `frontend/src/firebase/collections.js`, `frontend/tests/loginIdSuffix.test.js`, `scripts/`.

After this task:
- HEAD unchanged (`10ff0a0`); staged still **nothing**; no commit/push.
- Modified by this task: `backend/server/scripts/bootstrap-admin.cjs` only (plus its pre-existing Task 2 changes).
- Added by this task: `backend/server/tests/adminBootstrap.test.js`, this report.
- All pre-existing unrelated changes preserved untouched (no reset/stash/overwrite).

## 3. Files changed

| File | Change |
|---|---|
| `backend/server/scripts/bootstrap-admin.cjs` | Added `ADMIN_INITIAL_PASSWORD = "admin123"` and `resolveBootstrapAdminPassword(env)`: returns the approved initial password when `BOOTSTRAP_ADMIN_PASSWORD` is unset; an operator-supplied override keeps the existing ≥12-character rule. `main()` now resolves the password through this helper. Header comment updated. `main()` guarded by `require.main === module` and helpers exported for testing (CLI behavior unchanged). |
| `backend/server/tests/adminBootstrap.test.js` | New focused test (4 tests). |

No other files changed. Principal/Student/Teacher password policies untouched; no collections, schemas, rules, or `backend/functions/` changes.

## 4. Exact Admin initial-password implementation

- In create mode, the password passed to `auth.createUser({ email, password, ... })` is now `resolveBootstrapAdminPassword(process.env)`:
  - `BOOTSTRAP_ADMIN_PASSWORD` unset/empty → `"admin123"` (approved initial password, 8 chars ≥ Firebase minimum 6).
  - Supplied → must be ≥12 characters (existing stronger rule preserved), otherwise the script fails fast.
- Login ID allocation is unchanged: sequential `ADMIN001@LMIT`, `ADMIN002@LMIT`, … against `login_id_registry` (`nextAdminLoginId`), registry entry `{role:"ADMIN", accountUid}` keyed by the Login ID, profile `admins/{uid}` with `loginId` set accordingly.
- Promote-existing mode is unchanged (password untouched, no password env required).
- The password value is only ever passed to Auth `createUser`; it is never written to Firestore and never printed (existing log lines unchanged). Password verification at sign-in remains Firebase Auth's (stage 2 of the Task 2 flow), and the login page remains Login ID + Password only.

## 5. Tests and results

New focused test `backend/server/tests/adminBootstrap.test.js` (run with `loginIdVerify`):
```
✔ admin bootstrap initial password (4 tests)
✔ verifyLoginId (13 tests)
ℹ tests 17, pass 17, fail 0
```
Covers: default resolves to `admin123`; null/empty env defaults; length ≥ 6 (Firebase-compatible); strong operator override accepted; weak operator override rejected.

Full backend suite (`npm test` in `backend/server`): **215/215 pass, 0 fail** (211 prior + 4 new). No regressions in authentication or provisioning.

CLI sanity check: `node scripts/bootstrap-admin.cjs` without env still fails fast with `BOOTSTRAP FAILED: BOOTSTRAP_ADMIN_EMAIL is missing or invalid.` (no project contact before validation; the `require.main` guard did not change CLI behavior).

## 6. Confirmation

- No production Firebase writes: the bootstrap script was **not** executed against any project (only `--check`/import/unit tests and one fail-fast CLI invocation with no env).
- No deployment. No packages installed. No Git commit or push.
- Final status: **PASS** — the Task 2 admin-password limitation is resolved (`admin123`, Firebase-compatible), with the stronger operator-override path retained.
