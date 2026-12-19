# PHASE 1 — SEVEN ISSUES AUDIT (READ-ONLY)

- **Project:** ITI Attendance Management System (Lalji Mehrotra Technical Institute)
- **Project path audited:** `C:\Users\ADMIN\Documents\ITI-Attendance-Management-System-Git`
- **Audit date:** 19 December 2026
- **Audit type:** Read-only. No application files were modified by this audit, nothing was deployed, no Firestore/Auth data was created, updated or deleted, and no user roles were changed. The only file created by this audit is this report.
- **Evidence labels used throughout:**
  - `[VERIFIED-LIVE]` — checked directly against the production endpoint/hosting during this audit (unauthenticated, non-mutating probes only).
  - `[VERIFIED-CODE]` — read directly in the repository source cited.
  - `[REPORTED]` — stated in a deployment/test report already present in the repo; not re-verified live.
  - `[UNVERIFIED]` — could not be confirmed from local evidence; must be confirmed in Phase 2 before acting.

---

## 0. EXECUTIVE SUMMARY — THE HEADLINE FINDING

The seven reported issues do **not** have seven independent causes. The dominant root cause is a **three-way version skew** between what is deployed and what is in the local working tree:

| Layer | Live production state | Local working-tree state | Evidence |
|---|---|---|---|
| Frontend (Firebase Hosting) | **Working-tree build** (asset `index-V0FBwNaT.js`): profile self-edit routed via backend `updateOwnProfile`, display-name/contact UI hidden for TEACHER/STUDENT, student password literal `'student'`, Get Credential modal on Principals page | Same working tree (19 modified files, uncommitted) | `[VERIFIED-LIVE]` live asset hash matches local `frontend/dist` and `backend/hosting-public`; live JS contains `updateOwnProfile` (×4) and `Get Credential` (×3). `[REPORTED]` `FIREBASE_HOSTING_DEPLOYMENT_REPORT.md` (19 Dec 2026): hosting-only deploy, no commit/push |
| Backend (Render, `iti-attendance-backend.onrender.com`) | **Committed HEAD `a9db359`** behaviour: **no `updateOwnProfile` handler**, no phone normalization/uniqueness, student bulk password `"students"`, `adminResetPassword` min 8 chars, credential export policy `"students"` | Working tree adds `updateOwnProfile`, `phone_index` uniqueness, `"student"`, 12-char reset — **uncommitted, therefore not deployable by Render's Git connection** | `[VERIFIED-LIVE]` unauthenticated probe: `POST /call/updateOwnProfile` → `404 {"error":{"status":"NOT_FOUND","message":"Function not found."}}`, while existing `POST /call/exportTradeCredentials` → `401 UNAUTHENTICATED`. `[VERIFIED-CODE]` `backend/server/server.js:206-212` checks handler existence **before** auth, so 404-vs-401 discriminates handler presence without any mutation |
| Firestore security rules | **HEAD rules** (343 lines, owner self-edit of name/phone/address still allowed for students/teachers) | Working tree rules (328 lines, all client profile updates denied) — **not deployed** | `[REPORTED]` `deployment-backup-20261217-182152/README.md:80-107`: deployed-rules read-back on 17 Dec 2026 was identical to HEAD `backend/firestore.rules` (343 lines, ruleset `…/35b5e339-…`); 19 Dec hosting report states rules "unchanged". `[UNVERIFIED]` live rules were not re-read in this audit (no `gcloud` in repo evidence; no credentials were used) — Phase 2 must read back deployed rules before deploying the working-tree rules |
| Firebase Cloud Functions (`backend/functions/src`) | **Stale mirror, not in the production path.** Production frontend calls Render whenever `VITE_BACKEND_API_URL` is set (`frontend/src/firebase/config.js:62-67`, `frontend/src/services/api.js:37-77`); the Functions mirror has no `updateOwnProfile`, no principal management, no credential export, no phone logic at all | Same stale mirror (unmodified by the working-tree changes) | `[VERIFIED-CODE]` grep of `backend/functions/src`: zero matches for `updateOwnProfile`, `exportTradeCredentials`, `adminResetPassword`, `createPrincipal`, `phoneNormalized`. `[UNVERIFIED]` whether any Functions deployment exists live (project is Spark/no billing per deployment-backup README, which normally precludes Gen2 Functions) |

**Consequences that run through every issue below:**

1. The locally-written fixes for Issues 1, 3, 4, 5, 6 and 7 largely **exist in the working tree and pass local mock tests** (verified in this audit, §11), but they are **not live** in the backend or rules. The frontend half of those fixes **is** live. This half-deployed state is itself a production defect: e.g. ADMIN/PRINCIPAL display-name editing, which worked before via direct Firestore writes, now fails live with "Function not found." because the new frontend calls a backend handler that does not exist in production.
2. Issue 2 (student trades) has **no fix in the working tree at all** — it is a genuine unfixed frontend bug in both HEAD and working tree.
3. Phase 2 must therefore start with **version reconciliation** (commit/review the working tree, then deploy backend + rules + frontend as one coordinated release), not with seven isolated patches. Deploying any one layer alone will reproduce today's skew.

---

## 1. PROJECT STRUCTURE AND DEPLOYMENT CONFIGURATION

### 1.1 Repository layout `[VERIFIED-CODE]`

| Path | Contents / role |
|---|---|
| `frontend/` | React 18 + Vite 5 SPA (`frontend/package.json`). `src/features/shared/*` holds the real pages (Dashboard, Students, StudentDetail, Trades, TradeDetail, Holidays, Teachers, Principals, Assignments, Requests, Profile); `src/features/{admin,principal,teacher,student}/pages/` contain only `.gitkeep` — **there are no per-role page folders in use**; role behaviour is implemented inside the shared pages via `useAuth().user.role` / `can()` |
| `frontend/src/features/auth/*` | Login, ForgotPassword, `authService.js` (profile loading + self-service profile writes) |
| `frontend/src/services/*` | `api.js` (callable-compatible transport), `studentService.js`, `teacherService.js`, `tradeService.js`, `attendanceService.js`, `credentialExport.js`, etc. |
| `frontend/src/constants/{roles,permissions,routes,trades,statuses}.js` | Role mapping and the frontend permission matrix |
| `frontend/src/firebase/{config,client,session}.js` | Firebase web config from `VITE_FIREBASE_*` env; `BACKEND_API_URL` from `VITE_BACKEND_API_URL`; session profile cache |
| `backend/functions/src/**` | TypeScript Cloud Functions mirror (Gen2, `nodejs20`): students/teachers/trades/classes/holidays/assignments/users/attendance/iot/auth/reports. **Not the production transport when `VITE_BACKEND_API_URL` is set** |
| `backend/server/` | Express trusted backend actually used in production: `server.js` (dispatcher, `POST /call/:name` → `{result}` / `{error}`), `src/handlers.js` (~6,400 lines, all business handlers), `src/authz.js`, `src/attendanceSync.js` (machine/sync endpoints), `src/scopes.js` |
| `backend/firestore.rules`, `backend/firestore.indexes.json`, `backend/storage.rules` | Security rules + indexes (see §1.3) |
| `backend/firebase.json` | Hosting `public: hosting-public` with SPA rewrite `** → /index.html`; functions `nodejs20`; emulators auth 9099 / firestore 8080 / functions 5001 / storage 9199 |
| `backend/hosting-public/` | Built frontend copy actually deployed to Firebase Hosting (currently identical asset hash to `frontend/dist/`) |
| `frontend/netlify.toml` | Single SPA redirect `/* → /index.html 200` (Netlify-ready; see discrepancy note in §1.2) |
| `attendance-sync/` | Python device/sync client (`student_master_sync.py`, `daily_attendance_sync.py`, report generators). Talks to the Render backend with device credentials (`/call/syncStudentMaster`, `/call/previewStudentMasterSync`, etc.); can create/update students including `phone` |
| `deployment-backup-20261217-182152/` | 17 Dec 2026 production snapshot + deployed-rules snapshot (`deployed-firestore.rules`, manifest) |

Git state `[VERIFIED-CODE]`: branch `main`, HEAD `a9db359` (2026-12-18, "Remove daily KPI row…"), `origin/main` tracking ref equals HEAD. Working tree has **19 modified files** (the Phase 1–4 fix attempt: `backend/firestore.rules`, `backend/server/src/handlers.js`, `backend/server/tests/{credentials,rulesClient}.test.js`, `backend/functions/tests/students.rules.test.ts`, `frontend/src/constants/permissions.js`, `frontend/src/features/auth/services/authService.js`, `frontend/src/features/shared/{profile/ProfilePage,principals/PrincipalsPage,students/StudentsPage,trades/TradeDetailPage,holidays/HolidaysPage,requests/RequestsPage}.jsx`, `frontend/src/services/studentService.js`, layout/CSS files) plus untracked reports and new tests (`backend/server/tests/profilePhone.test.js`, `frontend/tests/profilePhase2.test.js`). **None of the 19 modified files is committed.**

### 1.2 Firebase project and hosting `[VERIFIED-CODE]` / `[VERIFIED-LIVE]` / `[UNVERIFIED]`

- **Firebase Project ID: `iti-attendance-system-dd901`** — from `backend/.firebaserc` (`default` and `production` both this ID), `frontend/.env.production` (`VITE_FIREBASE_PROJECT_ID`, auth domain `iti-attendance-system-dd901.firebaseapp.com`, storage bucket `iti-attendance-system-dd901.firebasestorage.app`), and the live hosting URL. Web API keys/app IDs exist in `.env.production` and are intentionally **not reproduced** in this report.
- **Live frontend host (verified):** Firebase Hosting — `https://iti-attendance-system-dd901.web.app` and `…firebaseapp.com` both return 200 serving asset `index-V0FBwNaT.js`, byte-identical hash to local `backend/hosting-public/assets/index-V0FBwNaT.js` (19 Dec 2026 build) `[VERIFIED-LIVE]`.
- **Netlify discrepancy:** the task brief states Netlify hosting, and `frontend/netlify.toml` + `frontend/README.md` ("Netlify-ready") exist, but **no Netlify site ID/URL exists anywhere in the repo**, and the only live-verified host is Firebase Hosting. `[UNVERIFIED]` Whether a Netlify site is also connected (e.g. via GitHub integration in the Netlify dashboard) cannot be determined from the repo. If it is, it would build committed HEAD (old frontend) — Phase 2 must check and either disconnect it or align it, because two live frontends at different versions is a standing skew risk.
- **Backend host (verified):** Render web service `iti-attendance-backend` (`backend/server/render.yaml`: `rootDir: backend/server`, `buildCommand: npm install --omit=dev`, `startCommand: npm start`, region Oregon, plan free; env vars `GOOGLE_APPLICATION_CREDENTIALS`, `ALLOWED_ORIGINS`, `FIREBASE_PROJECT_ID` are `sync: false`, i.e. dashboard-managed — values not in repo and not reproduced here). Production URL in `.env.production`: `https://iti-attendance-backend.onrender.com`. `[VERIFIED-LIVE]` `GET /health` → 200 `{"status":"ok","checks":{"firestore":"reachable"}}` (19 Dec 2026).
- **Firestore:** default database, location `asia-south1` `[REPORTED]` (deployment-backup README execution log, from a read-only `firestore:databases:get`). Project has no billing/GCS bucket (Spark) `[REPORTED]` — relevant because it explains why the external Render backend exists instead of Cloud Functions.
- **Emulators:** local-only (`VITE_FIREBASE_USE_EMULATORS` forced off in production builds, `frontend/src/firebase/config.js:10-12`).

### 1.3 Firestore data model (relevant excerpts) `[VERIFIED-CODE]`

- `users/{uid}` — authoritative profile: `uid, name, email, username, loginId, role (ADMIN|PRINCIPAL|TEACHER|STUDENT), status (ACTIVE|INACTIVE|SUSPENDED), phone, phoneNormalized (working tree only), address, createdAt, updatedAt`. Role resolution everywhere: Auth custom claim first, then this document (`backend/server/src/authz.js:134-169`, mirrored in Functions `utils/authz.ts` and frontend `authService.readUserProfile`).
- `students/{studentKey}` — document ID is `studentKey = slug(name) + "_" + rollNumber` (e.g. `aarav_sharma_101`); Auth UID is in the `uid` field (legacy docs keyed by UID still resolve). Fields include `tradeId`/`batchId` (`""` = unassigned), `rollNumber`, `loginId` (`ROLL+TRADE@LMIT` when assigned, else `null`), `phone`, `address`, `dateOfBirth`, `parentGuardianName/Phone`, `deviceUserId`.
- `teachers/{uid}` — keyed by Auth UID; `tradeId` (primary trade, mirrored into assignment docs), `teacherId` (display ID), `joiningDate/Year`, `loginId` (`TRADE@YEAR`), `phone`, `address`, `designation`.
- `trades/{code}` — trade catalogue, readable by every ACTIVE user (rules), writes via backend only.
- `phone_index/{normalizedPhone}` — **working tree only** (transactional uniqueness reservations, §5). No match block in either rules version → client access denied by default; Admin SDK bypasses.
- `audit_logs` — backend-written only; client read/write denied in both rules versions. `attendance_records`, lean `students/{id}/attendance/{date}`, `teacher_assignments` (deterministic IDs `trade_{uid}_{tradeId}` / `batch_{uid}_{batchId}`), `batches`, `holiday_requests`, `student_addition_requests`, `attendance_permission_requests`, `device_registrations/sessions` (fully client-denied).

### 1.4 Existing role permissions `[VERIFIED-CODE]`

Role is **never trusted from the frontend**: backend verifies the Bearer ID token, then resolves role from custom claims → `users/{uid}` (`authz.js`). Frontend checks are UX only.

**Frontend permission matrix (live/working-tree build, `frontend/src/constants/permissions.js`):**

| Permission area | ADMIN | PRINCIPAL | TEACHER | STUDENT |
|---|---|---|---|---|
| Dashboard / students / teachers / trades / assign / holidays / requests **view** | ✓ (all) | ✓ (all) | scoped students/trades | own only (`student.viewOwn`) |
| Create/edit/delete students, teachers, trades, assignments; `principal.manage`; `account.create`; `user.enable` | ✓ | ✗ (read-only management) | ✗ | ✗ |
| `credentials.export` (teacher/student XLSX sheets) | ✓ | ✓ | ✗ | ✗ |
| `password.reset` (frontend flag; backend `adminResetPassword` is ADMIN-only and refuses TEACHER/STUDENT targets) | ✓ | ✗ | ✗ | ✗ |
| Holiday requests: create | — (no access) | decide only | ✓ own | ✓ own |
| Holiday requests: approve/reject | ✗ (intentionally excluded) | ✓ sole approver | ✗ | ✗ |
| `profile.edit` | ✓ | ✓ | ✓ | ✗ in working tree (was ✓ in HEAD) |
| Audit-log view / Database view | ✗ removed for **every** role (backend throws permission-denied; rules deny client reads) | ✗ | ✗ | ✗ |

**Routes** (`AppRouter.jsx` + `Sidebar.jsx` MENU_ITEMS): `/teachers` and `/assign` = ADMIN+PRINCIPAL; `/principals` = **ADMIN only**; `/requests` = PRINCIPAL+TEACHER+STUDENT (ADMIN excluded); dashboard/students/trades/holidays/profile = any authenticated ACTIVE user (role scoping happens inside pages/services).

**Backend enforcement (`backend/server/src/authz.js` + per-handler `ctx.require*`):** `requireAdmin` gates all provisioning/mutation handlers (create/update/delete students, teachers, trades, batches, principals, assignments, `adminResetPassword`, `exportTradeCredentials` additionally allows PRINCIPAL); `requirePrincipal` is used only for holiday-request decisions; `requireAnyAuthenticated` for reads and (working tree) `updateOwnProfile`. The Functions mirror's `utils/permissions.ts` is similar but not identical (e.g. PRINCIPAL `users:read` vs server `users:read-all`) — another symptom of mirror drift.

**Firestore rules enforcement (deployed = HEAD `[REPORTED]`, working tree in brackets):** every check requires an ACTIVE `users/{uid}` doc. Deployed HEAD still allows owner self-edits: `users` name/phone/photoURL, `teachers` name/phone/address, `students` name/phone/address/dateOfBirth/parentGuardianPhone; trades read-any-active; all other writes backend-only. Working-tree rules deny **all** client updates to `users`/`students`/`teachers` (`allow update: if false`) **[UNVERIFIED live]**.

### 1.5 Existing credential-generation flow `[VERIFIED-CODE]`

Firebase Auth passwords can never be read back, so "credentials" in this system always means one of: (a) a known fixed initial password, or (b) setting a new password and showing it once. Current flows:

1. **Student, single creation (UI):** `StudentsPage` collects name/trade/roll/status only → `studentService.createStudent` synthesizes email `ROLL+TRADE@lmit.edu`, sends fixed password (HEAD `'students'`, working tree `'student'`) → backend `provisionStudent` (ADMIN-only) creates Auth user + `users/{uid}` + `students/{studentKey}` (Login ID `ROLL+TRADE@LMIT` if trade assigned) → UI shows a one-time modal (name/email/username/password, copy button; password held in component memory only, `utils/credentials.js:buildCredentialText`). If the caller supplies email+password (legacy API path), the supplied password is used instead.
2. **Student, bulk import / sync:** `bulkImportStudents` (ADMIN API) and device-auth `syncStudentMaster` → `provisionStudent` with **no** supplied credentials → backend fallback (HEAD: email `student-{roll}@iti.edu`, password `"students"`; working tree: `"student"`). `attendanceSync.js` explicitly rejects password fields in sync rows. Login ID appears when a trade is assigned.
3. **Teacher creation:** `teacherService.createTeacher` synthesizes email `trade+year@lmit.edu`, fixed password `'teacher'`, Login ID `TRADE@JOINING_YEAR`; backend `provisionTeacher` (ADMIN-only).
4. **Principal creation:** ADMIN-only, via `PrincipalFormModal` on the Assign page → `createPrincipal` with admin-entered email + password (≥12 chars, confirmed), `loginId = email`.
5. **Admin creation:** bootstrap scripts only (`backend/server/scripts/bootstrap-admin.cjs`, `backend/functions/bootstrap-*.cjs`) — no in-app flow; credentials not in repo.
6. **Credential sheets (export):** `exportTradeCredentials` (ADMIN/PRINCIPAL, audited `CREDENTIALS_EXPORTED`) returns Login IDs + a hardcoded `passwordPolicy` (`"teacher"` / HEAD `"students"`, working tree `"student"`) → XLSX download via `credentialExport.js` from TradesPage ("Get Teacher Credentials" header picker + per-trade "Student credentials") and TradeDetailPage. PRINCIPAL already has this.
7. **Password reset:** `adminResetPassword` (ADMIN-only; target must be ADMIN/PRINCIPAL — TEACHER/STUDENT targets are refused server-side; audited). Self-service password change on ProfilePage is ADMIN-only in the UI. `ForgotPassword` uses Firebase email reset.
8. **Assignment side-effect:** `assignStudentToTrade` (ADMIN-only) sets `tradeId` and recomputes Login ID on both student and user docs; unassign clears both.

### 1.6 Existing phone-number validation strategy

**Live (HEAD backend + deployed HEAD rules + live frontend): essentially none.**
- `[VERIFIED-CODE]` HEAD `optionalProfileFields` (`handlers.js` HEAD ~L118/444): `phone` is just one of the trimmed-string fields — no format check, no length check, no normalization, no uniqueness, stored raw in `students`/`teachers`/`users` mirrors.
- HEAD frontend `updateOwnProfileFields` wrote raw trimmed strings directly from the browser (see Issue 1), bypassing any server check; forms for creating students/teachers/principals don't even collect phone.
- HEAD Firestore rules cannot enforce cross-collection uniqueness; they merely allow/deny owner field writes.

**Working tree (local, uncommitted, unit-tested):** canonical policy in `backend/server/src/handlers.js:116-273` — trim; allow digits + spaces/hyphens/dots/parentheses + optional leading `+`; strip to digits; require 7–15 digits; store digits-only in `phone` **and** `phoneNormalized`; reserve atomically as `phone_index/{digits}` via transaction (concurrency-safe); cross-collection conflict scan over `users`/`students`/`teachers` (by `phoneNormalized`, excluding self by uid, plus a legacy raw-`phone` scan). Applied in `updateOwnProfile`, `provisionStudent`, `provisionTeacher`, `updateExistingStudent` (bulk upsert), `updateStudent`, `updateTeacher`. Empty phone = no reservation (multiple empties allowed). Gaps are listed under Issue 3.

---

## 2. ISSUE 1 — HOME ADDRESS NOT SAVING FOR PRINCIPAL AND ADMIN

### 2.1 Root cause

**Two stacked causes, both verified:**

**(a) Original bug (HEAD `a9db359`, the code the live backend still runs): silent drop in the frontend.** `[VERIFIED-CODE]` HEAD `frontend/src/features/auth/services/authService.js:258-287` (`updateOwnProfileFields`):
- Only non-empty trimmed fields are collected (`updates`); if nothing is non-empty it returns **silently** (L268) — and `ProfilePage` then still displays "Contact details updated."
- `users/{uid}` is updated with **phone only** — the code comment at HEAD L271-272 states why: *"users/{uid} owner rules only permit phone (not address) self-edits; address lives on the role profile document only."*
- Address is then written **only** for `role === 'student'` (→ `students/{uid}`) or `role === 'teacher'` (→ `teachers/{uid}`) branches (HEAD L276-285). **ADMIN and PRINCIPAL have no role document and no branch, so `address` is never written anywhere.** The batch commits `{phone?, updatedAt}` successfully, the UI shows success, and on reload `readUserProfile` reads `users/{uid}.address` (HEAD `authService.js:81`) which was never changed. This exactly matches the reported symptom, including "saves phone but not address."
- Corroborating rule evidence (HEAD `firestore.rules`): `users` owner update allowed only `['name','phone','photoURL','updatedAt']` — `address` was never a permitted key on the only document an ADMIN/PRINCIPAL has.

**(b) Live regression on top of it (today's production): the deployed frontend no longer even attempts the direct write.** `[VERIFIED-LIVE]` The live frontend (working-tree build) routes contact saves through `callFunction('updateOwnProfile', {phone, address})` (`authService.js:257-273` working tree), but `[VERIFIED-LIVE]` the production Render backend returns **404 "Function not found."** for `updateOwnProfile` because the working-tree handler (`handlers.js:314-442`) is uncommitted and Render deploys committed HEAD. So today an ADMIN/PRINCIPAL saving contact details gets an error banner ("Function not found.") and **neither phone nor address persists**. The same 404 also breaks ADMIN/PRINCIPAL display-name saving and TEACHER contact saving in production.

### 2.2 Exact affected files

| File | Location | Role in bug |
|---|---|---|
| `frontend/src/features/auth/services/authService.js` | HEAD L258-287 (live backend era); working tree L257-273 (currently deployed frontend) | (a) address dropped for ADMIN/PRINCIPAL; (b) calls nonexistent `updateOwnProfile` live |
| `frontend/src/features/shared/profile/ProfilePage.jsx` | HEAD L91-109 `saveContact`; working tree L95-109 | Always sends `{phone, address}` together; shows success on silent no-op (HEAD) |
| `backend/firestore.rules` | HEAD `users` update `hasOnly(['name','phone','photoURL','updatedAt'])`; working tree L131-135 `allow update: if false` | HEAD blocked address on `users`; working-tree denial is correct **only if** the backend handler is deployed with it |
| `backend/server/src/handlers.js` | Working tree L276-442 `updateOwnProfile` (+ registration L6248/L6386) — **absent in HEAD/live** | The fix exists locally; not deployed |
| `backend/functions/src/**` | — | No `updateOwnProfile` at all; emulator/no-backend-URL path would also 404 |
| `backend/server/server.js` | L206-212 dispatcher | Unknown handler → 404 (the live symptom) |

### 2.3 Frontend changes required (Phase 2)

1. **Deploy alignment first** (see §2.5): the working-tree frontend is already correct in intent — keep it, but change `saveContact`/`updateOwnProfileFields` to send **only changed fields** (diff against loaded `user.phone`/`user.address`). Today it always sends both: an unchanged-but-invalid legacy phone (e.g. <7 digits) would make the server reject the whole request and the address still wouldn't save; an emptied phone field silently clears the stored phone. Diff-only payloads remove both failure modes.
2. Keep the success message bound to server confirmation (already the case in working tree — the HEAD silent-success behaviour must not return).
3. (Optional defence-in-depth) Add a client-side role guard in `updateDisplayName` mirroring `updateOwnProfileFields` (working tree L235-245 currently relies on the server).

### 2.4 Backend changes required (Phase 2)

1. **Commit and deploy the working-tree `updateOwnProfile`** (`handlers.js:314-442`) to Render. Verified logic: ADMIN/PRINCIPAL may set `name/phone/address` on `users/{uid}` (address included, L361-371); TEACHER additionally mirrors to `teachers/{uid}`; STUDENT rejected. This is the core fix — it already exists locally.
2. Decide the fate of the Functions mirror: either port `updateOwnProfile` to `backend/functions/src` or formally retire the mirror (document that Render is canonical). Leaving a diverged mirror guarantees the emulator path stays broken.
3. No schema change needed: `address` already exists on `users` docs (string, ≤500 chars enforced server-side in working tree).

### 2.5 Firestore/security-rule changes required (Phase 2)

- Deploy the working-tree rules **together with** the backend: `users/students/teachers` client updates `if false` (working-tree `firestore.rules:135,210,237`). Deploying rules **before** the backend would break the currently-live direct-write paths entirely; deploying the backend **before** rules leaves a bypass window (Issue 5/6). Same-release deployment is required.
- Phase 2 must first read back the currently deployed ruleset and diff it against both HEAD and working-tree files (the 17 Dec snapshot may be stale) `[UNVERIFIED live today]`.

### 2.6 Production data migration needed?

**No data migration can recover the lost addresses** — values entered by ADMIN/PRINCIPAL users through the old UI were never written to Firestore (subject to (a) above), so they exist nowhere. Users must simply re-enter their home address after the fix. A read-only Phase 2 count of `users` docs that already have a non-empty `address` (from any other flow) is useful for communication but changes nothing. Phone numbers saved via the old path persist in `users.phone` and remain valid inputs to the new flow.

### 2.7 Testing procedure (Phase 2)

1. Unit: existing `backend/server/tests/profilePhone.test.js` (26/26 pass locally in this audit) — add cases: address-only change with unchanged valid phone; address-only change with legacy short phone in DB but phone field untouched (must succeed under diff-only payloads); ADMIN and PRINCIPAL each persist address across reload.
2. Emulator/integration: `updateOwnProfile` 401-without-token / 404-regression probe against staging backend; ADMIN, PRINCIPAL, TEACHER happy paths; STUDENT rejection (Issue 6).
3. Live smoke (approved test accounts only): change address as ADMIN and as PRINCIPAL, reload, log out/in, confirm persistence; confirm profile phone unchanged when only address edited; confirm the unauthenticated probe changes from 404 → 401 after deployment.

### 2.8 Potential security risks

- **Half-deployed state is the risk, not the fix:** live frontend + HEAD backend means profile writes fail confusingly; live HEAD rules still permit direct owner writes that bypass any future server policy if rules aren't deployed with the backend.
- If Phase 2 instead "quick-fixes" by adding `address` to the HEAD `users` rules `hasOnly` list, direct client writes would return and would bypass phone uniqueness (Issue 3) — do not do this.
- Address is PII: ensure it is never added to audit-log details (working-tree audit writes only field **names**, L418-431 — keep it that way), reports, or credential exports.

---

## 3. ISSUE 2 — STUDENTS CANNOT PROPERLY SEE THEIR OWN ASSIGNED TRADE ON THE TRADE PAGE

### 3.1 Root cause

**There are four compounding defects; none is fixed in the working tree** `[VERIFIED-CODE]` (`TradesPage.jsx`, `tradeService.js`, `authService.js` student branch and `TradeDetailPage.jsx` are all unmodified vs HEAD):

1. **TradesPage does not scope trades for students at all.** `TradesPage.jsx:221-224`: `visibleTrades` filters by `user.trades` **only when `isTeacher`**; for STUDENT (and ADMIN/PRINCIPAL) it renders **every** trade. A student therefore sees the whole trade catalogue with no indication which trade is theirs. (Firestore rules permit this: `trades` read = any ACTIVE user, `firestore.rules:254`.)
2. **The student profile never populates `trades`.** `authService.js:92-93` initialises `trades: []`; the teacher branch sets `profile.trades = profile.tradeId ? [profile.tradeId] : []` (L164), but the student branch (L96-141) sets only `profile.tradeId` (L133, correctly via backend `getStudent`) and never `trades`. Even a correctly-filtering page would find an empty list. (`ProfilePage.jsx:212` does display the raw `user.tradeId` code for students, so the profile page shows a bare code — not a trade name.)
3. **The student enrollment count reads the wrong document.** `tradeService.js:82-91`: for role `student` it does `getDoc(doc(db,'students', uid))` — the legacy UID-keyed read. Current student docs are keyed by `studentKey` with the UID in a field (see `authService.js:97-105` comment acknowledging exactly this failure mode for login, and `attendanceService.js` which was migrated to backend `getStudent` for the same reason). For every current-format student `ownSnap.exists()` is false → their own trade shows **0 enrolled**, and other trades also show 0 — so even the counts are meaningless.
4. **TradeDetailPage guards only teachers.** `TradeDetailPage.jsx:56-60` rejects non-assigned trades for `user.role === 'teacher'` only. A student can open **any** `/trades/:code` (direct URL), sees that trade's metadata, an enrollment stat of 0 (defect 3), and an attendance table containing at most their own single row when the trade happens to be theirs (`attendanceService.js:329-338` student branch returns `[ownRow]`, then L67 filters by trade) or an empty table otherwise — with `StatCard` "Students in trade" showing `currentEnrollment ?? rows.length` = `0 ?? …` = **0** even when their own row is present.

Assignment itself is sound `[VERIFIED-CODE]`: ADMIN-only `assignStudentToTrade`/`unassignStudent`/bulk-by-roll-range (server `handlers.js:5775+`, Functions mirror `assignStudentToTrade.ts`) transactionally set `students.tradeId/batchId` + recomputed `loginId` on student and user docs, audited. The data is there; the student-facing read path ignores/misreads it.

### 3.2 Exact affected files

| File | Location | Defect |
|---|---|---|
| `frontend/src/features/shared/trades/TradesPage.jsx` | L221-224 (visibility), L272-276 (teacher-only empty state), L304-309 (enrollment display) | No student scoping |
| `frontend/src/features/auth/services/authService.js` | L92-93, L133, L164 (teacher contrast) | Student `trades[]` never populated |
| `frontend/src/services/tradeService.js` | L82-91 | UID-keyed `students/{uid}` read for enrollment count |
| `frontend/src/features/shared/trades/TradeDetailPage.jsx` | L56-60 (guard), L63-68 (rows), L280 (stat) | No student guard; misleading stats |
| `frontend/src/services/attendanceService.js` | L329-338 | Returns own-row-only (correct for privacy, but TradeDetailPage misinterprets it as a roster) |
| `backend/firestore.rules` | L253-258 trades read; L197-204 students read | Trades readable by any active user (reference data — see risk note) |
| `backend/functions/src/students/{getStudent,assignStudentToTrade}.ts`, `backend/server/src/handlers.js` `getStudent`/`assignStudentToTrade` | — | Assignment + own-record retrieval are correct; **no change needed** except possibly a scoped trade-list endpoint (see §3.4) |

### 3.3 Frontend changes required (Phase 2)

1. `authService.js`: in the student branch set `profile.trades = profile.tradeId ? [profile.tradeId] : []` (mirror teacher L164). This also fixes any other current/future consumer of `user.trades`.
2. `TradesPage.jsx`: extend the existing teacher scoping to students — `visibleTrades` filtered to `user.trades` for student role; add a student empty state ("No trade is assigned to you yet. Please contact the Administrator.") mirroring the teacher one (L272-276); heading already has a teacher suffix pattern (L235) to mirror.
3. `TradeDetailPage.jsx`: add the student guard alongside the teacher guard (student may open only trade ∈ `user.trades`, else "Trade not found" card L103-113); for students, present the page as **their trade + their own attendance**, not a class roster (hide/rename roster stat or show own status only) — exact UX to be confirmed in Phase 2 approval, but it must not show "0 students / No students in this trade" for their own trade.
4. `tradeService.js`: replace the UID-keyed read with the already-cached profile (`getCachedProfile().tradeId` / session) or backend `getStudent` (pattern already used by `attendanceService`/`authService`); decide enrollment semantics for students (recommend: do not fabricate a count — show membership/"Your trade" rather than a number the student cannot verify under rules).

### 3.4 Backend changes required (Phase 2)

- **None strictly required** if the frontend fixes above are adopted: `getStudent` already returns the caller's own `tradeId` to a STUDENT (server `handlers.js:3593+`, Functions `getStudent.ts:55-61`), and assignment data is correct.
- Optional hardening: a server-scoped `listTradesForCaller` (student → own trade only) to replace client filtering, if the institute wants the guarantee enforced beyond the UI. Note the frontend currently lists trades via direct Firestore reads (`tradeService.getTrades`), so a backend endpoint is a bigger change — only do it if required by policy.

### 3.5 Firestore/security-rule changes required (Phase 2)

- **Recommended: none.** `trades` read-by-any-active-user exposes only catalogue/reference data (code, name, level, capacity, status) — the same data staff need. Tightening `list` rules per-student is fragile (Firestore `list` rules cannot evaluate `resource` per-document the way `get` can — the codebase documents this exact failure for students at `authService.js:101-104` and `firestore.rules` attendance comments). The sensitive data (other students' records/attendance) is already own-only via `students`/`attendance_records` rules + backend scoping, and Issue 2's leak is presentational, not data exposure. If policy nevertheless demands catalogue hiding, do it backend-side (§3.4), not in rules.

### 3.6 Production data migration needed?

**No.** `students.tradeId` is the source of truth and assignment writes it transactionally. Students with `tradeId === ""` are genuinely unassigned (visible in the Student Section's unassigned list for staff) — after the fix they will correctly see the "no trade assigned" state instead of every trade. No backfill is required; legacy UID-keyed student docs (if any remain) already resolve through `getStudent`.

### 3.7 Testing procedure (Phase 2)

1. Unit: profile mapping (student `trades[]` populated/empty), `TradesPage` visibility filter for student/teacher/admin, `tradeService` count replacement.
2. Emulator/e2e with seeded students: assigned student sees exactly 1 trade card (their code+name), direct URL to another trade → not-found card, own-trade detail shows own attendance status (not 0/empty roster), unassigned student sees empty-state message; teacher/admin/principal behaviour unchanged (regression).
3. Live smoke with an approved test student account after release.

### 3.8 Potential security risks

- Current state is **not a data leak** (students cannot read others' records/attendance — rules + backend enforce own-only), but it is an integrity/confusion risk: students can open any trade page and see fabricated-looking zeros, undermining trust in attendance display.
- If Phase 2 "fixes" counts by widening student read access to `students where tradeId == …`, that **would** become a real leak (peer PII/attendance). The fix must stay within: own `tradeId` from profile/`getStudent` + UI scoping. Do not add roster queries for STUDENT role.

---

## 4. ISSUE 5* — see §6 (ordering note)

*Issues are numbered as in the task brief in §§2–3 above (Issue 1 = address, Issue 2 = student trades). Sections below follow brief order: §4 = Issue 3 (phone), §5 = Issue 4 (singular "student"), §6 = Issue 5 (display-name), §7 = Issue 6 (student contact), §8 = Issue 7 (Get Credential).*

---

## 5. ISSUE 3 — GLOBALLY UNIQUE PHONE NUMBER FOR EVERY USER

### 5.1 Root cause

**Live production has no uniqueness (or format) enforcement anywhere** `[VERIFIED-CODE]`:
- HEAD server `optionalProfileFields` stores `phone` as a trimmed raw string; HEAD `provisionStudent`/`provisionTeacher`/`updateStudent`/`updateTeacher`/`updateExistingStudent` (bulk upsert) and the device-sync path all accept any string, any duplicates, across all roles.
- HEAD frontend profile writes went directly to Firestore (rules allow owner `phone` on `users`/`teachers`/`students`), bypassing the server entirely.
- The Functions mirror (`createStudent.ts`, `updateStudent.ts`, `createTeacher.ts`, `updateTeacher.ts`) likewise only trim-and-store.

**The working tree contains a substantially complete fix, undeployed** (§1.6): canonical normalization (7–15 digits), `phoneNormalized` mirror fields, transactional `phone_index/{digits}` reservations, and cross-collection legacy-scan conflict detection, wired into `updateOwnProfile`, `provisionStudent`, `provisionTeacher`, `updateStudent`, `updateTeacher`, `updateExistingStudent`. Local mock tests pass (26/26, §11). Remaining working-tree gaps found in this audit:

1. **Permanent deletions do not release reservations.** `releasePhoneNumber` is called only on rollback paths and when a number is replaced/cleared via `reservePhoneNumber`. `permanentDeleteStudent`/`permanentDeleteTeacher` (and principal deletion, if any) leave `phone_index/{digits}` owned by a deleted UID forever → that number can never be reused (transaction sees a foreign owner). Soft-delete retaining the reservation is defensible (record retained); permanent delete must release.
2. **Device-sync update path bypasses the policy.** `backend/server/src/attendanceSync.js:1521-1542` (student-master sync "update" action) writes `phone` (and mirrors to `users`) directly from the sync row without normalization/reservation, even though the create path in the same module correctly delegates to `provisionStudent`. A sync row can therefore still create duplicates post-fix.
3. **`provisionPrincipal` has no phone handling** (working tree `handlers.js:2124-2197` — principal docs are created with no `phone` field at all; `updatePrincipal` L2249-2295 accepts only name/status). Consistent with "no UI collects principal phone", but it means PRINCIPAL/ADMIN uniqueness depends entirely on the (undeployed) `updateOwnProfile`.
4. **Functions mirror has none of this** — if ever deployed/used via emulator path, uniqueness silently vanishes.
5. **Efficiency hazard:** `findPhoneConflict` does up to 3 full-collection legacy scans (`limit(5000)`) **per reservation**. At bulk-import scale (1,000 rows) this is thousands of extra reads and latency; after backfill (§5.5) the legacy scan should be removed/gated and the `phone_index` transaction + `phoneNormalized` query relied upon.
6. **Privacy/design note:** `phone_index` document IDs are the raw phone numbers. Rules deny client access (no match block), but numbers then appear as doc IDs in backups/exports/console. Hashing the doc ID (e.g. SHA-256) is materially cheaper to adopt **before** backfill than after.

### 5.2 Exact affected files

| File | Location | Relevance |
|---|---|---|
| `backend/server/src/handlers.js` | WT L116-273 (normalize/conflict/reserve/release/index); L374-388+384-408 (`updateOwnProfile` phone); L915-920, L1028-1029, L1042-1044 (`provisionStudent`); L1223, L1285, L1299 (`provisionTeacher`); L2790, L2807-2844 (`updateExistingStudent`); L5640s–5656 (`updateStudent`); L6136+–6152 (`updateTeacher`) | Canonical policy + all server flows (local only); deletion-release and principal gaps |
| `backend/server/src/attendanceSync.js` | L1143-1167 (sync field list incl. `phone`), L1484 (create via `provisionStudent` ✓), L1521-1542 (update writes phone directly ✗) | Sync update bypass |
| `backend/server/src/handlers.js` (HEAD) | `optionalProfileFields` HEAD ~L444; `provisionStudent` HEAD ~L686; `provisionTeacher` HEAD ~L926; `updateStudent` HEAD ~L5258; `updateTeacher` HEAD ~L5732 | Live behaviour: trim-only, no uniqueness |
| `backend/functions/src/students/{createStudent,updateStudent}.ts`, `teachers/{createTeacher,updateTeacher}.ts` | `phone` trim-and-store only | Mirror divergence |
| `frontend/src/features/shared/profile/ProfilePage.jsx` | L167 phone input; WT L101 payload | Only UI phone entry point in the app |
| `frontend/src/features/auth/services/authService.js` | WT L257-273 | Routes through server policy (local); HEAD wrote directly |
| `frontend/src/services/{studentService,teacherService}.js` | `studentService.js:190` (addition-request phone passthrough), `:81-82` (creation deliberately sends no phone); `teacherService.js` create/update payloads exclude phone/address entirely | Creation forms collect **no phone** for students/teachers/principals — phone today enters only via profile self-edit, bulk/sync import, and the (UI-unused) addition-request service field |
| `attendance-sync/student_master_sync.py` | L55 (column map), L212-213 (payload `phone`) | External ingestion path into `syncStudentMaster` |
| `backend/firestore.rules` | No `phone_index` match (default deny) in both versions | Correct — keep; uniqueness **cannot** be enforced in rules alone |
| `backend/firestore.indexes.json` | No composite needed: `phoneNormalized ==` is single-field; `phone_index` is doc-ID lookup | Backfill query needs no new composite index |

### 5.3 Frontend changes required (Phase 2)

1. Decide whether creation/edit forms should **collect phone** (currently student/teacher/principal forms don't). If yes: add phone inputs with light client format validation (digits/spaces/`+`/`-`/`.`/`()`, 7–15 digits) and server-error surfacing (`already-exists` → friendly "already registered to another user" — server message already exists, `handlers.js:205-210` WT). If no: phone remains profile/import-managed — uniqueness still enforced server-side whenever it is set.
2. ProfilePage: send only changed fields (§2.3) so address edits don't re-validate/reserve an unchanged phone.
3. No frontend change can enforce uniqueness by itself — do not attempt client-side uniqueness checks (racy, privacy-leaking enumeration).

### 5.4 Backend changes required (Phase 2)

1. Deploy working-tree policy (commit + Render deploy, §2.4).
2. Release reservations on **permanent** deletion (student/teacher/principal) in the same transaction/batch as the delete; keep reservation on soft-delete/deactivate (document the decision).
3. Route `attendanceSync.js` student-master **update** phone writes through the same normalize+reserve helpers (export them from `handlers.js` or a shared module; `attendanceSync` already receives `provisionStudent` by injection, L1382 — follow that pattern).
4. Add phone to `provisionPrincipal`/`updatePrincipal` **iff** Phase 2 decides principals' phones are captured there (else explicitly rely on `updateOwnProfile`).
5. Remove/gate the legacy full-collection scan after backfill; consider hashed `phone_index` doc IDs before backfill.
6. Mirror parity decision for `backend/functions` (port all of the above or retire the mirror — §2.4).

### 5.5 Firestore/security-rule changes required (Phase 2)

- Deploy working-tree rules with the backend (client profile writes denied — this is what forces all phone writes through the uniqueness policy). Keep `phone_index` without a match block (default deny); **never** add a client read rule for it (that would turn the index into a phone-enumeration oracle).
- Indexes: none new required (single-field equality + doc-ID lookup).

### 5.6 Production data migration needed?

**Yes — a backfill is required before/with deployment, and it is the most delicate part of Issue 3:**
1. For every non-empty phone in `users`, `students`, `teachers`: normalize; write `phoneNormalized` (robots: student/teacher docs **and** their `users` mirror — same person legitimately appears twice, keyed by UID); create `phone_index` reservation owned by that UID.
2. **Collision handling:** legacy duplicates (same normalized number, two different UIDs — entirely possible today) and un-normalizable legacy values (letters, <7 digits) cannot be auto-resolved. Phase 2 must produce a **conflict report for manual resolution** (contact the users, change one number) — never silently delete/overwrite a phone.
3. **Empty phones:** working-tree policy allows unlimited empties. If "every user must have a globally unique phone number" means *every user must have a phone*, that is a data-collection exercise (most students/teachers/principals currently have no phone on file because no form collects it) — **approval decision required** (§10). Recommend interpreting as "every non-empty phone number is globally unique" unless the institute confirms mandatory collection.
4. **`parentGuardianPhone`:** recommend **excluded** from uniqueness (one guardian may have several enrolled children; the field is not the user's own number). Needs explicit confirmation (§10) — the working-tree code already excludes it.
5. Sequencing: backfill script (Admin SDK, dry-run first, counts + conflict list) → resolve conflicts → deploy backend+rules → enable enforcement. The working-tree legacy-scan fallback means enforcement actually works even before backfill, but backfill removes the scan-skip race for pre-existing numbers and the per-call cost.

### 5.7 Testing procedure (Phase 2)

1. Unit (exists, passing locally): normalization matrix, cross-role legacy-format conflict, index transaction conflict, same-owner re-save, clear-and-release, concurrent same-number race (exactly one wins) — `backend/server/tests/profilePhone.test.js`.
2. Add tests: permanent-delete releases number for reuse; sync-master update path rejects duplicate; bulk import row with duplicate phone → per-row `already-exists`-style failure without aborting the batch; invalid-format phones rejected on every flow (create/update/import/sync/profile).
3. Emulator integration across roles (student phone vs teacher phone vs principal phone — all conflict with each other; same-person mirrors in `users`+role doc do not self-conflict).
4. Post-deploy live smoke with approved test accounts + unauthenticated `updateOwnProfile` probe (401 not 404).

### 5.8 Potential security risks

- **Uniqueness oracles:** conflict errors reveal "that number is registered" — acceptable for ADMIN-entered data and self-edit, but do not expose any *lookup-by-phone* API in Phase 2.
- **PII in identifiers:** raw numbers as `phone_index` doc IDs (see §5.1.6) — hash before backfill if possible.
- **Availability:** the legacy-scan design makes every phone write O(collection size ×3). At institute scale with bulk imports this can rate-limit/timeout imports — another reason to backfill and drop the scan.
- **Bypass via sync/direct paths:** until §5.4.2–3 land and rules deploy, duplicates remain creatable via `attendanceSync` updates and direct Firestore writes under HEAD rules.

---

## 6. ISSUE 4 — SINGULAR "student" (NOT "students") IN CREDENTIAL/PASSWORD FUNCTIONALITY

### 6.1 Root cause

The initial student password policy is a **hardcoded literal duplicated in four places**, and the working tree changed only the frontend/server halves:

HEAD (live backend + pre-19-Dec frontend) occurrences `[VERIFIED-CODE]` (HEAD line numbers):
1. `frontend/src/services/studentService.js:76-77` — synthetic password/confirm `'students'`.
2. `frontend/src/features/shared/students/StudentsPage.jsx:214` — post-creation modal displays `password: 'students'`; `:681` — form text "initial password policy: **students**".
3. `backend/server/src/handlers.js:253` — `resolveStudentCredentials` bulk/sync fallback `passwordForAuth: "students"` (comment L230).
4. `backend/server/src/handlers.js:2349` — `exportTradeCredentials` student rows `passwordPolicy: "students"` (rendered as the XLSX "Initial Password" column).

Working tree changes 1–4 to `'student'`/`"student"` (`studentService.js:76-77`, `StudentsPage.jsx:214,681,692`, `handlers.js:581,2711`) — the frontend half is **live**, the backend half is **not deployed**. The Functions mirror `createStudent.ts` contains no literal (it requires a supplied password ≥6 chars, satisfied by the frontend value), and its test fixture uses `"students"` as sample input only (`functions/tests/accountProvisioning.test.ts:326`, test data, not production).

**Live inconsistency today** `[VERIFIED-CODE]` (live frontend WT + live backend HEAD traced): students created singly via the UI since 19 Dec get Auth password `'student'` (frontend-supplied, backend uses supplied credentials); students created via bulk import / device sync get `'students'` (HEAD backend fallback); credential **sheets still print `students`** for everyone (HEAD export). The printed sheet is therefore wrong for UI-created students and right (for now) for bulk-created ones.

### 6.2 Exact affected files

| File | HEAD → working tree | Live today |
|---|---|---|
| `frontend/src/services/studentService.js:76-77` | `'students'` → `'student'` | Live = `'student'` ✓ |
| `frontend/src/features/shared/students/StudentsPage.jsx:214,681-692` | display/text → singular | Live = `'student'` ✓ |
| `backend/server/src/handlers.js:581` (`resolveStudentCredentials`) | `"students"` → `"student"` | **Live = `"students"` ✗** (bulk/sync creations) |
| `backend/server/src/handlers.js:2711` (`exportTradeCredentials`) | `"students"` → `"student"` | **Live = `"students"` ✗** (all sheets) |
| `backend/server/tests/credentials.test.js` | expectation updated in WT | Test only |
| `backend/functions/src/students/createStudent.ts` | no literal (supplied password) | n/a |
| `frontend/src/services/credentialExport.js`, `TradesPage.jsx:78`, `TradeDetailPage.jsx:94` | render `passwordPolicy` verbatim | Display follows backend value |

Out of scope (correctly unchanged): generic plural UI/collection names — route `/students`, collection `"students"`, "Students in trade", "Maximum 1000 students per import", etc. The brief scopes this issue to **credential/password terminology**.

### 6.3 Frontend changes required (Phase 2)

None further — working-tree frontend is deployed and correct. Phase 2 must simply ensure no reintroduction: consider centralising the policy in one exported constant (`studentService` + StudentsPage currently duplicate the literal) to prevent future drift. The modal/sheet text must never be changed ahead of the Auth-password decision in §6.5.

### 6.4 Backend changes required (Phase 2)

1. Deploy working-tree `handlers.js` changes (fallback + export policy → `"student"`). 
2. Longer term: single source of truth for the student/teacher policies on the server (both `resolveStudentCredentials` and `exportTradeCredentials` hardcode; teacher policy `"teacher"` at `handlers.js:2687` WT is the analogous constant).
3. The hard problem is **existing Auth users**, not code — see §6.5.

### 6.5 Firestore/security-rule changes required (Phase 2)

None. Passwords live in Firebase Auth, not Firestore; no rule can (or should) reference them. Note the student/teacher docs store **no** `passwordPolicy`/creation-source field (`provisionStudent` field list, `handlers.js:1003-1033` WT) — so Firestore alone cannot tell which policy a given existing student was created with.

### 6.6 Production data migration needed?

**Yes — an explicit decision, and the highest-risk item in this audit.** Existing STUDENT Auth passwords are a mixed population: UI-created before 19 Dec = `students`; UI-created since = `student`; bulk/sync-created = `students`. Passwords cannot be read back or inferred reliably (creation path can be guessed from email shape — synthetic `ROLL+TRADE@lmit.edu` vs fallback `student-{roll}@iti.edu` vs supplied — but guessing is not verification).

Mitigating fact `[VERIFIED-CODE]`: students cannot change their own passwords (ProfilePage change-password is ADMIN-only) and `adminResetPassword` refuses STUDENT targets — so virtually every student password is one of the two known policy values (the only exception would be legacy API callers who supplied a custom password directly to `createStudent`; the current UI never does).

Options for institute approval:
- **(Recommended) Coordinated reset:** one-off Admin SDK job sets every STUDENT user's password to `student`, in a maintenance window, *before* (or simultaneously with) deploying the singular-policy backend, with advance communication to students/teachers. Sheets then become truthful for everyone. This touches production Auth — **requires explicit approval** and is outside this audit's permissions.
- **(Not recommended) Display-only change:** deploy WT backend without resetting Auth → every pre-existing bulk-created student is locked out by the printed sheet. This is precisely the trap the current half-deployed state is falling into for UI-created students.

### 6.7 Testing procedure (Phase 2)

1. Unit: `credentials.test.js` (WT expectation `"student"`) — existing, passing locally.
2. Per creation path (UI single, `bulkImportStudents`, `syncStudentMaster`): create test student → sign in with Login ID + `student` succeeds; export that trade's sheet → Initial Password column = `student`; sign-in with `students` fails (post-reset population).
3. Regression: teacher policy (`teacher`) and principal flow (≥12) unaffected; audit log still written for exports.

### 6.8 Potential security risks

- **Lockout / shadow credentials:** distributing sheets that don't match Auth passwords drives password-sharing chaos and help-desk workarounds. Sequence matters more than code.
- The fixed, guessable initial password (`student`/`students`/`teacher`) is a known-weak pattern inherent to the current design: anyone who knows a Login ID (roll+trade, printed on sheets) knows the initial password until changed — and students **cannot** change it in-app. Phase 2 should at minimum surface this to the institute decision-makers (forced-change-on-first-login is not supported by the current Firebase email/password + custom-claim setup without further design). This audit does not change that posture; it only changes the literal.

---

## 7. ISSUE 5 — REMOVE DISPLAY-NAME EDITING FROM TEACHER AND STUDENT

### 7.1 Root cause

**HEAD (pre-fix) behaviour:** `[VERIFIED-CODE]` HEAD `ProfilePage.jsx:140-141` rendered the Display name input **unconditionally for every role**; `saveDisplayName` → HEAD `authService.js:233-249` called Firebase `updateProfile` + direct `updateDoc(users/{uid}, {name})`. HEAD rules allowed it: `users` owner `hasOnly(['name','phone','photoURL','updatedAt'])`, plus `teachers` owner `name` and `students` owner `name`. There was no server-side policy at all (no `updateOwnProfile` existed).

**Working tree (frontend live, backend/rules not deployed):** `ProfilePage.jsx:44-46,140-155` gates the UI with `canEditDisplayName = (isAdmin || isPrincipal) && can('profile.edit')`; working-tree server policy (`handlers.js:282-312`) allows `name` only for ADMIN/PRINCIPAL and rejects TEACHER (`permission-denied … not allowed to edit "name"`) and STUDENT (all fields denied). Unit tests pass locally (§11).

**Live enforcement gap today:** UI hiding **is** live, but `[REPORTED]` deployed HEAD rules still permit a TEACHER/STUDENT (or anyone with the signed-in user's token in devtools/console, or an old cached bundle) to write `name` directly to `users`/`teachers`/`students` docs via the Firestore client SDK, and the live backend has no `updateOwnProfile` to reject anything. So Issue 5 is **UI-fixed live, enforcement-unfixed live**.

Note on scope: ADMIN editing *other people's* names (`updateStudent`/`updateTeacher`/`updatePrincipal`, StudentsPage/TeacherFormModal/PrincipalFormModal/TradeDetailPage edit forms — all ADMIN-gated server-side) is administrator-managed naming, is **not** self-service display-name editing, and should be retained. `grep` confirms `ProfilePage`/`authService.updateDisplayName` are the only self-service display-name surfaces `[VERIFIED-CODE]`.

### 7.2 Exact affected files

| File | Location | Role |
|---|---|---|
| `frontend/src/features/shared/profile/ProfilePage.jsx` | HEAD L140-141 unconditional → WT L46, L140-155 ADMIN/PRINCIPAL only | UI fix (live) |
| `frontend/src/features/auth/services/authService.js` | HEAD L233-249 direct writes → WT L235-245 via `updateOwnProfile` (no client role guard — server enforces) | Transport fix (live frontend, dead backend) |
| `backend/server/src/handlers.js` | WT L282-312 field matrix + L349-359 name handling | Server enforcement (undeployed) |
| `backend/firestore.rules` | HEAD owner-name allowances → WT `allow update: if false` (users L135, students L210, teachers L237) | Direct-write enforcement (undeployed) `[UNVERIFIED live]` |
| `frontend/src/constants/permissions.js` | HEAD student had `profile.edit` → WT removed (L73) | Supporting signal; teacher correctly keeps `profile.edit` for contact edits |

### 7.3 Frontend changes required (Phase 2)

None essential — WT gating is live. Optional: add the role guard inside `updateDisplayName` for defence-in-depth (fail fast with a friendly message if a future UI bug renders the form for TEACHER/STUDENT); keep `saveDisplayName` unreachable for those roles rather than merely hidden.

### 7.4 Backend changes required (Phase 2)

Deploy WT `updateOwnProfile` field matrix (TEACHER: phone/address only; STUDENT: nothing). No other handler changes: ADMIN-managed renames via `updateStudent`/`updateTeacher`/`updatePrincipal` remain ADMIN-only and must stay.

### 7.5 Firestore/security-rule changes required (Phase 2)

Deploy WT rules with the backend (same release, §2.5). This is the layer that actually closes the direct-SDK bypass for `name` on all three collections. Verify with rules-emulator tests (`students.rules.test.ts`, `rulesClient.test.js` — both updated in WT) against the deployed ruleset read-back.

### 7.6 Production data migration needed?

**No.** Existing names are untouched; previously self-edited names simply persist as-is (renaming, if desired, is an ADMIN data correction, not a migration).

### 7.7 Testing procedure (Phase 2)

1. Unit: `profilePhone.test.js` field-matrix + TEACHER name-rejection cases (passing locally).
2. Emulator: as TEACHER and as STUDENT — UI shows no display-name editor; direct Firestore `updateDoc({name})` denied on `users`/`teachers`/`students`; `updateOwnProfile({name})` → permission-denied. As ADMIN/PRINCIPAL — self rename works and persists after backend deployment (regression for the live 404).
3. Live smoke with approved test accounts per role.

### 7.8 Potential security risks

- Display name is low-sensitivity, but unrestricted self-renaming undermines accountability (audit logs key on UID, display shows name — impersonation/confusion within a trade). The enforcement gap (HEAD rules live) means the UI fix alone must not be reported as "fixed" to auditors.
- Conversely, do **not** remove ADMIN/PRINCIPAL self-edit or ADMIN-managed renames while implementing this — scope creep breaks principal administration.

---

## 8. ISSUE 6 — STUDENT MUST NOT EDIT CONTACT DETAILS (FRIENDLY ERROR REQUIRED)

### 8.1 Root cause

**HEAD behaviour:** `[VERIFIED-CODE]` HEAD `ProfilePage.jsx:155-176` showed the full contact form to **all** roles, including extra student fields (date of birth, parent/Guardian phone, HEAD L162-165). HEAD `authService.js:258-287` wrote them directly: `users/{uid}` phone + `students/{uid}` `{phone,address,dateOfBirth,parentGuardianPhone}`. HEAD rules explicitly allowed exactly those student fields (`studentSelfEditableFields`). Two latent bugs compounded it: the frontend addressed `students/{uid}` while current docs are keyed by `studentKey` (batch update on a missing doc fails the whole batch for current-format students), and only non-empty fields were sent (silent no-ops dressed as success).

**Working tree:** `ProfilePage.jsx:50,160-199` — students get a **read-only** contact card with the friendly notice *"Your contact details are managed by the Administrator and cannot be edited here."* (plus read-only DOB/guardian phone); `authService.js:261-263` throws *"Students cannot edit their own profile or contact details. Contact the Administrator."*; server `assertSelfProfileFieldsAllowed` (`handlers.js:293-312`) rejects **every** field for STUDENT with the same friendly `permission-denied` message. This wording satisfies the "reasonable, user-friendly error" requirement at all three layers. Frontend half is live; backend + rules halves are not (§0).

### 8.2 Exact affected files

| File | Location | Role |
|---|---|---|
| `frontend/src/features/shared/profile/ProfilePage.jsx` | HEAD L155-176 (editable, all roles) → WT L47-50, L160-199 (read-only for student) | Friendly read-only UX (live) |
| `frontend/src/features/auth/services/authService.js` | HEAD L261-277 direct batch → WT L257-273 role guard + backend call | Client guard (live) |
| `backend/server/src/handlers.js` | WT L282-312 (`STUDENT: []`, friendly message L299-303) | Server enforcement (undeployed) |
| `backend/firestore.rules` | HEAD `studentSelfEditableFields` + student update allowance → WT L206-210 create/update `if false` | Direct-write enforcement (undeployed) `[UNVERIFIED live]` |
| `frontend/src/constants/permissions.js` | WT L70-73 student loses `profile.edit` | Supporting signal |
| `backend/server/src/handlers.js` `updateStudent` (ADMIN) | Admin path can still correct a student's phone/address (with WT phone reservation) | The intended correction channel — keep |

### 8.3 Frontend changes required (Phase 2)

None essential (WT is live). Ensure the read-only message remains visible (not just absence of inputs) — WT satisfies this. If Phase 2 adds diff-only payloads (§2.3), keep the student guard first line of defence.

### 8.4 Backend changes required (Phase 2)

Deploy WT `updateOwnProfile`. Confirm the STUDENT branch rejects **all** keys including `dateOfBirth`/`parentGuardianPhone` (WT code does — allowed list is empty, any key throws with the friendly message). No student-facing contact endpoint should be added; corrections flow through ADMIN `updateStudent`.

### 8.5 Firestore/security-rule changes required (Phase 2)

Deploy WT rules with backend (§2.5): deployed HEAD rules currently still allow student direct edits to `students` (name/phone/address/DOB/guardian phone) and `users` phone — the exact bypass Issue 6 exists to close. Rules-emulator tests in WT (`rulesClient.test.js`, `students.rules.test.ts`) assert these denials; they must be run against the ruleset read back from production before/after deployment.

### 8.6 Production data migration needed?

**No.** No fields move; students' existing contact values (whatever they self-edited under HEAD, where the UID-key bug allowed it) remain and become Administrator-managed from deployment onward.

### 8.7 Testing procedure (Phase 2)

1. Unit: `profilePhone.test.js` STUDENT-rejection case (passing locally) — extend to `dateOfBirth`/`parentGuardianPhone` keys explicitly.
2. Emulator: student UI read-only + friendly notice; student direct Firestore writes to `students`/`users` denied (403); student `updateOwnProfile` (any field) → friendly permission-denied message reaches the UI verbatim; ADMIN `updateStudent` correction still works (with phone uniqueness, Issue 3).
3. Live smoke: test student account confirms read-only card and no editable inputs.

### 8.8 Potential security risks

- **Bypass risk is the whole issue:** until WT rules deploy, a student with browser-console access can still edit `students/{ownDocId}` contact fields directly (HEAD rules, owner-via-`uid`-field clause). Treat "UI hidden" ≠ "fixed" in all sign-offs.
- Friendly-error wording must not leak distinctions (e.g. whether a phone is taken by another user — STUDENT never reaches phone validation server-side because the field check throws first; keep that ordering).

---

## 9. ISSUE 7 — ADD "GET CREDENTIAL" TO THE PRINCIPAL PAGE

### 9.1 Root cause / current state — with an interpretation decision required

**What exists today** `[VERIFIED-CODE]`:
- HEAD `PrincipalsPage.jsx` (route `/principals`, **ADMIN-only** via `RoleRoute` + sidebar roles `['admin']`): per-principal actions were **Edit** and **Reset password** — the latter a raw `window.prompt` (min 12 chars), then `adminResetPassword`, then a one-line notice. There was no credential display/copy affordance.
- Existing "Get Credential(s)" patterns elsewhere: StudentsPage post-creation one-time modal (memory-only, copy button); TradesPage/TradeDetailPage XLSX credential sheets (ADMIN/PRINCIPAL, audited) — note the PRINCIPAL **role** already has `credentials.export` for teacher/student sheets.
- Working tree `PrincipalsPage.jsx:156-166,212-321` (deployed frontend `[VERIFIED-LIVE]` — live JS contains `Get Credential`): renames the action to **Get Credential**, opens a modal explaining existing passwords cannot be viewed, requires entering+confirming a new ≥12-char password, calls `adminResetPassword`, then shows Name/Login ID/Password once with Copy, held only in component memory and cleared on close. The modal text states it is "restricted to ADMIN accounts" and the button remains inside the `principal.manage` (ADMIN-only) action column, on an ADMIN-only route; backend `adminResetPassword` is ADMIN-only (`handlers.js:2310-2337` WT; HEAD ~L1948-1972, min **8** chars live vs 12 in WT/frontend).

**Interpretation ambiguity (must be resolved at Phase 2 approval):**
- **(A) "PRINCIPAL page" = the Principals page (`/principals`), actor = ADMIN** — i.e. replace the prompt-reset with a proper Get Credential flow for issuing a principal's credential. This is what the working tree implements and what is already live in the frontend; it works live today against HEAD `adminResetPassword` (frontend enforces 12 chars client-side; server accepts ≥8 live, ≥12 after WT deployment).
- **(B) "PRINCIPAL page/role" = the PRINCIPAL user's own experience** — e.g. a principal viewing/getting their own credential. Today this is blocked at **every** layer: route is ADMIN-only, `principal.manage`/`password.reset` are ADMIN-only frontend permissions, backend requires ADMIN, and ProfilePage password change is ADMIN-only (a PRINCIPAL cannot even change their *own* password in-app). Implementing (B) is a deliberate security-policy change (who may reset a principal's password — self? another principal? admin?) and must not be inferred from the brief's wording.

This audit recommends **(A)** as the working-tree implementation matches the pre-existing Reset-password placement, the backend's ADMIN-only design, and the StudentsPage credential-modal pattern — but records (B) as an open approval question (§10). No code change in Phase 2 should widen access to PRINCIPAL-role password resets without explicit sign-off.

### 9.2 Exact affected files

| File | Location | Role |
|---|---|---|
| `frontend/src/features/shared/principals/PrincipalsPage.jsx` | HEAD `resetPassword` prompt → WT L13-37, L74-132, L156-166, L212-321 modal | The feature (frontend live) |
| `frontend/src/features/shared/principals/PrincipalFormModal.jsx` | Create/edit principal (name/email/password≥12) | Adjacent; creation already ≥12 both versions |
| `frontend/src/app/router/AppRouter.jsx` | L40 `/principals` ADMIN-only | Gate for interpretation (B) |
| `frontend/src/constants/permissions.js` | `principal.manage`/`password.reset` ADMIN-only (L28-39); PRINCIPAL has `credentials.export` only (L42-60) | Gate |
| `backend/server/src/handlers.js` | `adminResetPassword` WT L2310-2337 (ADMIN, ≥12 WT / ≥8 HEAD, refuses TEACHER/STUDENT targets, audited); `listPrincipals` L2228-2247 (ADMIN/PRINCIPAL read); `createPrincipal`/`provisionPrincipal` L2124-2202 (ADMIN, ≥12) | Backend (exists live; WT only raises min length 8→12) |
| `backend/functions/src/**` | No principal/credential handlers at all | Mirror gap (emulator path broken) |
| `frontend/src/features/shared/students/StudentsPage.jsx` L699-770, `frontend/src/utils/credentials.js`, `frontend/src/services/credentialExport.js` | Existing credential-display/export patterns to mirror | Reference implementations |

### 9.3 Frontend changes required (Phase 2)

- Interpretation (A): **none essential** — WT modal is deployed. Polish only: consider reusing `utils/credentials.js:buildCredentialText` instead of the page-local formatter (WT duplicates it as `buildPrincipalCredentialText`, L15-20) to keep one credential format.
- Interpretation (B): new route/permissions/UI for PRINCIPAL-role access — **do not implement without approval** (§9.1).

### 9.4 Backend changes required (Phase 2)

- Interpretation (A): deploy WT `adminResetPassword` (≥12 server-side, aligning with principal creation and the frontend). No new endpoint needed — Get Credential correctly means "set a new password and show it once", because Auth passwords are unreadable. Keep the TEACHER/STUDENT-target refusal and audit logging.
- Interpretation (B): would require a new authorisation design (e.g. PRINCIPAL may reset *own* password only, with current-password proof — cf. `authService.changePassword` reauthentication flow). Out of scope until approved.

### 9.5 Firestore/security-rule changes required (Phase 2)

None for (A): `adminResetPassword` runs via Admin SDK (rules-irrelevant), `users` reads already allow ADMIN/PRINCIPAL. For (B), rules would still not be the right layer (passwords are in Auth) — backend authorisation is.

### 9.6 Production data migration needed?

**No.** Issuing a credential changes one Auth password (audited); no Firestore fields change. Existing principals keep their passwords until an ADMIN issues a new credential under (A).

### 9.7 Testing procedure (Phase 2)

1. Unit: `adminResetPassword` validation (WT test exists: ≥12 enforced — passing locally in `profilePhone.test.js` run); target-role refusal matrix.
2. Emulator/e2e (A): ADMIN opens Get Credential for a test principal → mismatched/short passwords rejected client-side → valid issue → login with new password succeeds, old fails → `PASSWORD_RESET_ADMIN` audit entry → copy button content correct → dialog close clears state. PRINCIPAL/TEACHER/STUDENT: route 403 in UI and direct `adminResetPassword` call → permission-denied (regression guard for interpretation (A)).
3. Live smoke (A) with an approved test principal account.

### 9.8 Potential security risks

- **Account-takeover sensitivity:** whoever can issue a principal credential owns the principal account. The action must stay ADMIN-only, audited, and the password must remain memory-only/display-once (WT does this: no Firestore, no localStorage — verify no analytics/logging of the modal payload is ever added).
- Clipboard exposure: copied credentials sit in the OS clipboard — the WT warning text covers this; keep it.
- If interpretation (B) were implemented casually (PRINCIPAL resets *any* principal), one compromised principal account becomes a persistent-admin factory. Any (B) design must be self-only with reauthentication.

---

## 10. CROSS-CUTTING PHASE 2 SEQUENCING AND OPEN APPROVAL DECISIONS

**Recommended Phase 2 sequence (no code changed in this audit):**
1. Read back deployed Firestore rules + confirm Render deployed commit and (if it exists) Netlify site status; resolve the hosting discrepancy (§1.2).
2. Review/commit the 19-file working tree as the Phase 2 baseline (it is currently the *de facto* frontend production source but uncommitted — a single `git checkout`/clean would silently revert production behaviour on next hosting deploy).
3. Close the identified WT gaps: permanent-delete phone release (§5.4.2), sync-update phone routing (§5.4.3), diff-only profile payloads (§2.3), Functions-mirror decision (§2.4).
4. Issue 2 frontend fixes (§3.3) — independent, can land in the same release.
5. Phone backfill dry-run → conflict report → manual resolution → backfill (§5.6); decide hashed `phone_index` IDs beforehand.
6. Student-password decision (§6.6): if approved, coordinated Auth reset to `student` in a maintenance window, **then** deploy singular-policy backend.
7. **One coordinated deployment:** Render backend + Firestore rules + Hosting frontend together; verify with the unauthenticated probes (`updateOwnProfile` 404→401), asset-hash check, and per-role smoke tests (§§2.7, 5.7, 6.7, 7.7, 8.7, 9.7). Never deploy hosting alone again without backend/rules parity.

**Open decisions requiring approval:**
1. Issue 7 interpretation (A) ADMIN-on-Principals-page vs (B) PRINCIPAL-role access (§9.1).
2. Issue 3: mandatory phone for every user vs unique-when-present; `parentGuardianPhone` exclusion confirmation (§5.6).
3. Issue 4: coordinated STUDENT Auth password reset to `student` (§6.6) — production Auth change.
4. Functions mirror: port parity or retire (§2.4).
5. Netlify: confirm/disconnect/align any Netlify site (§1.2).
6. Student Trade page UX for own-trade detail (§3.3.3) and enrollment-count semantics (§3.3.4).

**Explicitly out of scope / untouched per brief:** Live Camera pages — **none exist in this repo** (no camera component found; `DashboardPage` `liveRecords` is a realtime attendance subscription variable, not video) `[VERIFIED-CODE]`; mobile WebView — no Capacitor/Cordova/WebView code in the repo (responsive CSS/drawer only; the WT `global.css`/`Sidebar`/`AppShell` changes are already part of the deployed build and were not modified by this audit) `[VERIFIED-CODE]`.

---

## 11. APPENDIX — EVIDENCE INDEX

**Live probes (unauthenticated, non-mutating, 19 Dec 2026):**
- `GET https://iti-attendance-backend.onrender.com/health` → 200, Firestore reachable.
- `POST /call/updateOwnProfile {data:{}}` → **404 NOT_FOUND** (handler absent live).
- `POST /call/exportTradeCredentials {data:{}}` → 401 UNAUTHENTICATED (handler present live; control proving the 404 is handler-specific, per `server.js:206-212` dispatch order).
- `GET https://iti-attendance-system-dd901.web.app/` (+ `firebaseapp.com`) → 200, asset `index-V0FBwNaT.js` = local hosting-public/dist build; live JS: `updateOwnProfile` ×4, `Get Credential` ×3, `'students'` ×0.

**Local test runs (mock-based, no production contact):**
- `backend/server`: `node --test tests/profilePhone.test.js tests/credentials.test.js` → **26 pass, 0 fail** (normalization, field matrix, updateOwnProfile per-role, phone conflicts incl. concurrency, reset-length).
- `frontend`: `node --test tests/profilePhase2.test.js tests/credentials.test.js tests/roles.test.js` → **23 pass, 0 fail**.

**Key reports relied upon:** `FIREBASE_HOSTING_DEPLOYMENT_REPORT.md` (19 Dec hosting deploy, frontend-only, no commit), `deployment-backup-20261217-182152/README.md` + `deployed-firestore.rules` + manifest (17 Dec rules read-back = HEAD), `PHASE2/3/4_FINAL_REPORT.md` (WT changes local-only), `STAGING_DEPLOYMENT_REPORT.md` (no staging project; production backend verified 200 at time of writing).

**Unverified items carried to Phase 2:** current live Firestore ruleset content (read-back needed); Render's exact deployed commit beyond the `updateOwnProfile` discriminator; any Netlify site; live Cloud Functions deployment (if any); live duplicate-phone counts; per-student actual Auth password population (§6.6); live ADMIN/PRINCIPAL account counts. No secrets, API keys, service-account material, or personal phone numbers are reproduced in this report; project ID and public URLs only.

*— End of Phase 1 audit. Stopping here per brief, awaiting approval before any Phase 2 changes.*
