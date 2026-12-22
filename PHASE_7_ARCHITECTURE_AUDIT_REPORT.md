# Phase 7 — Architecture & Integration Readiness Audit

Audit-only. No source, rules, configuration, schema, lockfile, data, or Auth changes were made.

## 1. Confirmed project path

- Project root: `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
- Frontend: `frontend/` (Vite/React, `firebase ^13.5.0`)
- Active backend: `backend/server/` (Express, `server.js` listens on `PORT||8081`, callable-style dispatch at `/call/:name` and emulator-style `/:projectId/:region/:name`)
- Legacy parallel backend: `backend/functions/` (TypeScript Cloud Functions, see §2)
- Firebase: project `iti-attendance-system-dd901`, `(default)` Firestore database; emulator config in `backend/firebase.json` (auth 9099, firestore 8080, functions 5001, storage 9199)

## 2. Functions Emulator root cause (CONFIRMED FACTS)

- `backend/firebase.json:2-6` declares `functions.source = "functions"`, runtime `nodejs20`. **The directory exists** (`backend/functions/src/index.ts` plus ~30 modules). The Phase 6 report's statement that it was missing was **incorrect** — Phase 6 deliberately started only `--only auth,firestore,storage`, so the Functions emulator was never attempted.
- `backend/functions/package.json`: `main = lib/index.js`, build = `tsc`. **`lib/` does not exist and `node_modules` is absent**, so the Functions emulator cannot start until dependencies are installed and the TypeScript is built. That — not a missing directory — is the immediate blocker.
- The actual production-style backend used by the frontend (`VITE_BACKEND_API_URL` / emulator callable transport) is the **Express server in `backend/server`**, whose route shape deliberately mimics callable/emulator paths (`server.js:296-314`). It is *not* a Firebase Functions codebase and cannot be loaded by the Functions emulator as-is.
- The TypeScript codebase in `backend/functions/src` is a **divergent legacy implementation**: collection counts include `users` (26), lowercase `students` (24), `teachers` (15), `trades` (12), `class_groups` (1) — i.e. it contradicts the approved schema that Phases 1–5 implemented in `backend/server`. It also contains `bootstrap-principal.cjs`, a one-off script targeting the **production project ID with application-default credentials** that grants PRINCIPAL via a `users` doc (dangerous if ever run; not executed in this audit).
- No code in either backend depends on production credentials for emulator operation **provided** emulator host env vars are set (`admin.js` supports emulator mode with projectId only). `backend/server/src/admin.js` refuses production startup without a valid service-account file, which is the correct fail-closed behaviour.
- **Safe emulator plan (recommendation, not performed):** (1) decide the single-backend question (§8-C1); (2) if the TS codebase is to be kept, `npm ci` in `backend/functions` (permission required), `npm run build`; (3) run `firebase emulators:start --only auth,firestore,functions --project demo-iti` from `backend/`; (4) seed emulator-only data; (5) exercise callables via the emulator HTTPS endpoints. Never run with production credentials/project.

## 3. Complete collection dependency inventory (active server + frontend)

Approved nine are marked ✓. "Retire?" = assessment for a future, separately-approved migration — none are unused merely by being unapproved.

| Collection | Approved | Readers (representative) | Writers | Active workflow / retire assessment |
|---|---|---|---|---|
| `admins` ✓ | Yes | `collections.js findProfile`, rules | **none found** | Read-only in code; no provisioning path (§5). Cannot retire — required by schema. |
| `Principals` ✓ | Yes | `listPrincipals`, `findProfile` | `provisionPrincipal`, `updatePrincipal`, `permanentDeletePrincipal`, `assignRole` move | Core. Creation writes only approved fields. |
| `Teachers` ✓ | Yes | `listTeachers`, scopes, frontend via backend | `provisionTeacher`, `updateTeacher`, `softDeleteTeacher`, `assignRole` | Core; updates add legacy fields (§4). |
| `Students` ✓ | Yes | `listStudents`, sync `resolveStudent`, frontend `tradeService` count | `provisionStudent`, `updateStudent`, master-sync apply, `assignStudentToTrade` | Core; updates add legacy fields (§4). |
| `Trades` ✓ | Yes | frontend `tradeService` (direct SDK read), handlers | `createTrade`, `updateTrade` | Core. `createTrade` also writes legacy `level/fullName`-adjacent fields via `updateData` paths. |
| `Holidays` ✓ | Yes | `listHolidays`, frontend `holidayService` (callable + SDK fallback) | `createHoliday/updateHoliday/deleteHoliday`, approval in `decideHolidayRequest` | Core (Phase 4). Writes only approved fields. |
| `attendance_records` ✓ | Yes | history/report handlers, frontend subscription | manual, RFID, machine, Excel sync | Core (Phase 3). Writes only approved fields. |
| `audit_logs` ✓ | Yes | database view (`listDatabaseRecords` via handlers) | `audit.js logAudit` (all handlers) | Core. Writes approved fields (`performedBy/targetId/targetType`). |
| `login_id_registry` ✓ | Yes | `resolveUsername`, uniqueness checks | student/teacher/principal provisioning, assign/unassign, `assignRole` | Core. Doc ID = Login ID, field `accountUid` everywhere in server. |
| `holiday_requests` | No | `listHolidayRequests` | `submitHolidayRequest`, `decideHolidayRequest` | **Retained intentionally** (Phase 4/5): teacher/student → principal → creates `Holidays`. Do not retire without replacing the approval workflow. |
| `teacher_assignments` | No | `scopes.js getTeacherScope` (authorization decisions), frontend `assignmentService`/`teacherScope` | `assignTeacherToTrade/Batch`, `removeTeacherAssignment` | **Load-bearing for authorization**: teacher data scoping depends on it. Retiring requires replacing scope resolution with `Teachers.tradeId` (+ tests). |
| `batches` | No | validation in provisioning/sync/update paths, `createBatch/updateBatch` | batch handlers | Active validation dependency (existence/trade checks). Migration needs a decision on batch concept. |
| `phone_index` | No | `findPhoneConflict` scans | `reservePhoneNumber/releasePhoneNumber` in transaction | Active uniqueness guard for phones. Retiring requires an alternative uniqueness mechanism. |
| `device_registrations` | No | `authenticateDevice`, RFID handlers, sync auth (`attendanceSync.js:427`) | device admin handlers | Active RFID/device authentication. Retiring subjects/hardware re-enrolment. |
| `device_sessions` | No | token validation in machine attendance | `authenticateDevice` (hashed sessions) | Active device session auth. Same caveat as above. |
| `student_addition_requests` | No | `listStudentAdditionRequests` | `studentAdditionRequest`, approve/reject handlers | Active teacher→principal onboarding workflow. |
| `attendance_permission_requests` | No | handlers | `attendancePermissionRequest` | Active workflow (teacher marking permissions). |
| `users` | No — **legacy** | **None in `backend/server/src` or `frontend/src`** (0 `collection("users")` refs; only internal deletion-plan labels `collectionsToDelete:["users"]` in `handlers.js`, asserted by existing unit tests) | none in server/frontend | **Fully migrated in server/frontend.** BUT still heavily used by the legacy TS codebase (`backend/functions/src`, 26 refs) and `bootstrap-principal.cjs` — see §2. |

Frontend direct Firestore reads are limited to approved collections plus `teacher_assignments` (scope display). All other frontend data flows go through backend callables.

## 4. Profile schema differences (CONFIRMED)

Creation paths (`provisionStudent/Teacher/Principal` in `backend/server/src/handlers.js`) write **only approved fields** per role (`isActive` boolean, no `uid`/`role`/`status` fields), doc ID = Auth UID.

Update paths diverge:

| Path | Legacy/unapproved fields written to profile doc | `isActive` maintained? |
|---|---|---|
| `updateStudent` (handlers ~L5933-6056) | `status, usersSync.status/username/name/email/phone/phoneNormalized/loginId` merged into Students doc, `batchId, deviceUserId` | **No** — writes `status` only at L5979-5980; relies on separate `enableDisableUser` call from frontend |
| `provisionStudent` update-object path (~L3044-3097) | `status, username, phoneNormalized` | Yes (added Phase 5) |
| `updateTeacher` (~L6459-6556) | `status, batchId, joiningYear, teacherId, username, phoneNormalized` | Yes (Phase 5 additive) |
| `updatePrincipal` (~L2352-2378) | `phoneNormalized` | Yes (`isActive` written, L2356) |
| `updateOwnProfile` (~L462-485, self-service) | `address, phoneNormalized` (approved schema has neither) | n/a (no status change) |
| `applyAccountStatus` / soft deletes | — | Yes (`isActive` boolean) |
| Master sync apply (`attendanceSync.js`) | `status` in `resolved.updates` | Yes (fixed Phase 6) |

Fields still **required by active workflows** (cannot just delete): `username` (login resolution fallback + uniqueness), `phoneNormalized` (conflict scans), `batchId` (scope/validation), `joiningYear/teacherId` (Login ID derivation), `deviceUserId` (machine matching), `address` (self-profile UI). Frontend/backend agree on these because both were built against the legacy shape; the *approved* schema simply predates them. Any cleanup must migrate readers first (§8).

## 5. Admin provisioning findings (CONFIRMED)

- **No code path in `backend/server` or frontend creates an ADMIN.** There is no `createAdmin` handler; `admins` is only ever read (`findProfile` probing, rules).
- `assignRole` (`handlers.js`, ADMIN-only caller) validates role ∈ {TEACHER, STUDENT} and explicitly rejects PRINCIPAL (L3350-3356) and ADMIN — so **no in-app privilege escalation to ADMIN/PRINCIPAL exists in the server**. It does move profiles between role collections and updates `login_id_registry`.
- `provisionPrincipal` requires ADMIN caller (`ctx.requireAdmin`) — chicken-and-egg for the first admin/principal.
- `login_id_registry` is maintained by provisioning/assignment paths for STUDENT/TEACHER/PRINCIPAL; an out-of-band admin bootstrap must create the registry entry (`role:"ADMIN", accountUid`) alongside `admins/{uid}` and set the Auth custom claim, or `findProfile` role resolution will still work via the `admins` collection but Login-ID resolution will not.
- The only bootstrap artefact in-repo is `backend/functions/bootstrap-principal.cjs` — production-targeted, `users`-based, hardcoded email/UID. **It does not provision admins and must not be run as-is.**
- **Recommended secure bootstrap (recommendation only):** one-off, manually-run script (never an callable): verify a pre-created Auth user (created in Firebase console), set claim `role=ADMIN`, create `admins/{uid}` + registry entry in one batch, require operator confirmation of UID/email, emulator-test first. No endpoint.

## 6. Attendance document ID comparison (CONFIRMED, unchanged)

Current convention everywhere: **`{FirebaseAuthUID}_{YYYY-MM-DD}`** — `attendanceDocId()` in `attendanceSync.js:95` (callers L756 sync, L123 mirror shim) and `handlers.js:728` (callers L4414 manual, L5472 RFID, L5798 machine). Frontend never constructs doc IDs; it queries by `studentId` field and subscribes by `studentId` (Phase 3).

Risks of switching to `{ROLLNUMBER}_{date}`:
- Deterministic `create()` duplicate-race semantics and sync's preferred-doc lookup (`docId` match) break during transition; two IDs for one day = duplicate records unless every reader queries by field (most do, but `findDuplicateAttendance` also matches legacy `studentUid`).
- Roll numbers are mutable/reusable business identifiers (corrections, re-admission): a roll change orphans history; Auth UID is immutable and unique.
- Historical docs (both conventions already exist in the wild: UID-based, subject-suffixed legacy) would need dual-read forever.
- Sync/API results expose `attendanceRecordId`; external devices/exports may key on it.
- A safe strategy exists (field-based dual-read already in place, atomic writer switch + copy-backfill, never move originals), but it is a migration project, not a rename. **Neither convention is re-approved here; decision required (§8).**

## 7. Integration readiness matrix

| Component | Current implementation | Verification completed | Remaining gap | Risk | Recommended next action |
|---|---|---|---|---|---|
| Authentication | Firebase Auth + custom claims; Login ID via registry/`resolveUsername` | Backend unit suites (195 pass); emulator client sign-in (Phase 6) | No admin bootstrap; callable-level auth via Functions emulator untested | High | Admin bootstrap script (§5) + emulator callable tests |
| Firestore | `(default)` DB, 9 approved collections in server/frontend | Rules verified live in emulator (17/17 Phase 6) | Legacy TS codebase still targets `users`/lowercase | **Critical** | Retire or port `backend/functions` (§2) — single backend decision |
| Storage | `storage.rules` rewritten (claims + `isActive`), profile pictures/reports paths | Rules loaded by emulator (Phase 6, not exercised) | No upload-path tests | Medium | Emulator storage tests for picture/report paths |
| Functions | **Two backends**: Express `backend/server` (active) + TS `backend/functions` (legacy, unbuilt) | Express unit tests pass; TS codebase unverified | TS build/deps absent; divergent schema | **Critical** | Decide canonical backend; build + emulator-test or delete TS tree (approved change) |
| Attendance | `attendance_records/{uid}_{date}`, 5 fields, sync/RFID/machine/manual | Unit 56/56 sync suite; emulator read isolation | Doc-ID convention decision; manual-marker ambiguity in sync | Medium | Record ID decision; keep dual-read |
| RFID / devices | `device_registrations` + hashed `device_sessions`, Excel sync auth | Unit tests for sync/device auth | Emulator device-flow test not run | Medium | Emulator end-to-end device test with seeded device |
| Holidays | `Holidays` approved schema + retained `holiday_requests` approval → creation | Unit + emulator trade-scoping (Phase 5/6) | SDK list reads fail-closed for non-admins by design (callable used) | Low | Keep; add callable-level emulator test |
| Audit logs | `audit.js` approved fields, best-effort writes | Unit coverage via handlers | No read UI (by design); sampled in DB view | Low | None critical |
| Admin provisioning | **None** | Audit only | First-admin bootstrap undefined in code | High | Guarded one-off bootstrap (§5), emulator-tested |

## 8. Prioritized issues & recommended Phase 8 plan

**Critical**
- C1. Divergent legacy backend `backend/functions` (schema-contradicting, unbuilt, production-pointing bootstrap script). *Phase 8:* choose canonical backend; either port TS to approved schema + build + emulator-test, or remove the tree and its `firebase.json` functions block (separate approval). Until then, never deploy from `backend/firebase.json` functions config.

**High**
- H1. No admin provisioning path. *Phase 8:* guarded one-off bootstrap + registry entry, emulator-tested.
- H2. Profile update paths write unapproved fields; `updateStudent` doesn't maintain `isActive`. *Phase 8:* per-handler field cleanup with reader migration + tests (username/phoneNormalized/batchId/deviceUserId are load-bearing — decide replacements first).

**Medium**
- M1. Attendance doc-ID convention undecided (§6). *Phase 8:* written decision; if roll-based, dual-read migration project.
- M2. Excluded-but-active collections (`teacher_assignments` scope authz, `phone_index`, `batches`, device collections, two request workflows). *Phase 8:* one workflow at a time, each with replacement + migration; `holiday_requests` retained by instruction.
- M3. Functions-emulator/callable integration untested. *Phase 8:* after C1 decision, emulator suite for callables (authz matrix incl. inactive/cross-trade denials).

**Low**
- L1. Internal deletion-plan labels still say `"users"` (asserted by unit tests; not collection access).
- L2. Unused helpers (`studentSnapshotFields`, `formatDisplayTime` in server) retained for compat.

## 9. Confirmation

Audit only: **no source code, rules, configuration, schemas, lockfiles, or data were changed; no production Firestore/Auth access; nothing deployed; no dependencies installed; no files deleted or renamed.** The sole file created is this report. Phase 6's claim that `backend/functions/` was missing is corrected in §2.
