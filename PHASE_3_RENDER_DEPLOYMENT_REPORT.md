# PHASE 3 — RENDER BACKEND DEPLOYMENT REPORT

- **Date:** 2026-12-19 · **Service:** existing Render web service `iti-attendance-backend` (`backend/server/render.yaml`, rootDir `backend/server`) — no second service created
- **Trigger:** push of commit `c1d2531` to `origin/main` (Git-connected auto-deploy, verified by behaviour change below)
- **Status: DEPLOYED AND VERIFIED**

## Pre-deployment verification
- Full backend server suite: **173 pass, 0 fail**; Functions `tsc --noEmit` exit 0, Jest 226 passed/18 skipped; frontend 96 pass + build success (see Phase 2.2 report).
- All seven fixes present in the pushed tree (Phase 2.1 Check 1 re-verified with B2/B3 additions).
- API surface: all Phase-2 handlers registered in the dispatcher (`handlers.js` exports + `handlers.handlers` map, incl. `updateOwnProfile`).

## Deployment verification (actual live responses)
Immediately after push, unauthenticated probes (empty `{data:{}}`, no token — handler-existence discrimination per `server.js` dispatch order):

- Before deploy completes: `GET /health` 200, `POST /call/updateOwnProfile` → **404** (old code).
- On re-poll (~20–40 s later): `updateOwnProfile` → **401** (new code live).
- Full re-check of all 18 Phase-2 endpoints — `updateOwnProfile, createStudent, createTeacher, createPrincipal, updatePrincipal, listPrincipals, bulkImportStudents, syncStudentMaster, previewStudentMasterSync, studentAdditionRequest, approveStudentAdditionRequest, permanentDeleteStudent, permanentDeleteTeacher, adminResetPassword, exportTradeCredentials, getStudent, updateStudent, updateTeacher` — **all 401** (authenticated-required, correctly rejecting unauthenticated calls), **0 non-401, 0 HTTP 500**.
- `GET /health` → `200 {"status":"ok","checks":{"firestore":"reachable"}}`.

## Post-deployment behaviour verification
Covered live in Phase 6 with controlled test accounts: `updateOwnProfile` role matrix, phone uniqueness/conflict/required/concurrent (409), credential policy `student`, `adminResetPassword` role rules (403 for PRINCIPAL caller and STUDENT target), student cross-read denial — all as documented in `PHASE_6_LIVE_FUNCTIONAL_TEST_REPORT.md`.

## Files changed
Backend code arrived via commit `c1d2531` (see Phase 2.2 report). No Render dashboard settings were modified by this session; existing env/secret-file configuration was used as-is (values never inspected beyond presence required by the app's own startup validation, which passed).

## Remaining issues
- Known deployment-order gap (by approved sequence): between backend-live and hosting-live, the previously deployed frontend could not create users without phones; closed by Phase 5 hosting deployment in the same session. No creation failures were reported by probes; existing users were unaffected throughout.

## Rollback
Render dashboard → redeploy previous commit `a9db359` (or `git revert c1d2531` + push). Verify `/health` 200 and probe behaviour returns to prior codes. Data written by new backend (normalized phones, audit entries) is backward-compatible and ignored by old code.
