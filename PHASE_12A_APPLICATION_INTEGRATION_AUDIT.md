# Phase 12A — Application Integration Audit Report

Project: ITI Attendance Management System
Firebase project: `iti-attendance-system-dd901`
Project root: `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
Audit method: static read-only inspection of source, config, rules and docs (no installs, no deploys, no production access, no file modifications except this report).
Date: 2026-12-21

## 0. Scope and method

This audit covers the complete existing application: the frontend (`frontend/src`), the authoritative backend (`backend/server/`), the Firebase configuration (`backend/firebase.json`, `backend/firestore.rules`, `backend/firestore.indexes.json`, `backend/storage.rules`) and the tests/reports already in the repo. `backend/functions/` is legacy (TypeScript, `users`-based) and was inspected only to confirm it is not the active backend.

Final architecture constraint (unchanged): exactly nine Firestore collections with exact casing — `admins`, `Principals`, `Students`, `Teachers`, `Trades`, `Holidays`, `attendance_records`, `audit_logs`, `login_id_registry`. Attendance document IDs remain `{FirebaseAuthUID}_{YYYY-MM-DD}` with exactly the fields `{studentId, date, inTime, outTime, status}`. No production data was read beyond the Step 2A inventory (which found the production Firestore database to contain no documents in any collection).

No secrets, tokens, passwords or personal data were printed. The audit made no writes to any system.

## 1. Executive summary

**The codebase largely implements the approved architecture in code (backend handlers, collections constants, rules, indexes), but several contract mismatches and gaps remain:**

1. The active backend (`backend/server/`) is the authoritative implementation; all major management mutations are callable-style dispatch (`POST /call/:name`, envelope `{data} -> {result}`), and the frontend `callFunction` transport matches this contract (`frontend/src/services/api.js:37-77`, `backend/server/server.js:296-301`).
2. Firestore rules correctly allow only the nine approved collections (deny-by-default), enforce `isActive == true` on the caller's profile, scope `Students` reads to self/same-trade/admin/principal and scope `Holidays` per trade for `get` (list is admin/principal only). Excluded legacy collections are implicitly denied. `holiday_requests` is retained intentionally (see §3) but is also denied at the rules layer.
3. Contract mismatches (frontend/backend disagreement) exist in the Login ID suffix (`@LMIT` vs `@LMTI`), in missing backend callables `verifyLoginId`/`loginIdAuth` that the frontend calls, and in the principal initial-password policy (`principal` vs the implemented "at least 12 characters").
4. The frontend still performs several direct Client-SDK reads (Trades, Students, `attendance_records`, `Holidays` fallback, and the excluded legacy `teacher_assignments`), i.e. the app is hybrid backend/direct-SDK, not fully backend-mediated.
5. Deployment config blockers remain outside this audit's scope: `backend/firebase.json` hosting `public` points to `hosting-public` instead of `frontend/dist`; `VITE_BACKEND_API_URL` in `frontend/.env.production.example` is a placeholder; `backend/storage.rules` still contains a legacy `match /users/{userId}/profilePictures/{fileName}` block; `backend/README.md` and `frontend/README.md` are stale.

## 2. Verified working functionality

### 2.1 Authentication and authorization (VERIFIED)

- Bearer token verification: `verifyBearer()` in `backend/server/src/authz.js:109-132`; lazy per-request token verification in `backend/server/src/server.js:63-157`.
- Caller identity/role resolution: `getCallerUser()` in `backend/server/src/authz.js:135-171` (Auth lookup, custom-claim role, profile lookup by uid via `findProfile()` in `backend/server/src/collections.js:19-32`, `isActive` status check).
- Role/status enforcement: `requireRole()` (`authz.js:174-188`) rejects non-ACTIVE accounts; guards `requirePrincipal/requireAdmin/requireAdminOrTeacher/requireTeacherOrStudent/requireTeacherOrAbove/requireAnyAuthenticated` (`authz.js:190-216`); permission matrix at `authz.js:15-34`.
- Frontend: `frontend/src/services/api.js:37-50` attaches `Authorization: Bearer <idToken>` and posts `{data}`; `frontend/src/features/auth/services/authService.js:312-322` uses `signInWithEmailAndPassword`; logout via `signOut` (`authService.js:342-348`).
- Login flow: `frontend/src/features/auth/pages/Login.jsx:31-85` resolves non-email input via `resolveUsername` then signs in; anti-enumeration message handling on resolution failure.

### 2.2 Account creation (PARTIAL — see §3)

- Student creation (`createStudent` → `provisionStudent`): Auth user created via Admin SDK with default password `"student"` when none supplied (`backend/server/src/handlers.js:671-714`, default at ~692); email required manually; custom claim role `STUDENT`; `Students/{uid}` doc created with doc ID = Auth uid, fields `{name, loginId, email, phone, tradeId, rollNumber, isActive, createdAt, updatedAt}` (no `uid` field) (`handlers.js:1097-1107`); `login_id_registry` entry keyed by Login ID with `{role, accountUid, createdAt}` (`handlers.js:1108-1114`).
- Teacher creation (`createTeacher` → `provisionTeacher`): default password `"teacher"` when none supplied (`handlers.js:1282-1284`); Login ID `TRADE@JOINING_YEAR` mandatory; `Teachers/{uid}` doc ID = uid (no `uid` field); registry entry (`handlers.js:1341-1357`).
- Principal creation (`createPrincipal` → `provisionPrincipal`): registry entry keyed by email (`handlers.js:2249-2253`).
- Admin: no `createAdmin` handler; only one-time bootstrap scripts (`backend/server/scripts/bootstrap-admin.cjs:157-180` and `bootstrap-principal.cjs:89-93`).
- Bootstrap scripts were migrated to the approved schema (batch-created `admins/{uid}` / `Principals/{uid}` + `login_id_registry` entry).

### 2.3 Login ID registry (PARTIAL)

- `registryRef()` (`handlers.js:48`) defines the doc ID = Login ID.
- Uniqueness enforced by `assertLoginIdAvailable()` (`handlers.js:168-184`), called for students (`handlers.js:1043, 6180, 6403`), teachers (`handlers.js:1238-1261`).
- Resolution: `resolveUsername()` (`handlers.js:4820-4875`) — registry lookup → `accountUid` → profile → email; requires resolved profile ACTIVE and role STUDENT/TEACHER/ADMIN. Standard email input is returned as-is for Firebase sign-in.
- Student Login ID suffix is `@LMIT` (e.g. `9601ELEC@LMIT`), per `backend/server/src/handlers.js:6159` and `backend/server/scripts/student-loginid-backfill.cjs:41`. Teacher Login IDs are `TRADE@JOINING_YEAR`.

### 2.4 Attendance processing (PARTIAL)

- Doc ID: `attendanceDocId()` (`backend/server/src/handlers.js:728-730`, `backend/server/src/attendanceSync.js:95-97`) returns `{studentUid}_{date}` — i.e. `{FirebaseAuthUID}_{YYYY-MM-DD}`.
- Field shape: manual `processAttendance` creates docs with exactly `{studentId, date, inTime: null, outTime: null, status}` (`handlers.js:4428-4435`); RFID (`handlers.js:5475-5481`), machine (`handlers.js:5802-5808`), sync (`attendanceSync.js:870-876`) likewise carry exactly those five fields.
- Duplicate prevention: `findDuplicateAttendance()`/`hasDuplicateAttendance()` (`handlers.js:734-757`) plus pre-check/`seenDocIds`/batch race replay; manual-marker precedence in `planExistingRecord()` (`attendanceSync.js:582-588`) — records with manual `source` are never modified by sync.
- Validation: `validateAttendanceInput()` (`handlers.js:4263-4318`) — studentUid UID regex, valid date, status ∈ PRESENT/ABSENT/LATE/HALF_DAY; `markedBy` is server-stamped.
- Timezone: Asia/Kolkata is **not implemented** (see §3).

### 2.5 Holiday processing (PARTIAL)

- Requests are retained in the `holiday_requests` collection (`submitHolidayRequest` `handlers.js:5173-5187`, `listHolidayRequests` `handlers.js:5206`, `decideHolidayRequest` `handlers.js:5227-5258`); validation `validateHolidayRequestInput()` (`handlers.js:5008-5031`).
- Approval (`decideHolidayRequest`, `handlers.js:5234-5270`, PRINCIPAL-only) creates `Holidays/{YYYY-MM-DD_NAME}` docs with fields `{name, date, description, scope, tradeIds, createdBy, createdAt}` (per `holidayDocId`/`holidayDocId` helpers at `handlers.js:5056-5062`).
- Direct holiday creation `createHoliday` (`handlers.js:5099-5111`) with trade-scope validation (`validateHolidayTradeIds()` at `handlers.js:5076-5086`).

### 2.6 Audit logging (VERIFIED)

- `logAudit()` in `backend/server/src/audit.js:63-83` writes only to `audit_logs`; record fields `{action, performedBy, targetId, targetType, details, createdAt}`; sensitive keys stripped by `SENSITIVE_KEY_PATTERN /password|token|secret|credential|privateKey|apiKey/i` (`audit.js:47`).
- Audit writes observed in provisioning, trades, attendance and holiday flows. No writes to any legacy collection from the audit code.

### 2.7 Data validation and error handling (VERIFIED)

- Central `HttpError` with code→HTTP map (`authz.js:37-72`); dispatch maps to `{error:{status,message}}` (`backend/server/src/server.js:159-184`).
- Rich validators: attendance, machine attendance, sync record, holiday request/input, username/email/roll-number checks, role/status validation in `assignRole`, `enableDisableUser`, `updateOwnProfile` field policy.
- No plaintext password is stored in Firestore: `password:` appears only in Auth Admin SDK calls (handlers.js:1065, 1315, 2603); audit sanitizer blocks password-like keys.

### 2.8 Frontend/backend transport contract (VERIFIED)

- Backend: `POST /call/:name` with body `{data}` unwrapping to `{result}` (`backend/server/server.js:296-301, 214-239`); callable-style dispatch (`POST /call`, emulator path `POST /:projectId/:region/:name`).
- Frontend: `callFunction()` in `frontend/src/services/api.js:32-77` — when `BACKEND_API_URL` is set, POSTs `{data}` with Bearer ID token to `${base}/call/${name}`; otherwise falls back to Firebase `httpsCallable`. The `{data} -> {result}` envelope matches.
- All callable names used by frontend services were checked against the backend handler registry (`backend/server/src/handlers.js:6759-6838`): all present **except** `verifyLoginId` and `loginIdAuth` (see §3).

### 2.9 Approved nine collections present with exact casing

- Backend constants: `backend/server/src/collections.js` (ADMINS/PRINCIPALS/TEACHERS/STUDENTS role collections; `Trades`, `Holidays`, `attendance_records`, `login_id_registry` via handlers).
- Frontend constants: `frontend/src/firebase/collections.js:2-6` — `admins, Principals, Teachers, Students, Trades, Holidays, attendance_records, audit_logs, login_id_registry`.

## 3. Partially implemented functionality / contract mismatches

These items deviate from the stated requirements and must be resolved (mostly code fixes, no production data involved).

| # | Item | Finding | Evidence |
|---|---|---|---|
| P1 | Login ID suffix `@LMIT` (students) | Frontend still uses `@LMTI` in UI text | `frontend/src/features/auth/services/authService.js:187,197,229`; `frontend/src/features/shared/students/StudentsPage.jsx:714` (backend is correct: `handlers.js:6159`, `student-loginid-backfill.cjs:41`) |
| P2 | `verifyLoginId` / `loginIdAuth` backend callables | Frontend calls them (`authService.js:202,249`) but they are absent from the backend handler registry | Backend registry `handlers.js:6759-6838`; no match for `verifyLoginId`/`loginIdAuth` in `backend/server/src` |
| P3 | Principal initial password `principal` | `createPrincipal` requires password ≥ 12 chars; bootstrap requires ≥ 12 | `backend/server/src/handlers.js:2202-2204`; `backend/server/scripts/bootstrap-admin.cjs:64-66` |
| P4 | Asia/Kolkata timezone | Not implemented; `toTimeValue()` (`attendanceSync.js:116-121`) builds `new Date(\`${date}T${timeValue}\`)` (server-local interpretation) | grep for `Asia/Kolkata` in `backend/server/src` → no match |
| P5 | Frontend direct reads of excluded legacy collection `teacher_assignments` | Two files still query the legacy collection via Client SDK: `frontend/src/utils/teacherScope.js:21`, `frontend/src/services/assignmentService.js:12 | frontend direct reads of `Trades`, `Students`, `attendance_records`, `Holidays` fallback (hybrid architecture — see §6) | `frontend/src/utils/teacherScope.js:18-31`, `frontend/src/services/assignmentService.js:7-25, `frontend/src/services/tradeService.js:41-115, `frontend/src/services/attendanceService.js:54-256, `frontend/src/services/holidayService.js:179-207 |
| P6 | `holiday_requests` collection | Retained intentionally (approved decision), but it is not one of the nine approved collections; backend writes/reads it, rules deny client access (no match block) | `handlers.js:2473, 5173-5258`; `backend/firestore.rules:51` (no catch-all) |
| P7 | `backend/storage.rules` legacy block | Still contains `match /users/{userId}/profilePictures/{fileName}` | `backend/storage.rules:28-31` (should be replaced by approved profile paths) |
| P8 | Stale docs | `backend/README.md` (describes legacy design, lines 135-137, 277-314) and `frontend/README.md` (says "All data is mock data") contradict the current implementation | `backend/README.md:135-137, 277-314`; `frontend/README.md:3-8` |
| P9 | Legacy code paths still active in backend | `createBatch`/`updateBatch` write the excluded `batches` collection (`handlers.js:1618, 1629, 1678, 1709`); `phone_index` writes (`handlers.js:328, 342, 360, 363, 993`); `device_registrations` writes (`attendanceSync.js:399, 427`; `handlers.js:2736, 2890, 2907, 5308, 5414, 5640`); `teacher_assignments` reads/writes (`scopes.js:4, 26`; `handlers.js:1756, 1764, 1965, 2040, 2099, 3709, 3905, 3961, 4562, 4712`); `users`-mirror/`usersSync` legacy code/comments in `handlers.js`, `authz.js`, `attendanceSync.js` | many line refs above; these are legacy residue and retirement requires separately approved migration |
| P10 | Student Login ID preview text in StudentsPage | Shows `...@LMTI` instead of `...@LMIT` | `frontend/src/features/shared/students/StudentsPage.jsx:714` |

## 4. Missing functionality

### 4.1 Frontend

- **No attendance-marking UI exists.** No check-in/check-out inputs, no Present/Absent/Late toggle, no calls to `processAttendance`, `syncAttendance`, `receiveRfidEvent`, `authenticateDevice`, or bulk import callables. Attendance is display/read-only in the frontend.
- **No admin surface for `audit_logs`** (permissions constants lack `audit.view`/`database.view`; rules deny all access to `audit_logs`).
- **Login-ID login path is broken** because the backend callables `verifyLoginId` and `loginIdAuth` are missing (see P2).
- Several direct SDK reads remain (see P5), and error handling has silent-catch gaps (e.g. `StudentsPage.jsx:101-109`, `tradeService.js` enrollment counting, `holidayService.js:193-205` fallback returning sessionStorage seed on total failure).

### 4.2 Backend

- `verifyLoginId` / `loginIdAuth` handlers (frontend contract mismatch).
- Principal initial password policy (`principal`).
- Asia/Kolkata timezone handling in attendance time parsing.
- Handlers for the excluded legacy collections (only relevant if those are to be retired — requires separate approval).

### 4.3 Firebase configuration (outside code, deployment blockers)

- `backend/firebase.json:28` — hosting `public` is `"hosting-public"`; the actual build output is `frontend/dist` (per project docs: `FULL_PROJECT_PRODUCTION_DEPLOYMENT_REPORT.md:23` documents manual `frontend/dist` → `backend/hosting-public` sync; `.gitignore:37-38` ignores `backend/hosting-public/`).
- `frontend/.env.production.example:19` — `VITE_BACKEND_API_URL` is the placeholder `https://REPLACE-WITH-DEPLOYED-BACKEND-URL.example.com`; the real backend URL (documented in `FULL_PROJECT_PRODUCTION_DEPLOYMENT_REPORT.md:11` as `https://iti-attendance-backend.onrender.com`) is not configured anywhere.
- No release tag / commit of the Phase 1–11 work (all changes uncommitted on `main`, HEAD `10ff0a0`).

## 5. Workflow verification matrix

Legend: ✅ = implemented and integrated; ⚠ = partially implemented; ❌ = missing.

| Workflow | Frontend | Backend | Firestore integration | Existing tests | Missing | Key files |
|---|---|---|---|---|---|---|
| AuthN/authZ | ✅ email login, logout, profile probe | ✅ bearer verify, role guards | Rules enforce profile `isActive==true` + role claim | backend 199/199, frontend 101/101 | — | `frontend/src/features/auth/services/authService.js`, `frontend/src/app/providers/*`, `backend/server/src/authz.js`, `backend/firestore.rules` |
| Account creation (admin, principal, student, teacher) | ✅ create/list/edit forms for Students, Teachers, Principals; admin bootstrap via scripts | ✅ provisioning, profile docs keyed by uid, no `uid` field, initial passwords `student`/`teacher`, principal password policy wrong (P3) | Profile docs in `admins/Principals/Teachers/Students/{uid}`; `login_id_registry` entries | backend 199/199 | principal initial password `principal`; no `createAdmin` callable | `frontend/src/features/shared/{students,teachers,principals}/*`, `frontend/src/services/{studentService,teacherService,assignmentService}`, `backend/server/src/handlers.js` (provisioning ~3006-3463), bootstrap scripts |
| Login ID registry & Login-ID login | ⚠ Login-ID login broken (missing callables P2); `@LMTI` strings wrong (P1) | ✅ registry, uniqueness, resolution | `login_id_registry/{loginId}` with `accountUid`; rules read admin/principal only | backend 199/199, frontend 101/101 | `verifyLoginId`, `loginIdAuth` handlers; frontend `@LMTI` → `@LMIT` | `frontend/src/features/auth/services/authService.js:185-265`, `backend/server/src/handlers.js:48,168-184,4820-4875` |
| Attendance (marking, viewing, sync, duplicate handling) | ⚠ viewing only (direct SDK + backend callable fallbacks); no marking UI (❌) | ⚠ manual/RFID/machine/sync processing, doc ID `{uid}_{date}`, exact 5 fields, duplicate prevention, manual-marker precedence | `attendance_records/{uid}_{date}`; rules read by role/student-of-record/teacher-of-trade | backend 199/199, sync suite 56/56, Phase 6 rules 17/17 | marking UI; Asia/Kolkata timezone (P4); `verifyLoginId`-style missing pieces | `frontend/src/services/attendanceService.js`, `frontend/src/services/attendanceRecord.js`, `backend/server/src/handlers.js:4263-4484, 5455-5491, 5517-5839`, `backend/server/src/attendanceSync.js:95-121, 582-621, 756-876` |
| Holiday management | ✅ list/create/remove via callables + direct-SDK fallback (P5); requests via `holidayRequestService` + `RequestContext` (principal approves) | ✅ create/list/delete scoping, request validation, approval creates `Holidays` docs | `Holidays` docs `{name,date,description,scope,tradeIds,createdBy,createdAt}`; trade scoping in rules | backend 199/199, frontend 101/101 | `holiday_requests` outside the nine (retained by decision) | `frontend/src/services/holidayService.js`, `frontend/src/services/holidayRequestService.js`, `frontend/src/contexts/RequestContext.jsx`, `frontend/src/features/shared/holidays/HolidaysPage.jsx`, `backend/server/src/handlers.js:5008-5276` |
| Audit logging | ❌ no UI | ✅ `audit_logs` writes, sensitive-key stripping | `audit_logs/{logId}` write-only (rules: all false) | backend 199/199 | no admin audit viewer UI |
| Error handling / loading states | ✅ Loader, ErrorBoundary, per-page loading/error/retry, form error banners, submit disable; some silent catches remain | ✅ HttpError mapping, `{error:{status,message}}` envelope, normalized error codes | rules fail-closed | backend 199/199, frontend 101/101 | silent catches (see §3 P items) | `frontend/src/app/ErrorBoundary.jsx`, `frontend/src/components/common/Loader.jsx`, `frontend/src/services/functionErrors.js`, `backend/server/src/authz.js:37-72, server.js:159-184` |
| Frontend↔backend integration | ⚠ hybrid: most management via callables; direct SDK reads of Trades/Students/attendance_records/Holidays/teacher_assignments remain | ✅ callable dispatch matching frontend transport | rules as above | frontend 101/101 | direct SDK reads (see §6) | `frontend/src/services/api.js`, `frontend/src/firebase/client.js`, `frontend/src/firebase/collections.js` |
| Firebase config, rules, indexes | ⚠ rules/indexes largely conform | — | ✅ nine collections only, deny-by-default, profile `isActive==true`, Holidays get/list split, trade scoping | Phase 6 rules suite 17/17 | hosting public dir (P), storage.rules legacy block (P7), `VITE_BACKEND_API_URL` placeholder | `backend/firebase.json`, `backend/firestore.rules`, `backend/firestore.indexes.json`, `backend/storage.rules` |

## 6. Frontend/backend integration gaps

### 6.1 Direct Client-SDK reads that bypass the backend

| File:Line | Collection | Operation |
|---|---|---|
| `frontend/src/utils/teacherScope.js:21` | `teacher_assignments` (excluded legacy) | `query(collection(db,'teacher_assignments'), where('teacherUid','==',uid))` + `getDocs` |
| `frontend/src/services/assignmentService.js:12` | `teacher_assignments` (excluded) | `getDocs(collection(db,'teacher_assignments'))` |
| `frontend/src/services/tradeService.js:51,55` | `Trades` | `collection(db,'Trades')` + `getDocs` (listing hybrid) |
| `frontend/src/services/tradeService.js:66-67` | `Students` | enrollment counts via `query(collection(db,'Students'), where('tradeId','in',group))` |
| `frontend/src/services/attendanceService.js:74,117,245` | `attendance_records` | direct queries + `onSnapshot` (legacy fallback / realtime) |
| `frontend/src/services/holidayService.js:194-200` | `Holidays` | fallback direct `getDocs(collection(db,'Holidays'))` |
| `frontend/src/firebase/session.js:39-45`, `frontend/src/features/auth/services/authService.js:67,126,156` | `admins/Principals/Teachers/Students` | profile doc probes (`getDoc(doc(db, collection, uid))`) |

Direct writes: none in `frontend/src` (no `setDoc`/`updateDoc`/`addDoc`/`deleteDoc` call sites). All mutations go through backend callables except where noted.

### 6.2 Callable name mismatches (frontend → backend)

Missing in the backend handler registry: `verifyLoginId`, `loginIdAuth` (called from `frontend/src/features/auth/services/authService.js:202,249`). Everything else the frontend calls is registered (students, teachers, principals, trades, holidays, attendance history/report, requests, assignments, `resolveUsername`, `updateOwnProfile`, etc.).

### 6.3 Login ID suffix mismatches

- Backend (authoritative): `@LMIT` for students (`handlers.js:6159`).
- Frontend wrong: `frontend/src/features/auth/services/authService.js:187,197,229` (`@LMTI`) and `frontend/src/features/shared/students/StudentsPage.jsx:714` (`@LMTI`). Also `frontend/src/features/shared/teachers/TeacherFormModal.jsx:135` and `frontend/src/services/teacherService.js:9-11` use `TRADE@JOINING_YEAR`, which matches the backend teacher format (not `@LMIT`).

## 7. Firebase integration findings

### 7.1 Rules (`backend/firestore.rules`)

- ✅ Exactly the nine approved collections have match blocks (admins, Principals, Teachers, Students, Trades, attendance_records, Holidays, login_id_registry, audit_logs).
- ✅ Deny-by-default (comment at line 51; no catch-all).
- ✅ `profileActive()` requires the profile doc to exist and `isActive == true`; role functions (`isAdmin/isPrincipal/isTeacher/isStudent`) require custom claim role + active profile.
- ✅ `Students` reads: self / same-trade teacher / admin / principal (`canReadStudent`).
- ✅ `attendance_records` reads: admin/principal, owner student (record's `studentId == request.auth.uid`), teacher with `canReadStudent(record.studentId)`.
- ✅ `Holidays`: split `allow get` (trade-scoped via `canReadHoliday`) / `allow list` (admin/principal only).
- ✅ Excluded legacy collections have no match blocks → implicitly denied.
- ⚠ `holiday_requests` is denied at the rules layer (retained intentionally per decision, backend-only).
- Index file `backend/firestore.indexes.json` has 7 index entries (Students tradeId/rollNumber, Teachers tradeId, attendance_records studentId+date/status, audit_logs performedBy/action+createdAt, Holidays date); no legacy indexes; no index for `login_id_registry`/`admins`/`Principals`/`Trades` (doc-ID lookups / none needed).

### 7.2 `backend/firebase.json`

- ✅ emulators block (auth 9099, firestore 8080, functions 5001, storage 9199, ui, singleProjectMode).
- ✅ firestore rules/indexes, storage rules blocks.
- ❌ hosting `public` = `"hosting-public"` (line 28) instead of `"frontend/dist"`.
- ❌ no functions deploy block (legacy functions intentionally non-deployable).

### 7.3 `backend/storage.rules`

- ❌ still contains legacy `match /users/{userId}/profilePictures/{fileName}` (line 28); should reference the approved profile path scheme.
- ✅ `/reports/{fileName}` (read for active roles, no write) and `/iot/{fileName}` (admin/principal).

### 7.4 Frontend Firebase config

- ✅ `frontend/src/firebase/collections.js` exact nine collection constants.
- ✅ `frontend/src/firebase/config.js` reads `VITE_FIREBASE_*` env vars; throws if `projectId`/`apiKey` missing in production.
- ⚠ `.env.production.example` still has `VITE_BACKEND_API_URL=https://REPLACE-WITH-DEPLOYED-BACKEND-URL.example.com`.
- ✅ Services used: Auth, Firestore, Functions, Storage (`frontend/src/firebase/client.js`).

### 7.5 Step 2A production inventory context (from the earlier step)

Production Firestore database `(default)` (STANDARD, `asia-south1`) contains no documents in any candidate collection (verified via REST read-only queries). No Storage buckets found. Auth inventory blocked (needs service-account credentials). This context is relevant: any "data migration" phase will start from an effectively empty production database, pending Auth confirmation.

## 8. Testing gaps

Known passing (from earlier phases, re-confirmed by audit as reported):
- Backend server suite: 199/199.
- Frontend suite: 101/101.
- Frontend production build: success.
- Sync suite: 56/56.
- Phase 6 emulator rules suite: 17/17.
- Phase 9 emulator integration: 34/34 (auth, provisioning, registry, attendance duplicate prevention, holidays, request approval→Holidays, storage owner upload, reports/cross-user denial).

Gaps (not covered by tests):
- No test covers the frontend `@LMTI` → `@LMIT` corrections (authService, StudentsPage).
- No test covers `verifyLoginId`/`loginIdAuth` (callables missing in backend).
- No test covers the principal initial password policy (`principal`).
- No test covers Asia/Kolkata timezone handling.
- No test covers the frontend direct `teacher_assignments` reads (they violate the rules and would fail under production rules).
- No browser/UI automation was available; all verification was unit/emulator-level. Workflows claimed "working" were not verified in a browser.
- Deployment-level checks (hosting public dir, env values, rules deploy, index deploy) are not covered by automated tests.

## 9. Prioritized implementation plan

P0 — contract correctness (safe, no production data touched):
1. Fix `@LMTI` → `@LMIT` in `frontend/src/features/auth/services/authService.js:187,197,229` and `frontend/src/features/shared/students/StudentsPage.jsx:714`.
2. Add `verifyLoginId` and `loginIdAuth` handlers to the active backend (or remove those frontend calls); align with `resolveUsername` registry logic.
3. Principal initial password policy: default `principal` when no password supplied; still enforce ≥ 12 when a password is supplied.
4. Remove frontend direct reads of the excluded legacy collection `teacher_assignments` (`frontend/src/utils/teacherScope.js:21`, `frontend/src/services/assignmentService.js:12`) — route through backend callables.
5. Replace the legacy `/users/{userId}/profilePictures/{fileName}` block in `backend/storage.rules:28-31` with the approved profile path scheme.

P1 — timezone, hybrid read cleanup, docs:
6. Implement Asia/Kolkata timezone in `backend/server/src/attendanceSync.js:116-121` (`toTimeValue`).
7. Move remaining direct SDK reads (Trades/Students listing & enrollment counts in `tradeService.js`; `attendance_records` direct queries/`onSnapshot` in `attendanceService.js`; `Holidays` fallback in `holidayService.js`) to backend callables where rules make them unprovable.
8. Update `backend/README.md` and `frontend/README.md` to describe the approved architecture.

P2 — blocked on separate approvals / deployment prerequisites:
9. Retirement of legacy code paths that write excluded collections (`batches`, `phone_index`, `device_registrations`, `teacher_assignments`, `users`/`usersSync` mirror code) — requires separately approved migration (do not remove now).
10. `holiday_requests` fate — retained by explicit decision; confirm with operator.
11. Deployment prerequisites: fix `backend/firebase.json` hosting `public` → `frontend/dist`; set real `VITE_BACKEND_API_URL`; commit/tag the release.

## 10. Exact next recommended task

Smallest contract break first: **P0 item 1** — correct the Login ID suffix in the frontend (`@LMTI` → `@LMIT`) in `frontend/src/features/auth/services/authService.js` (lines 187, 197, 229) and `frontend/src/features/shared/students/StudentsPage.jsx` (line 714). This aligns the frontend with the authoritative backend (`@LMIT`) and is a pure frontend text change with no production impact.

## 11. Read-only compliance statement

No files were modified, no dependencies installed, no commands run against production, no deployments, no commits. The only file created is this report. Temporary inventory scripts used during Step 2A lived outside the repo.
