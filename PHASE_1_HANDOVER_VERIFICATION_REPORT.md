# Phase 1 — Handover & Current-State Verification Report

_Date: 2026-12-22 · Mode: read-only inspection + local tests + live read-only probes. No code edits, no deploys, no production writes, no password resets._

## 1. Current Git status

- **Project root (verified):** `C:\Users\ADMIN\Documents\ITI-Attendance-Management-System-Git`
- **Branch:** `main`, **behind `origin/main` by 2** (not pulled — per instructions)
- **HEAD:** `10ff0a0` — "Full production deployment report: Render a866ed6 live, Hosting CpFzG74Z live, rules verified, indexes deployed, phone migration applied after conflict cleared, live tests 24/24; Functions blocked on Blaze billing"
- **Remote:** `https://github.com/kadira87078-design/ITI-Attendance-Management-System` (no `.git` suffix in actual config)
- **Working tree:** 47 modified tracked files (Kilo's uncommitted work: functions + server handlers/authz, frontend auth/session/holidays-adjacent pages, `firestore.rules`, many tests) plus many untracked files (Phase/Kilo reports, Playwright/debug scripts under `backend/server/scripts/`, `backend/auth-users-backup.json`, `backend/server/bundle.js`, `deployment-backup-20261217-182152/`, demo xlsx files).
  - ⚠️ Untracked backup/script files must **not** be committed as-is; `auth-users-backup.json` was not opened.
- **Key divergence:** This clone (`10ff0a0` + local mods) is **not** the same lineage as the OneDrive clone (`59167df`/`f28f271`). The live Render backend behaves like the latter (see §4), so "source here" ≠ "deployed backend" today.

## 2. Summary of Kilo Code's existing work (verified in tree)

- Implemented/present: email + Login-ID login (frontend `Login.jsx` → backend `resolveUsername`), role-specific profiles (`admins/principals/teachers/students` in session resolution), `login_id_registry` concept in backend, phone uniqueness (`phone_index`), trade/teacher/student CRUD + assignments (backend handlers + Functions), attendance (manual + sync/RFID), holiday requests workflow, shared role-gated pages for all roles.
- Large uncommitted diff (47 files, +2681/−1414) touching auth, provisioning, rules, and tests — preserved untouched in Phase 1.
- Debug scripts exist: `backend/server/scripts/test-trade-creation.js`, `comprehensive-test.js`, `playwright-login-test.js`, `test-live-login*.cjs`, etc.
  - ⚠️ `test-trade-creation.js` / `comprehensive-test.js` **reset the production ADMIN password** (hard-coded test password, `auth.updateUser` on `T23gEp8ex5UT8wHvYEbmpdcRzYe2`) and create a real `TESTT` trade. **Do not run them** without explicit approval; they were inspected, not executed.

## 3. Production state (read-only evidence)

### Live site / backend (browser + fetch probes)
- `https://iti-attendance-system-dd901.web.app/login` loads (HTTP 200); bundle `index-DWkoG2iF.js`; login form present; no console errors on login page.
- `GET https://iti-attendance-backend.onrender.com/` → 200 `{status:"ok", checks:{firestore:"reachable"}}`.
- `POST /call/resolveUsername` (fake id) → 401 generic "Invalid username or password" (handler exists).
- `POST /call/listHolidays` (unauthenticated) → 401 "Authentication required" (handler exists).
- `POST /call/verifyLoginId` (fake/admin ids) → 404 "Login ID not found: …" (handler exists on deployed backend; not used by this frontend).

### Firebase (Admin SDK read-only; SA file at `C:\secrets\iti-attendance-system-dd901-firebase-adminsdk-fbsvc-f0c6b43dd3.json`, project_id verified `iti-attendance-system-dd901`, contents never printed)
- **Current ADMIN** `admin@iti-attendance.edu` (UID `T23gEp8ex5UT8wHvYEbmpdcRzYe2`): Auth enabled, custom claim `role:"ADMIN"`; profile in **both** `admins/{uid}` (loginId=`admin@iti-attendance.edu`, status ACTIVE) and legacy `users/{uid}` (loginId=`admin@LMTI`, status ACTIVE). ⚠️ loginId inconsistency between the two docs.
- **Old ADMIN** `admin@1234.com` (UID `uXkvnuzWCAbvWueKncEJZTSsBrl2`): Auth enabled, claim `role:"ADMIN"`; **no profile document in `admins` or `users`** (found read-only; left untouched per safety rule).
- **Collections (counts):** `Trades` = **14** docs (`PP`, `VV`, `TESTT`, `TEST0017`…`TEST7521`); `trades` = **0**; `admins` = 1; `users` = 1; `students`/`Students`/`teachers`/`Teachers`/`principals`/`Principals` = **0 each**; `login_id_registry` = **0**.

## 4. Issue A — Trade not appearing in frontend: ROOT CAUSE (verified)

**Collection-name mismatch between the deployed backend and the deployed frontend.**

1. Live frontend `tradeService.getTrades()` reads Firestore directly: `collection(db, "trades")` (lowercase) — confirmed in live bundle `index-DWkoG2iF.js` and in `frontend/src/services/tradeService.js:51`.
2. Production data lives in **`Trades`** (capital): 14 documents, lowercase `trades` is empty (read-only Admin SDK counts above).
3. The deployed Render backend is **not** this clone's `10ff0a0` code: this clone has no `verifyLoginId` handler at all, yet production responds from `verifyLoginId` with the other lineage's message. That lineage writes trades via `tradeCollection() = "Trades"`.
4. Therefore: create via live UI → backend (Admin SDK, bypasses rules) writes `Trades/{CODE}` → success banner → frontend list reads `trades` → empty. Refresh/navigate-away cannot fix it. Status filters, doc-ID mapping, and stale state are **not** the cause (TradesPage calls `getTrades()` with no status; docs carry `code`+`status:"ACTIVE"`).
5. Why Kilo reported Trade PASS: the Playwright scripts assert the success banner after submit; they never assert the new trade is visible in the list after create/refresh. `TESTT` from those runs is sitting in capital `Trades` today — direct evidence.
6. Contributing fragility (secondary): `getTrades()` also queries `students` for enrollment counts inside the same `try` — under HEAD rules (`isActive()` → legacy `users/{uid}.status`) a denied count query would fail the whole list. The current ADMIN does have an ACTIVE `users` doc, so for ADMIN the primary cause is the collection name; for other roles the rules path can independently empty the list. HEAD `backend/firestore.rules` gates `/trades` reads on `isActive()` (legacy `users` lookup); the working-tree rules (Kilo, undeployed) rewrite this to token-role checks — **deployed rules were not changed in Phase 1**.

## 5. Issue B — Teacher creation Trade dropdown: ROOT CAUSE

- `AssignmentsPage` **does** pass trades: `load()` awaits `tradeService.getTrades()` in `Promise.all` and renders `<TeacherFormModal trades={trades} …>` (line 325). The modal itself correctly renders `trades.map(...)` options.
- Real causes, in order: (1) upstream `getTrades()` returns `[]` because of the `trades` vs `Trades` mismatch in §4 — the dropdown is empty because the list is empty; (2) `Promise.all` coupling — if `getTeachers`/`listAssignments`/`listPrincipals` rejects, `setTrades` is never reached even if trades loaded; (3) "Add Teacher" button opens the modal immediately (`setShowTeacherForm(true)`, no await/refetch), so opening during/after a failed load shows the empty state with no error affordance inside the modal.
- Kilo's "not awaited" diagnosis is only the third, minor part. Fixing the collection mismatch + decoupling loads is required; merely awaiting in the modal is not sufficient.

## 6. Issue C — Student creation Trade dropdown: ROOT CAUSE (independently verified)

- Different page, partially different mechanism: `StudentsPage.load()` uses `Promise.all([studentService.getStudents(), tradeService.getTrades()])` (lines 97–100); `openCreate()` (lines 163–170) does **not** refetch trades — it relies entirely on the mount-time load.
- So: (1) same upstream empty `trades` (lowercase) result → empty dropdown; (2) additionally, if `getStudents()` fails, the `Promise.all` rejects and `setTrades` is never called — trade dropdown empties because of an unrelated student-list failure. This coupling is StudentsPage-specific and must be fixed separately from AssignmentsPage.

## 7. Current test results (re-run locally in Phase 1)

| Suite | Result (actual, this session) |
|---|---|
| Backend Express server (`backend/server`, `node --test`) | **205 pass / 0 fail** (53 suites) |
| Cloud Functions (`backend/functions`, jest) | **237 pass / 18 skipped** (20 passed suites, 3 skipped) |
| Functions TypeScript (`tsc --noEmit`) | **Exit 0** (no errors output) |
| Frontend (`node --test`) | **106 pass / 0 fail** (27 suites) |
| Live Playwright | **NOT RUN** — existing scripts reset the production ADMIN password and create production trades; unsafe under current instructions. Kilo's 3/7 is **not reproduced**, only noted. |

Totals match Kilo's report exactly (548 passing + 18 skipped). Note: green unit tests use mocks/fakes and do not cover the deployed cross-collection mismatch.

## 8. Missing / unverified functionality

- **Role-specific modules:** `frontend/src/features/{principal,teacher,student}/pages/` contain only `.gitkeep`. All role UX goes through shared pages + `RoleRoute`/permissions — there are no dedicated Principal/Teacher/Student dashboards to verify; shared `DashboardPage` behaviour per role was **not** live-verified (no usable ADMIN password in this session; Kilo scripts reset it — not run).
- **Principal/Teacher/Student production data:** none exists (`principals/teachers/students` + capital variants all count 0; `login_id_registry` = 0), so Principal/Teacher/Student login + permission flows are **NOT TESTED** live. Auth users exist (e.g. `listUsers` sample shows non-admin emails) without role profiles in the checked collections.
- **Holidays:** college holidays are browser-`sessionStorage` only (`holidayService.js` lines 1–6, 21–29; TODO to move to Firestore `holidays`). Holiday *requests* backend/rules exist; end-to-end approval **not live-verified**.
- **Audit logs:** no frontend route/UI; permissions deny all roles; HEAD rules `allow read: if false` on `audit_logs`. Backend `listAuditLogs` handler exists server-side only. Admin viewer genuinely missing.
- **Attendance:** depends on teacher/student/trade assignments that do not exist in production yet — **NOT TESTED** end-to-end.
- **Session role resolution (secondary defect spotted):** working-tree `frontend/src/firebase/session.js` returns `normalizeRole(snap.data()?.role)` on the first existing role-profile doc; approved profiles may carry no `role` field, yielding `null` instead of continuing/mapping collection→role (cached profile/custom claims usually mask this).

## 9. Exact recommended next steps (Phase 2, pending approval)

1. **Decide the single canonical trades collection name** (evidence favours aligning code to deployed data or migrating data — your call; do not do both blindly). Recommended: make frontend reads, Render backend writes, Functions, and rules all use the same name, verified against production (`Trades` has the 14 live docs; `trades` has 0). Any data migration needs a separate approved, backed-up plan — none performed here.
2. **Reconcile the two clones/lineages before further deploys:** this clone is behind origin by 2 and its `HEAD` is not what's on Render. Confirm which commit is the deployment source of truth; do not push/deploy from a divergent tree.
3. **Decouple page loads:** replace `Promise.all` coupling in `AssignmentsPage`/`StudentsPage` (independent `try/catch`, set trades even if other lists fail); make modal open await/refetch trades and show loading/error/empty states inside the modal.
4. **Harden `getTrades()`:** enrollment-count query must not fail the trade list (degrade counts to 0 on error, as TradesPage already does for day-stats).
5. **Rules alignment (separate approval):** deployed HEAD rules resolve activity via legacy `users/{uid}`; working-tree rules are token-based but contain defects (e.g. `admins`/`principals` read requires own-UID only). Review + test rules locally/emulator before any deployment. No rules were changed in Phase 1.
6. **Create test accounts only via approved workflows** after (1)–(3): verify ADMIN login (current account preserved), then Principal/Teacher/Student creation, assignments, attendance, holidays — with a **safe** Playwright harness that does not reset the real ADMIN password or create unlabelled production trades.
7. **Then** proceed Phase 3–7 (Principal/Teacher/Student modules, holidays→Firestore decision, audit viewer design) per your plan.

## 10. Safety compliance (Phase 1)

No source edits, no Git writes, no deployments, no production writes, no password resets, no account/document deletions or modifications. Production access was read-only (Admin SDK GET/counts/list; backend probes with fake identifiers). Existing ADMIN accounts verified present and left unchanged. Kilo scripts inspected but **not executed**.
