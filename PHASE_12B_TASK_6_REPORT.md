# Phase 12B — Task 6 Report: Trade Listing Backend Integration Fix

Project: ITI Attendance Management System
Project root: `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
Branch/HEAD: `main` @ `10ff0a0` (unchanged)
Date: 2026-12-22
Status: **PASS**

## 1. Root cause

`tradeService.getTrades()` performed direct Client-SDK reads: `collection(db,'Trades')` plus a `Students` enrollment-count query (`where('tradeId','in',…)`), with teacher scope from a direct `teacher_assignments` read (`utils/teacherScope.js`). The approved deny-by-default rules (`backend/firestore.rules`) cannot prove `list` queries for `Students` (role/scope conditions reference unbound variables), so listing rejected with *"Null value error. for 'list'"*, trade dropdowns stayed empty, and the Assign page additionally failed with *"No matching allow statements"* from `assignmentService`'s direct read of the excluded legacy `teacher_assignments` collection. Confirmed live in Task 5A browser E2E. No backend `listTrades` callable existed to fall back on.

## 2. Backend callable implementation

New trusted callables in `backend/server/src/handlers.js` (registered in both export maps, existing callable transport `{data} -> {result}`, existing `HttpError` envelope):

- **`listTrades`** — any ACTIVE authenticated user (`ctx.requireAnyAuthenticated()`, same visibility as the former rules-based Trades read). Optional `status` filter validated against ACTIVE/INACTIVE/SUSPENDED and honored **only for ADMIN/PRINCIPAL** (exact previous hybrid behaviour preserved). Returns `{trades: [...], total}` where each trade carries its stored fields plus server-computed `currentEnrollment`, scoped per caller:
  - ADMIN/PRINCIPAL: exact counts (server-side aggregation over `Students.tradeId`; counts only, no student data returned).
  - TEACHER: exact counts only for trades in the teacher's assignment scope (`getTeacherScope`), 0 elsewhere.
  - STUDENT: 1 for their own profile trade, 0 elsewhere.
  Malformed/partial trade documents are tolerated (returned as stored with `id` + count 0). Frontend-supplied counts/roles are never trusted (counts computed server-side; role from verified token/profile).
- **`listTeacherAssignments`** — ADMIN/PRINCIPAL only (mirrors the Assign page's approved access; mutations remain ADMIN-only). Returns `{assignments: [{id, teacherUid, tradeId, batchId, createdAt ISO|null}], total}` read through the backend from the retained legacy `teacher_assignments` collection.
- `scopes.js` one-line compatibility fix: `snapshot.forEach` → `(snapshot.docs || []).forEach` (identical on the real SDK; enables the isolated test shim). No behaviour change.

## 3. Authorization verification

- Inspected approved matrix first (`frontend/src/constants/permissions.js`: all roles hold trade view; PRINCIPAL read-only; backend write handlers ADMIN-gated) — **no permissions were granted or changed**. `listTrades` requires an authenticated ACTIVE profile (same as the old rules read); status filtering remains ADMIN/PRINCIPAL-only as before; `listTeacherAssignments` rejects TEACHER/STUDENT with `permission-denied` (unit-tested).
- Firestore rules **unchanged** (deny-by-default preserved; no broad reads introduced — all new reads go through the Admin SDK backend). Nine-collection architecture untouched; `backend/functions/` untouched.

## 4. Frontend consumers updated

- `frontend/src/services/tradeService.js`: `getTrades(status)` now calls `callFunction('listTrades', …)` and maps the response (interface preserved, incl. status validation and `getTradeByCode`). All direct Firestore imports/queries removed. Consumers automatically fixed: StudentsPage (trade dropdown), TeacherFormModal via AssignmentsPage, TradesPage, TradeDetailPage, TeachersPage, StudentDetailPage, RequestsPage, reportService.
- `frontend/src/services/assignmentService.js`: `listAssignments()` now calls `listTeacherAssignments` (interface preserved).
- Left in place (now unused, preserved per scope): `frontend/src/utils/teacherScope.js` direct-read helper — no longer imported by tradeService; deletion not performed in this task.
- Existing page loading/error/empty states are preserved (pages already render Loader/error banners; failures now surface as normalized backend errors instead of rules errors).

## 5. Trade listing and enrollment-count behaviour

Unchanged semantics, new transport: ADMIN/PRINCIPAL exact counts; TEACHER assigned-trades counts; STUDENT own-trade count of 1; status filter ADMIN/PRINCIPAL-only. Browser-verified: Trades page shows `ELEC – SR / Electrical / 0/50 enrolled` (later 1 student enrolled), Students/Teacher dropdowns populate with `ELEC — Electrical`, Assign page loads without the allow-statements error and lists the created teacher assignment.

## 6. Security-rule impact

None. `backend/firestore.rules`, `firestore.indexes.json`, and `storage.rules` are untouched (verified by git diff scope). The fix removes the frontend's need for direct `Trades`/`Students`/`teacher_assignments` reads in these paths rather than relaxing rules.

## 7. Tests and exact results

New backend tests (`profilePhone.test.js`, "Task 6" suite): authorized admin listing with exact counts + response shape; unauthenticated rejection; teacher assigned-only counts; student own-trade count; status filter (principal honored / student ignored / invalid rejected); empty collection + malformed trade doc tolerance; `listTeacherAssignments` admin/principal allowed, teacher denied.
New frontend tests (`tradeListing.test.js`): tradeService uses `listTrades` callable with zero direct Firestore imports; assignmentService uses its callable; no service performs direct Trades reads; StudentsPage/Teacher/Assign/Trades consumers and loading/error states present. One pre-existing assertion updated (`phoneAndTrades.test.js` student-enrollment fallback → callable contract).

| Suite | Result |
|---|---|
| Focused backend (`profilePhone` incl. Task 6) | 54/54 pass |
| Focused frontend (`tradeListing`, `phoneAndTrades`, `creationWorkflow`) | 24/24 pass |
| Full backend suite | **229/229 pass, 0 fail** (222 prior + 7 new) |
| Full frontend suite | **119/119 pass, 0 fail** (113 prior + 6 new; 1 updated) |
| Frontend production build | **success** (`✓ built in 9.51s`) |

## 8. Emulator verification evidence (Step 6)

Isolated stack (`demo-iti` emulators, backend forced to emulator hosts + `FIREBASE_PROJECT_ID=demo-iti`, frontend `VITE_FIREBASE_EMULATOR_PROJECT_ID=demo-iti`, backend URL local) — **actual browser verification** (in-app Chromium):
1. Admin UI login → dashboard ✅
2. Trade created via UI; **Trades page lists ELEC with enrollment count** (previously errored) ✅ screenshot
3. Students page: trade dropdown contains `ELEC — Electrical`; created roll `9921` student via UI → credential dialog `9921ELEC@LMIT` ✅ (dialog screenshot; copy action exercised — clipboard API unavailable in this browser context, graceful fallback message shown; Done clears credentials)
4. Assign page loads without allow error; Add Teacher dropdown contains ELEC; created teacher via UI → dialog `ELEC15062026@LMIT` ✅ (screenshot; copy fallback as above; Done clears)
5. Logout → student UI login → **Student Dashboard** ✅ (screenshot); logout → teacher UI login → **Teacher Dashboard** (shows 1 trade / 1 student) ✅ (screenshot); final logout → login page ✅
6. Persistence (Admin SDK reads): `Students/{accountUid}` + `Teachers/{accountUid}` profiles exist with correct `loginId`, no `password`/`uid` fields (`createdAt,email,isActive,loginId,name,phone,rollNumber,tradeId,updatedAt` / teacher equivalent); both registry entries map `accountUid` to the correct Auth UIDs; roles STUDENT/TEACHER ✅
7. Cleanup: only this run's emulator records deleted (profiles, registry ×3, Trades/ELEC, phone_index ×2, teacher_assignments, admin profile) and Auth users deleted; verified absent. 4 audit-log documents from this run remain in the disposable in-memory emulator dataset (targeted ones removed; dataset discarded on emulator stop). Processes stopped; no listeners remain.
8. Rules unchanged (git diff shows no rules/indexes/storage files).

## 9. Build results

Frontend production build: **success** (9.51s, pre-existing chunking warnings only).

## 10. Files changed

- `backend/server/src/handlers.js` — new `listTrades` + `listTeacherAssignments` callables, registered.
- `backend/server/src/scopes.js` — `snapshot.docs` iteration compatibility (behaviour-neutral).
- `frontend/src/services/tradeService.js` — backend-callable listing; direct Firestore reads removed.
- `frontend/src/services/assignmentService.js` — backend-callable assignment listing.
- `backend/server/tests/profilePhone.test.js` — Task 6 backend suite (+imports).
- `frontend/tests/tradeListing.test.js` — new frontend suite.
- `frontend/tests/phoneAndTrades.test.js` — one assertion updated to the callable contract.
- This report.

## 11. Git state before and after

- Before: branch `main`, HEAD `10ff0a0`, staged: none; 56 short-status entries.
- After: branch/HEAD unchanged; staged: none; 58 entries measured before this report (+ report). No commit/push; all pre-existing user changes preserved.

## 12. Remaining limitations

1. Backend enrollment counting reads the `Students` collection server-side per listing (adequate at current scale; consistent with existing backend scan patterns in this codebase). A query-count aggregation would be an optimization, out of scope.
2. `utils/teacherScope.js` (now unused) remains in the tree per preservation scope; a future cleanup can delete it once confirmed unreferenced.
3. Clipboard copy in the in-app browser falls back to manual-select messaging (no clipboard permission in that context); the copy code path is identical to the students dialog pattern verified in Task 4 unit tests.
4. Background `listHolidays` 401 console noise (observed in Task 5A) is unrelated to this fix and unchanged.

## 13. Final status

**PASS** — Trade listing and enrollment counts now flow through trusted backend callables with preserved authorization semantics; all suites pass (229 backend / 119 frontend), build succeeds, and the previously blocked browser flows (trade dropdowns, student/teacher UI creation with credential dialogs, role logins/dashboards, Assign page) are verified end-to-end in the isolated emulator with scoped cleanup. No production changes or deployment occurred.
