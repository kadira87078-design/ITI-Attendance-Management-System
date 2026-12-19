# PHASE 2.1 — PRODUCTION DEPLOYMENT READINESS AUDIT (STRICT READ-ONLY)

- **Project:** ITI Attendance Management System · Firebase `iti-attendance-system-dd901`
- **Inputs:** `PHASE_1_SEVEN_ISSUES_AUDIT.md`, `PHASE_2_IMPLEMENTATION_REPORT.md`, working tree at HEAD `a9db359` + uncommitted Phase 2 changes
- **Date:** 19 December 2026 · **Mode:** read-only — no files modified (except this report), no deploys, no production writes. Live probes were unauthenticated, empty-payload, non-mutating (`401` vs `404` handler-existence discrimination per `backend/server/server.js:206-212`, plus `/health`). The phone migration was **not** executed against any real project (only its refusal gates and unit tests were exercised).

## VERDICT: NOT READY TO DEPLOY AS-IS — 3 code/process blockers + deployment-order correction

The seven fixes are present and tested locally, but deploying the current tree in the Phase 2 report's original order would (a) break creations during the backend-first gap, and (b) leave a trade-visibility case-sensitivity defect and migration-script weaknesses unaddressed. Blockers B1–B3 below are small, well-defined fixes; §9 gives the corrected sequence.

| # | Check | Result |
|---|---|---|
| 1 | All seven fixes present in final working tree | **PASS** (with Blocker B2 caveat on Issue 2 case handling) |
| 2 | Git status / modified + untracked inventory | **PASS** (inventoried §2) — but tree is **uncommitted = Blocker B1** |
| 3 | Production Render API contract vs new frontend | **PASS with expected gap**: only `updateOwnProfile` missing live (404); all other Phase-2 endpoints exist live (401 unauthenticated). Payload compatibility requires frontend-first ordering (B3-order) |
| 4 | Firestore rules changes + effect per role | **PASS** (analysed §4; emulator-verified in Phase 2) — live ruleset still needs read-back before deploy |
| 5 | Phone migration (dry-run, duplicates, missing, index conflicts, UID ownership, rollback) | **PARTIAL FAIL — Blocker B3**: safety gates PASS; dry-run cannot see existing `phone_index` conflicts; UID fallback flaw; no automated rollback |
| 6 | Permanent deletion + phone-index release | **PASS** (student+teacher; documented retry edge) |
| 7 | Student trade queries vs actual doc structure | **PARTIAL FAIL — Blocker B2**: structure matches except `tradeId` case canonicalization |
| 8 | `adminResetPassword` cannot target unintended user | **PASS** (minor hardening noted) |
| 9 | Deployment dependencies + order | **FAIL as written in Phase 2 report §9** — corrected sequence in §8/§9 of this report |
| 10 | Breaking changes for existing users | **PASS** (inventoried §10; all are intended policy tightenings with mitigations) |

---

## 1. CHECK 1 — ALL SEVEN FIXES PRESENT IN FINAL WORKING TREE: PASS (B2 caveat)

| Issue | Evidence in current tree |
|---|---|
| 1 Address | `authService.js:280` `callFunction('updateOwnProfile', payload)`; `ProfilePage.jsx` diff-only payload + `contactUnchanged` disable; `handlers.js` `updateOwnProfile` ADMIN/PRINCIPAL address → `users/{uid}` (Phase 2 report §2). Tests: address-only persistence test passes |
| 2 Trades | `authService.js:145` **and** `:169` `profile.trades = profile.tradeId ? [profile.tradeId] : []` (student+teacher); `TradesPage.jsx` `isStudent` scoping (`myTrades = isTeacher \|\| isStudent …`, "Your assigned trade", student empty-state); `tradeService.js` cached-profile/`getStudent` fallback (no `students/{uid}` read remains); `TradeDetailPage.jsx` `(teacher \|\| student)` guard + "Your attendance" KPI. **Caveat B2 §7** |
| 3 Phone | `handlers.js:148` `requirePhoneNumber`, `:159` `STUDENT_CONTACT_MESSAGE` const, `requirePhone: true` at `:2789` (createStudent), `:2796` (createTeacher), `:3086` (bulk), `:4766` (addition approval), `:935/:1242` provision-level, `:2170` principal; `attendanceSync.js` sync reserve path; `releasePhoneNumber(snapshot.phone…)` `:3407/:3633`; forms collect phone (`StudentsPage`, `TeacherFormModal`, `PrincipalFormModal`, `RequestsPage`), `frontend/src/utils/phone.js` new |
| 4 `student` | `handlers.js:595` `passwordForAuth: "student"`, `:2767` `passwordPolicy: "student"` (teacher `:2743` unchanged); frontend `studentService.js`/`StudentsPage.jsx` singular (Phase 2). Residual `'students'` grep hits in `frontend/src` are only collection/route keys (`Sidebar.jsx:18-62`, `tradeService.js:67`, `attendanceService.js:113/166/286`, `authService.js:119` legacy fallback read) — not passwords |
| 5 Display name | `ProfilePage` `canEditDisplayName` ADMIN/PRINCIPAL only; `authService.updateDisplayName(name, role)` guard; server matrix TEACHER excludes `name`, STUDENT `[]` (`handlers.js` `SELF_PROFILE_EDITABLE_FIELDS`); rules deny client updates |
| 6 Student contact | Exact message at `authService.js:273`, `handlers.js:159/:317`, `ProfilePage` read-only notice; server rejects every key for STUDENT |
| 7 Get Credential | `PrincipalsPage.jsx` Get Credential modal (ADMIN-only `principal.manage`, `adminResetPassword`, ≥12 + confirm, memory-only); `handlers.js:2366-2393` `adminResetPassword` |

Re-verified this audit: `node --test tests/phoneMigration.test.js tests/profilePhone.test.js` → **24 pass**.

## 2. CHECK 2 — GIT STATUS INVENTORY: PASS (tree uncommitted = BLOCKER B1)

HEAD `a9db359` (= `origin/main` tracking ref). **27 tracked files modified** (19 pre-existing Phase 1–4 working-tree changes + 8 Phase 2 (baseline-diff) files: `backend/server/src/attendanceSync.js`, `backend/server/tests/sync.test.js`, `frontend/src/features/shared/assignments/AssignmentsPage.jsx`, `…/teachers/TeacherFormModal.jsx`, `…/trades/TradesPage.jsx`, `frontend/src/services/teacherService.js`, `frontend/src/services/tradeService.js`, `frontend/src/features/shared/principals/PrincipalFormModal.jsx`) — full list in `PHASE_2_IMPLEMENTATION_REPORT.md §1`. **Untracked (Phase 2 relevant):** `PHASE_1_SEVEN_ISSUES_AUDIT.md`, `PHASE_2_IMPLEMENTATION_REPORT.md`, this report, `backend/server/scripts/phone-uniqueness-migration.cjs`, `backend/server/tests/{phoneMigration,profilePhone}.test.js`, `frontend/src/utils/phone.js`, `frontend/tests/{phoneAndTrades,profilePhase2}.test.js`, `docs/legacy-student-credentials-procedure.md`. **Untracked pre-existing / not Phase 2:** `FIREBASE_HOSTING_DEPLOYMENT_REPORT.md`, `PHASE2/3/4_FINAL_REPORT.md`, `STAGING_DEPLOYMENT_REPORT.md`, `attendance-sync/demo_*.xlsx`, `attendance-sync/tests/test_sync_state.py`, `bootstrap-emulator-*.cjs` (×4), `deployment-backup-20261217-182152/`, `login-principal*.json`, `test-principal.json`.

**B1 (blocker):** Render deploys from git (`backend/server/render.yaml`, Git-connected) — the Phase 2 backend **cannot deploy until the tree is committed** (and pushed, if Render auto-deploys on push). Hosting deploy likewise uses a manual `frontend/dist → backend/hosting-public` copy (no sync script exists in repo — only `backend/firebase.json:33` declares the public dir). Commit hygiene: review the full diff (incl. pre-existing unrelated layout/CSS changes from §1b of the Phase 2 report) before committing; do not commit the untracked `login-principal*.json`/`test-principal.json` or xlsx artifacts without inspection (they were pre-existing and untouched by Phase 2).

## 3. CHECK 3 — PRODUCTION RENDER CONTRACT vs NEW FRONTEND: PASS (one expected 404)

Live probes today (`POST /call/<name>` `{data:{}}`, no token; 401 = handler exists+auth required, 404 = absent):

`updateOwnProfile` **404** · `createStudent, createTeacher, createPrincipal, updatePrincipal, listPrincipals, bulkImportStudents, syncStudentMaster, previewStudentMasterSync, studentAdditionRequest, approveStudentAdditionRequest, permanentDeleteStudent, permanentDeleteTeacher, adminResetPassword, exportTradeCredentials, getStudent, updateStudent, updateTeacher` all **401**. `/health` 200.

Interpretation:
- Every Phase 2 endpoint **except `updateOwnProfile`** already exists in the live (HEAD) backend, so the new frontend's calls (principal CRUD incl. new `phone` fields, credential export/reset, sync, addition workflow) reach a compatible handler today. Old backend tolerates extra payload fields (`phone` on createStudent/createTeacher is stored raw by HEAD `optionalProfileFields`; on `createPrincipal` it is ignored — see gap risk in §8).
- `updateOwnProfile` 404 is the known pre-deployment gap (Issue 1 root cause (b)); it resolves only when the Phase 2 backend deploys. No other contract break exists.
- **Payload tightenings are backend-side behaviour changes, not shape breaks:** `requirePhone` (createStudent/createTeacher/bulk/sync/principal/addition), `adminResetPassword` ≥12 (live ≥8), sync-create phone requirement. The new frontend satisfies all of them (forms collect phone; modal enforces 12). The **currently deployed** frontend (Dec 19 build) satisfies none of the phone requirements — hence frontend-first ordering (B-order, §8) is mandatory: deploy new hosting **before** Render, in a short maintenance window, so no creation call ever hits a phone-requiring backend without a phone in the payload.
- Response contracts unchanged: `{result}` / `{error:{status,message}}` envelope (`server.js`), error codes unchanged; new `already-exists` phone conflicts map to the existing friendly message (`handlers.js` `phoneConflictError`).

## 4. CHECK 4 — FIRESTORE RULES CHANGES + EFFECT PER ROLE: PASS (live read-back still required)

Diff: deployed snapshot (`deployment-backup-20261217-182152/deployed-firestore.rules`, 343 lines, read back 17 Dec) → working tree (340 lines): **+28 / −31 lines**, confined to profile-write policy + new `phone_index` block. Nothing else changes (reads, attendance, trades, batches, holiday/addition requests, device collections identical).

| Collection | HEAD (deployed snapshot) effect | Working-tree effect |
|---|---|---|
| `users/{uid}` update | Owner ACTIVE: `name,phone,photoURL` (+ADMIN any non-status/role change) | **Denied for everyone** (`if false`) |
| `students/{id}` update | Owner (uid-keyed or `uid`-field match): `name,phone,address,dateOfBirth,parentGuardianPhone` | **Denied for everyone** |
| `teachers/{id}` update | Owner: `name,phone,address` | **Denied for everyone** |
| `phone_index/{id}` | No match block (default deny) | Explicit deny read+write (unchanged effect, now future-proof) |

Per-role practical effect: ADMIN/PRINCIPAL profile writes move exclusively to `updateOwnProfile` (Admin SDK bypasses rules) — no capability loss. TEACHER keeps phone/address self-service **via backend only**; direct writes (incl. name) denied. STUDENT loses all direct writes (intended, Issues 5/6). Reads are unchanged for every role.

Frontend direct-write inventory: the **only** client write left in `frontend/src` is `authService.ensureUserProfile` `setDoc` (`authService.js:307`), executed only when the `users` doc is absent, as ADMIN creating TEACHER/STUDENT profiles after backend provisioning — still permitted by the retained `users` create rule (ADMIN, role TEACHER/STUDENT, valid status, timestamps). No other `setDoc/updateDoc/addDoc/deleteDoc/writeBatch` exists in the frontend. **No read path breaks.** `[UNVERIFIED]` Live ruleset today was not re-read in this audit (no credentials/gcloud used); the 17 Dec snapshot + "unchanged" hosting report are the evidence. Pre-deploy step: read back deployed rules and diff — expect exactly the +28/−31 above; any other drift must be reconciled first. Emulator verification of WT rules: Phase 2 `rulesClient` 11/11 + Functions rules suites 18/18 (WT rules loaded by emulator).

## 5. CHECK 5 — PHONE MIGRATION SCRIPT: PARTIAL FAIL (BLOCKER B3)

Script: `backend/server/scripts/phone-uniqueness-migration.cjs`. Verified gates (executed this audit): no-env run → `Refusing to start…` exit 2; `--apply` without `ITI_PHONE_MIGRATION_APPLY=1` → exit 2. Both refusals occur **before** `require("../src/admin")` (`:176-177` lazy), so no Firebase contact occurs on those paths. Planner unit tests 5/5 (included in the 24 above).

| Sub-check | Result | Evidence |
|---|---|---|
| Dry-run behaviour | **PASS** | Default mode: reads `users/students/teachers`, plans, writes local JSON report, returns at `:207-215` with zero Firestore writes. Note: a production dry-run is still a full read of 3 collections (cost/privacy — run in window, protect report). Also note report file is written even in dry-run (local FS only) |
| Existing duplicate detection | **PASS** | Cross-owner duplicates → `conflicts` (never auto-resolved); divergent mirrors per owner → `divergent`; invalid formats → `invalid`; all unit-tested |
| Missing phone numbers | **PASS** | Owners/docs with blank/absent phone → `missing` lists; no numbers invented; `parentGuardianPhone` not read |
| Existing `phone_index` conflicts | **FAIL (visibility)** | Planner never reads `phone_index`. A pre-existing foreign-owned index doc for a planned phone is invisible in the dry-run report; apply-time transaction discovers it and **skips without overwriting** (safe) but logs only an ephemeral JSON line — not counted in the apply summary (`reserved/alreadyReserved/mirrored` at `:217-219`) and not written to the report. **Fix before apply:** read `phone_index` in dry-run, merge into plan (`index-conflicts`), count skips in summary/report |
| UID ownership verification | **FAIL (fallback flaw)** | `ownerUidOf` (`:63-69`) falls back to **document ID** when `data.uid` is absent. For current-format students the doc ID is `studentKey`, not the Auth UID → migration would create `phone_index` owned by `studentKey`. Later, that owner's own `reservePhoneNumber(authUid)` transaction sees a foreign owner (`studentKey ≠ authUid`) and **rejects their own number** (self-lockout on next profile/import save). Normal docs carry `uid`, so exposure = legacy/broken docs only — but they must be surfaced, not silently mis-owned. **Fix:** treat missing-`uid` student docs as report-only `unresolved-owner` entries (skip reservation) or resolve via `users` lookup; also assert `users` doc `uid == doc.id` |
| Rollback strategy | **FAIL (no automated rollback)** | Script has no rollback mode. Additive-only writes make manual rollback possible (delete created `phone_index` docs per pre-apply report; `phoneNormalized` fields are inert to old code), but identification relies on the pre-apply report file. **Fix:** record applied reservations in the report (post-apply section) or add `--rollback=report.json` that deletes index docs **only where uid matches the report** |

Additional robustness note: apply loop has no per-item fault isolation — one failing doc update (e.g. concurrently deleted doc) aborts remaining reservations mid-run (safe but incomplete; re-running is idempotent, so operationally recoverable). Recommend per-reservation try/catch with failures collected into the report.

**Safety properties that DO hold:** never overwrites a foreign index entry (transaction owner check `:222-235`); never rewrites raw `phone`; re-runnable/idempotent; env gates proven above. B3 is a script-hardening fix (small, planner-testable), not a redesign.

## 6. CHECK 6 — PERMANENT DELETION + PHONE RELEASE: PASS (one documented edge)

- Student (`handlers.js:3403-3408`): after Auth removal succeeds, `releasePhoneNumber(snapshot.phone, authUid)`; snapshot prefers student doc, falls back to user doc (built at `:3364`-ish from both reads). Teacher (`:3630-3634`): same with `trimmedUid`. `releasePhoneNumber` deletes the index doc only when `uid` matches (`:220-231` region) — never touches another user's entry.
- Failure ordering is correct: Firestore docs → Auth → release → success audit. On Auth-delete failure the partial-failure audit fires and **no release occurs** (account still exists).
- Edge (accepted, documented Phase 2 §8.6): if Auth deletion fails after docs are gone, a retry finds empty snapshots → `snapshot.phone` absent → index entry orphaned until migration/manual cleanup. No principal/admin permanent-delete handler exists (disable-only via `updatePrincipal`/`enableDisableUser`), so no release path is needed there; soft-deletes intentionally retain reservations.
- Deletion remains reference-blocked by existing plans (unchanged); phone release adds no new deletion permission.

## 7. CHECK 7 — STUDENT TRADE QUERIES vs ACTUAL DOCUMENT STRUCTURE: PARTIAL FAIL (BLOCKER B2)

Structure (verified in code): `students/{studentKey}` with `uid`, `tradeId` (string code, `""` unassigned), `batchId`, `rollNumber`, `loginId`; `trades/{CODE}` doc IDs are upper-case codes (`createTrade` normalizes code, `handlers.js:1374`).

Query paths after Phase 2:
- Own trade: backend `getStudent` (resolves by UID or doc ID) returns stored `tradeId` → `profile.tradeId`/`profile.trades` → TradesPage filter `myTrades.includes(trade.code)` (exact string) and TradeDetailPage guard (exact). **Exact-match is case-sensitive.**
- Storage canonicalization is inconsistent: `assignStudentToTrade` stores `tradeDoc.id` (canonical, `:5848` region) ✓; but `provisionStudent` stores `tradeId.trim()` **original case** (`:1030`, existence-checked against `.toUpperCase()` doc at `:948`), `updateStudent` stores `String(tradeId).trim()` (`:5649`), bulk upsert likewise preserves case (`:2851`). UI select values are canonical codes, so UI-created/assigned records are correct; **bulk-import/sync rows or direct-API calls with lower-case trade codes store lower-case `tradeId`** → those students get the "no trade assigned" empty state and TradeDetailPage 404 despite being assigned (same failure family as the original bug, narrower population).
- Enrollment counts: admin/principal/teacher branches query `students where tradeId in [doc IDs]` — same case sensitivity for counts (teacher scope IDs come from `teacher_assignments`, canonical) — counts for lower-case-stored students undercount regardless of role. Student branch now derives the single own-trade count from profile/`getStudent` (no student-collection query) ✓.
- Privacy: student paths never query other students; `attendanceService` student branch returns own row only ✓.

**B2 fix (pre-deploy, pick one/both, ~3 lines + tests):** (preferred) canonicalize at write time — store `tradeDoc.id` in `provisionStudent`/`updateStudent`/`updateExistingStudent`; and/or make frontend comparisons case-insensitive (`toUpperCase()` on both sides in TradesPage filter + TradeDetailPage guard + `profile.trades`). Backend canonicalization alone leaves already-stored lower-case docs broken; frontend-insensitive alone leaves server count queries undercounting. Recommend **both**, plus a one-off read-only count of `students` whose `tradeId` is non-empty and not upper-case (during the migration dry-run window) with normalization in the same maintenance window if any are found.

## 8. CHECK 8 — `adminResetPassword` TARGET BINDING: PASS (minor hardening)

`handlers.js:2366-2393`: caller must be ADMIN (`requireAdmin`, Bearer-verified, ACTIVE); `targetUid` required, trimmed; target `users/{uid}` must exist (else `not-found` — a random Auth UID cannot be targeted); role re-read **at reset time** from the target doc and TEACHER/STUDENT refused (`assertAdminPasswordResetAllowed` `:2353-2364`); new password ≥12 (Phase 2 code; live still ≥8 until deploy); audit records actor+target (never the password); response `{uid, reset:true}` echoes no secret. Frontend binding: `PrincipalsPage` issues only for the selected `listPrincipals` row (`uid` = users doc ID where `role==PRINCIPAL`), echoing that principal's name/Login ID in the modal before/after issue — the credential shown is the password the admin just typed for that row, held in memory only.

Minor findings (non-blocking): (i) allowlist gap — a users doc with **missing/unknown role** passes the TEACHER/STUDENT deny-list (such an account cannot pass `getCallerUser` role validation for sign-in anyway, but an explicit ADMIN/PRINCIPAL allowlist is cleaner); (ii) an ADMIN may reset their **own** password through this endpoint (no self-target block) — acceptable for the Get-Credential use case, keep audited; (iii) `updateUser({password})` does not revoke existing sessions/tokens (pre-existing Firebase behaviour for all resets here) — note for incident response.

## 9. CHECK 9 — DEPLOYMENT DEPENDENCIES & ORDER: FAIL AS-IS → CORRECTED SEQUENCE

Dependencies verified from repo: Render env (dashboard-managed, `sync:false` in `render.yaml`: `GOOGLE_APPLICATION_CREDENTIALS` secret file validated by `admin.js:35-64`, `ALLOWED_ORIGINS` with safe default incl. both hosting domains `server.js:33`, `FIREBASE_PROJECT_ID` defaulting to prod, `PORT` injected); Firebase CLI login for rules/hosting deploys (operator-side, not in repo); manual `dist → hosting-public` sync (no script); `.env.production` already points at the Render URL. **Unverifiable from repo:** actual Render env values, Netlify site existence, live ruleset — all flagged in Phase 1 and still open; treat as pre-flight checklist items, §10.

**Why Phase 2 report §9 order (backend → migration → rules → hosting) is unsafe as written:** the live frontend builds creations **without** `phone`; a phone-requiring backend deployed first breaks student/teacher/principal creation until hosting follows. Conversely rules-before-backend would lock profile writes. Corrected sequence:

1. **Fix B2 + B3 script hardening** (§5/§7), re-run tests; review full diff; **commit** (B1). Decide Netlify (disconnect or align — do not leave a stale second frontend).
2. **Pre-flight reads (no writes):** read back deployed Firestore rules (diff expect §4); confirm Render env/secret file presence in dashboard; confirm CLI project `iti-attendance-system-dd901`.
3. **Migration dry-run** (production read, approved window): review `conflicts/divergent/invalid/missing` **and new `index-conflicts/unresolved-owner` output**; resolve duplicate-owner conflicts manually via ADMIN flows; count lower-case `tradeId` students (B2 data check). Do not apply yet.
4. **Deploy frontend hosting first** (sync fresh build to `hosting-public`, `--only hosting`): new forms send `phone` (old backend stores it raw on student/teacher; harmless), trades fixes are client-side, `updateOwnProfile` still 404 exactly as today (no regression). *Gap risk in this step:* principals created via old backend in the gap won't have phone stored — use a maintenance window and create no principals until step 5.
5. **Deploy Render backend immediately after** (same window): verify `/health` 200; unauthenticated `updateOwnProfile` probe flips **404 → 401**; all other probes stay 401.
6. **Apply phone migration** (`ITI_PHONE_MIGRATION_APPLY=1 --apply`): backfill non-conflicted reservations + `phoneNormalized`; re-run dry-run to confirm zero new reservations; archive report securely.
7. **Deploy Firestore rules** (`--only firestore:rules`); read back and diff against committed file (expect §4 diff only vs snapshot).
8. **Smoke tests** (approved test accounts, per role): §10 list in Phase 2 report §9.8 — incl. student-only-own-trade incl. a lower-case-tradeId case if any existed, address persistence across reload, duplicate-phone rejection, Get Credential end-to-end, sync preview with/without phone.
9. Monitor Render logs/audit for first-hour errors (esp. `updateOwnProfile`, bulk/sync row invalids).

## 10. CHECK 10 — BREAKING CHANGES FOR EXISTING USERS: PASS (inventoried, all intended)

| Change | Who is affected | Mitigation |
|---|---|---|
| Phone required on createStudent/createTeacher/createPrincipal (+bulk/sync/addition) | Any old cached frontend or direct API caller creating users without `phone` → `invalid-argument` | Frontend-first order (§9); new forms collect phone. Sync operators: Phone column now mandatory for **new** rows (per-row invalid, preview-visible) |
| Approval of pre-Phase-2 addition requests lacking phone fails | PRINCIPAL approving legacy pending requests | Re-submit request with phone (new form field) |
| `students`/`teachers`/`users` direct client writes denied (rules) | Old cached bundles doing direct profile writes (name/phone/address/DOB/guardian) → 403 until refresh to new frontend (backend-routed) by design; `ensureUserProfile` create path unaffected (ADMIN, TEACHER/STUDENT) | Deploy rules only after backend+frontend (§9); hard-refresh comms |
| `adminResetPassword` min 8 → 12 | Direct API callers using 8–11 chars (frontend already enforces 12) | Intended strengthening |
| StudentsPage/Teacher edit with legacy invalid-format phone on file | ADMIN edits via those forms now client+server-blocked until phone corrected (TradeDetailPage edit path unaffected — sends no phone) | Correct phone in the same edit; documented |
| Students see only own trade; TradeDetail roster → own attendance | STUDENT users (intended behaviour change) | Communicate; unassigned students see guidance empty-state |
| Student self-service contact/DOB/guardian edits removed | STUDENT users (intended) | Exact friendly message; ADMIN correction path |
| Display-name self-edit removed (TEACHER/STUDENT) | Those roles (intended) | ADMIN-managed renames remain |
| Credential sheets print `student` for legacy students whose Auth password is still `students` | Staff distributing sheets to pre-Phase-2 bulk-created students | `docs/legacy-student-credentials-procedure.md` first-try procedure; **no passwords changed** |

No change to: existing UIDs, attendance, enrollments/trade assignments (except B2 case-normalization if adopted), teacher/student records, login IDs, or any Auth passwords. Existing users **without** phones keep signing in normally (phone is not a login factor).

---

## UNRESOLVED BLOCKERS (must clear before production deployment)

- **B1 — Uncommitted tree.** Commit (and push if Render auto-deploys) after full-diff review; exclude pre-existing untracked artifacts (`login-principal*.json`, xlsx) pending inspection. Hosting needs its manual `dist→hosting-public` sync regardless.
- **B2 — `tradeId` case canonicalization.** Backend stores caller-case `tradeId` in provision/update/bulk paths while frontend visibility/guards and count queries compare exact strings to canonical trade codes. Fix write-time canonicalization + frontend case-insensitive compare; count affected legacy docs in the dry-run window.
- **B3 — Migration script hardening.** Add `phone_index` pre-read (`index-conflicts` in dry-run + apply summary counting foreign skips), fix `ownerUidOf` fallback (report `unresolved-owner`, never reserve under a non-Auth UID), fault-isolate apply loop, and record applied reservations for rollback. Re-run planner tests after fix.
- **Order correction (process blocker):** adopt §9 sequence (hosting → backend → migration apply → rules) in a maintenance window; Phase 2 report §9 order must not be used verbatim.
- **Pre-flight verifications (cannot be done from repo):** live rules read-back diff; Render dashboard env/secret-file presence; Netlify site existence/status; Firebase CLI project + permissions for the operator.

## ROLLBACK PROCEDURES

Reverse-order, per layer (full detail in Phase 2 report §10):
1. **Hosting:** redeploy previous `hosting-public` assets (`--only hosting`). If rolling back beyond the maintenance window, pair with rules rollback (next) because old bundles direct-write profiles.
2. **Rules:** redeploy previous ruleset — restore `firestore.rules` from commit `a9db359` in a scratch checkout, `firebase deploy --only firestore:rules`, read back to confirm. (Re-opens direct owner writes; only within a full rollback.)
3. **Backend:** Render redeploy of previous commit / git revert; verify `/health` + probes (`updateOwnProfile` back to 404 expected on old code). `phoneNormalized` fields and `phone_index` docs are ignored by old backend — harmless to leave.
4. **Phone migration:** no automated rollback (B3 fix adds report-based identification). Manual: delete `phone_index` docs created by the applied run (identifiable from the pre-apply report's `reservations`, owner-checked), optionally unset `phoneNormalized`. Raw `phone` values were never rewritten, so data rollback is complete without touching user docs.
5. **Auth passwords:** nothing to roll back — Phase 2 changed none.

After any rollback: re-run smoke checks (per-role profile save, trade visibility, creation without phone works again on old stack), re-probe `/call/updateOwnProfile`, and read back the live ruleset.

*— End of Phase 2.1 readiness audit. Read-only; stopping here awaiting approval.*
