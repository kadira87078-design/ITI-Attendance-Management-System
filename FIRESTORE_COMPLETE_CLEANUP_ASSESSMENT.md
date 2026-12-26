# Firestore Complete Cleanup Assessment — READ-ONLY

Project: `iti-attendance-system-dd901` · Generated from a fresh read-only inventory run + full backend/frontend/Python code trace · **No changes were made during this assessment.**

---

## Section 1 — Current Database Structure

16 collections contain documents. **No subcollections exist anywhere** (every document was checked). **No empty documents** exist. Collections referenced by code but currently containing 0 documents are listed in §2/§5.

| Collection | Docs | Fields (type ×count; only deviations noted) |
|---|---|---|
| `Students` | 21 | `batchId` string×21 — **all `""`** · `createdAt/updatedAt` timestamp×21 · `email`×21 · `isActive` bool×21 · `loginId`×21 · `name`×21 · `phone`×21 · `rollNumber`×21 · `status`×21 · `studentUniqueId`×21 · `tradeId`×21 · `username`×21. No `uid` field (doc ID = UID), no `phoneNormalized`, no `address` |
| `Teachers` | 4 | `address` string×1 (missing 3) · timestamps×4 · `email`×4 · `isActive`×4 · `joiningDate`×4 · `joiningYear` int×4 · `loginId`×4 · `name`×4 · `phone`+`phoneNormalized`×4 · `status`×4 · `tradeId`×4 · `username`×4 |
| `Principals` | 2 | `createdAt/updatedAt`, `email`, `isActive`, `loginId`, `mustChangePassword` bool, `name`, `phone`, `status` — all ×2 |
| `admins` | 1 | Principals-like plus `phoneNormalized`, `role=ADMIN`, `uid` (= doc ID) |
| `Trades` | 2 | `capacity` int, `code`, `createdAt/updatedAt`, `fullName`, `level`, `name`, `status` ×2 |
| `attendance_records` | 58 | Exactly 5 fields: `studentId`×58, `date`×58, `status`×58, `inTime` timestamp×39/null×19, `outTime` timestamp×39/null×19. No duplicates per (studentId, date) |
| `audit_logs` | 229 | `action`, `createdAt`, `details` (map), `performedBy` string×224/null×3 (missing 2), `targetId` string×225/null×2 (missing 2), `targetType` **null×227**; legacy `actorUid`/`targetUid` on only 2 docs; `details.*` has ~57 distinct nested keys (per-action payloads) |
| `login_id_registry` | 31 | `accountUid`, `createdAt`, `role` ×31; `updatedAt` ×4 only |
| `phone_index` | 29 | `phoneNormalized`, `uid`, `updatedAt` ×29 |
| `student_unique_ids` | 21 | `createdAt`, `status` (all `ASSIGNED`), `studentDocId`, `uid` ×21 |
| `teacher_assignments` | 4 | `createdAt`, `teacherUid`, `tradeId` ×4 (no `batchId` field on any current doc) |
| `holiday_requests` | 4 | `createdAt/updatedAt`, `fromDate/toDate`, `reason`, `requesterName/Role/Uid`, `status`, `tradeId` (`""` on institute-wide), `decidedBy/At`, `decisionRemark` (null×1) |
| `Holidays` | 3 | `createdAt/By`, `date`, `description`, `name`, `scope`, `tradeIds[]` ×3 |
| `adminPasswordResetOtps` | 7 | `createdAt/expiresAt` int (epoch ms), `email`, `kind`, `uid` ×7; `otpHash`×6; `used`×6; `consumed`×1 (session docs only) |
| `counters` | 1 | `studentUniqueId`: `nextValue=22`, `updatedAt` |
| `device_registrations` | 1 | `deviceKeyHash` (sha256 hex, never printed), `isActive=true`, `name`, `purpose=EXCEL_SYNC` |

Arrays: only `Holidays.tradeIds`. Nested maps: only `audit_logs.details`.

**Code-referenced but 0-document collections:** `notifications` (principal holiday notifications — created lazily by backend; empty after test-data cleanup), `device_sessions` (RFID session tokens), `batches`, `student_addition_requests`, `attendance_permission_requests`, and legacy lowercase mirrors `trades/teachers/principals/students` (compatibility paths only).

---

## Section 2 — User-Requested Changes (item-by-item findings)

### A. Holidays — preserve (with one specific exception noted)
3 docs: two self-labelled `LIVE TEST … remove after verification` (2026‑12‑15 GLOBAL, 2026‑12‑16 TRADE/PP — past dates, verification leftovers) and one real approved holiday (2026‑12‑25, AI, from an approved student request). The two LIVE TEST docs are the specific issue justifying their removal (see §3/C1); the third is required data the app actively consumes.

### B. Principals — unchanged, no genuine issue
2 docs, consistent schema. Only nit: `mustChangePassword=true` on both and **never cleared anywhere in the backend** (only ever set) — see P5/§4.

### C. Students
**`batchId` (`""` on 21/21):** Data is uniformly empty, but the field is *dormant-wired*, not dead:
- *Created:* `provisionStudent` always writes `batchId: hasBatch ? trim : ""` (validating against `batches` when non-empty).
- *Read:* assignment pair logic treats `(tradeId, batchId)` as the student's assignment state (`resolveStudentAssignmentTarget`, unassign clears both to `""`); teacher-scope matching (`scopes.js:56-59`) and `listStudentsInScope` query `where("batchId","in",…)`; database-view filters; serializers emit `batchId: d.batchId || ""` (~15 sites, all tolerant of a missing field).
- *Frontend:* only the import page's optional `Batch` column/appends `row.batchId` when present; no student form collects it anymore.
- *Verdict:* **Can be removed, but only as a code-coupled MODIFY** (see §7): delete the field *and* strip batch validation/pair-logic/scope-batch branches in backend. A data-only field deletion would be silently re-created (`""`) by the next provisioning/update write and risks the `(tradeId,batchId)` assignment checks. No user-facing benefit to keeping empty strings, but no risk in leaving them either.

**`username`:** Exists because it is the legacy login identifier (derived from roll number at provisioning, `deriveStudentUsername`; custom usernames validated and uniqueness-scanned via `assertUsernameAvailable`). Still referenced by: backend `resolveUsername` endpoint (username-or-email resolution — **no longer called by the Login page**, which uses `verifyLoginId`), student import/export columns, create/edit payloads (`studentService`), profile display (`ProfilePage` Username row for non-admin/principal), search haystacks, and `NotificationContext` audience matching (`user.username` fallback). Data: equals `rollNumber` on 20/21 students (Abdul Kadir custom `student-01`). *Verdict:* **Potentially unnecessary but removal is a MODIFY** touching provisioning derivation, import, profile display, notification matching, and the dormant `resolveUsername` endpoint — not a data-only cleanup.

Other Student fields: `email`, `phone`, `loginId`, `rollNumber`, `tradeId`, `status`+`isActive` (dual schema read by `statusFromProfile`), `studentUniqueId`, timestamps — all actively used. `username` is the only true duplicate (of `rollNumber`).

### D. Teachers
- **`username` (4/4 present):** same legacy identifier as Students; settable via `updateTeacher`, used by `getTeacherByUsername` frontend helper and teacher search. Login itself uses `loginId` + registry. Same verdict as Students: MODIFY-only removal.
- **`joiningYear`:** pure duplicate of `joiningDate`'s year. Written at provisioning/edit (derived from joiningDate when absent); read via `joiningYearOf()` which *prefers* the stored value and falls back to derivation — so removal requires switching readers to always derive (small, safe code change; several sites already fall back). Classify **Potentially unnecessary (derived)**.
- **`phoneNormalized`:** present on Teachers/admins (4/4, 1/1) but **absent on all Students/Principals** — inconsistent population. Written on provision/update paths; read as the fast path in `findPhoneConflict` (query `where("phoneNormalized","==",…)`) with a full-collection legacy `phone` scan as backstop. Duplicates `phone` + `phone_index`. Removal requires changing `findPhoneConflict` to scan-only (it already does) — MODIFY.
- `address` present on only 1/4 teachers — legitimate optional field (`optionalProfileFields`), not inconsistency to fix.

### E. Trades — preserved; structural notes only
`code` always equals the document ID, and `fullName` always equals `name` (both docs). Duplication is in the *write* schema, not harmful; removing either needs frontend select/serializer changes. No action recommended without a code pass.

### F. adminPasswordResetOtps — full purpose (KEEP collection)
This is the server-side state for the Admin-only email-OTP password reset (`requestAdminPasswordReset` → `verifyAdminPasswordResetOtp` → `completeAdminPasswordReset`):
- **Why Firestore:** the flow spans three requests and is stateless/multi-instance; the OTP proof must persist between steps. Only `sha256(otp)` is stored (`otpHash`), never the plaintext; email delivery via Resend, and the OTP doc is deleted if delivery fails.
- **Lifecycle:** OTP doc `{kind:"otp", used:false, expiresAt:+10min}` → verify marks `used:true` and creates a `{kind:"session", consumed:false, expiresAt:+5min}` doc → complete deletes the session (single-use), re-checks ADMIN role + ACTIVE status, then `adminAuth.updateUser(uid,{password})` and audits.
- **Expiry handling today:** expired latest OTP/session is deleted *on next verify/complete attempt*; 4 used OTPs and 2 never-used OTPs and 1 session remain as expired residue because nothing sweeps them. **Cleanup recommendation:** periodic/opportunistic deletion of `expiresAt < now` docs (safe: verification already rejects expired entries) — see §9.
- **Can it operate without the collection?** Only with another durable store (e.g. signed stateless tokens could carry the verified state, but single-use/revocation semantics would weaken). Not recommended; the collection is small (7 docs) and its schema is correct. Minor inconsistency: OTP docs use `used`, session docs use `consumed` — both are checked by their respective handlers; renaming one is cosmetic churn, not recommended.

### G. admins — `phoneNormalized` and `uid`
- `phoneNormalized`: same story as Teachers (fast-path query field in `findPhoneConflict`; duplicate of `phone` + `phone_index`). MODIFY-only removal.
- `uid` field: duplicates the document ID (only profile collection that stores it redundantly; Students/Teachers omit it and code uses `data.uid || doc.id`). Trivial duplicate; removal needs the few `data.uid` read sites audited (they already fall back to doc ID) — low value, low risk.

### H. attendance_records — preserve schema; orphans separate
The 5-field approved schema is exactly what the sync backend writes and history/export code reads — no change recommended. Genuine issue is only the 5 orphan records in §3/C2.

### I. counters + student_unique_ids — both necessary (KEEP)
- **Allocation** (`studentUniqueId.js:44-111`): one Firestore *transaction* reads `counters/studentUniqueId.nextValue`, checks `student_unique_ids/{candidate}` (scan-forward if taken), writes the registry doc `{uid, studentDocId, status:ASSIGNED}` and bumps the counter. This gives (a) O(1) sequential allocation, (b) concurrency safety (no duplicate IDs), (c) permanent retirement: deletion writes a `RETIRED` tombstone into the registry and **never deletes/reuses** it, and the scan-forward guard makes even a lost counter safe.
- **Why both:** the counter alone cannot prove which IDs are retired; the registry alone would need a max-scan per allocation and cannot distinguish "free" from "retired" without tombstones. Removing either weakens uniqueness or retirement guarantees.
- **`studentDocId` vs `uid`:** in current data they are identical on all 21 docs (students are keyed by Auth UID). Semantically distinct by design (legacy studentKey doc IDs vs Auth UID) — code treats them separately in allocation/retirement. Classify as *duplicated in current data, keep* (removal saves nothing and risks legacy-keyed paths).

### J. device_registrations — required (KEEP)
Single doc `essl-pc-demo` `{purpose:"EXCEL_SYNC", isActive:true, deviceKeyHash:<sha256>}` authenticates the attendance-sync PC: `authenticateSyncDevice` gates `syncAttendance`, `previewSyncMapping`, `listStudentsUsingSync`, `getStudentAttendanceHistoryUsingSync`, and student-master sync (separate purpose). Removing it (or deactivating) makes every Excel sync/Excel-archive backend call fail 401 — this is precisely the outage diagnosed and repaired on 25 Dec when the doc was missing. The same collection also backs RFID `authenticateDevice` (purpose-checked separately). **Do not remove.**

### K. holiday_requests — preserve
All 4 docs are decided (approved/rejected) historical requests with complete fields; `tradeId:""` on institute-wide requests is the intended encoding (global scope). No unnecessary/duplicated data found. Relationships (requesterUid → profiles) intact.

### L. login_id_registry — necessary (KEEP)
- **Resolution:** `verifyLoginId` tries registry exact → upper-case, then profile fallback; returns authoritative `{uid, role, email}`. Registry is the O(1), role-bound mapping; profile fallback exists for pre-registry accounts (e.g. the production Admin before 26 Dec fix).
- **Uniqueness:** creation/edit paths claim IDs via registry doc creation/checked writes — atomic and cross-role (a Student ID cannot collide with a Teacher ID). Profile-only enforcement would need non-atomic cross-collection scans (the fallback query is `limit(5)` per collection and *rejects* ambiguity rather than preventing it) — strictly weaker.
- **Deletion:** handlers delete registry entries on account deletion/trade change; drift observed in this audit (3 orphans, Abdul's stale `01AI@LMIT`) is a *cleanup-discipline* problem, not a design flaw.
- **Removing it** would require rewriting resolution to profile scans + a new transactional uniqueness mechanism — high risk, no benefit. **Verdict: KEEP; clean the 4 stale entries (§3).**

### M. phone_index — necessary (KEEP)
`reservePhoneNumber` claims `phone_index/{normalizedPhone}` inside a transaction (concurrency-tested: exactly one of two racing creations succeeds); `releasePhoneNumber` frees it on deletion/clear. Without it, uniqueness would rely solely on the non-atomic scan in `findPhoneConflict` — racy under concurrent creates. The index also enables O(1) conflict checks vs. full-collection scans. Orphan entries (2) are cleanup items (C4), not a design flaw.

### N. teacher_assignments vs Teachers.tradeId — both required (KEEP both)
- `teacher_assignments` is the **single source of truth for teacher scope** (`scopes.js` header, `getTeacherScope`): multi-trade (and historically multi-batch) assignments, deterministic doc IDs, audit trail (`ROLE_ASSIGNED`×30). Authorization checks (`matchesTeacherScope`, `listStudentsInScope`, trade-detail guards) all read it.
- `Teachers.tradeId` is the denormalized *primary* trade: drives Login-ID derivation, the credential export query, and profile display. This audit's Issue‑1 fix keeps it synced on assignment.
- Collapsing to `tradeId` alone would lose multi-trade assignments and batch scoping and break every scope check — **do not merge**. (Current assignments have no `batchId` field — batch assignments are dormant, see P1-batch discussion in §2C.)

---

## Section 3 — Confirmed Unnecessary

| ID | Path | Item | Evidence | Removal impact |
|---|---|---|---|---|
| C1 | `Holidays/2026-12-15_LIVE_TEST_GLOBAL…`, `Holidays/2026-12-16_LIVE_TEST_PP_ONLY…` | 2 stale live-test holiday docs | Self-labelled “remove after verification”, past dates | None (past test data) |
| C2 | `attendance_records` ×5 (deleted students `oW6UTdIP…` 2026‑12‑21; `pKGvgvpb…` 2026‑12‑18/21/22/23) | Orphan attendance for deleted student profiles (incomplete deletion cleanup) | Invisible to the app (all reads join/scoped by existing students) | None functionally |
| C3 | `login_id_registry/2001PP@LMIT`, `…/900TEST3661@LMIT`, `…/PP15062020@LMIT` | Registry entries whose `accountUid` profiles no longer exist | Those Login IDs already fail resolution at the profile stage | None |
| C4 | `phone_index` ×2 (uids `pKGvgvpb…`, `oW6UTdIP…`) | Orphan phone reservations for deleted students | Frees two blocked numbers; no live account uses them |
| C5 | `adminPasswordResetOtps` — all 7 docs expired (4 used OTPs, 2 unused-expired, 1 expired session) | Dead lifecycle residue; verify/complete already reject expired docs and prune the *latest* on attempt | None — expired OTPs/sessions are unusable by construction |
| C6 | `audit_logs.targetType` (null on 227/229, missing on 2) | Field written by no current code path; the audit writer populates `performedBy`/`targetId` | None (null data); removal is cosmetic churn — optional |

## Section 4 — Potentially Unnecessary

| ID | Path | Item | Why suspected | What removal requires |
|---|---|---|---|---|
| P1 | `Students.batchId`, `Teachers.batchId` (absent), `teacher_assignments.batchId` (absent) | Batch feature removed from frontend; all Student values `""`; `batches` collection empty | Backend code pass: assignment-pair logic, batch validation vs `batches`, scope batch branches, import column, serializers (~80 reference sites, most tolerant `|| ""`) |
| P2 | `Students.username`, `Teachers.username` | Legacy login identifier; Login page no longer uses it; 20/21 Students duplicate `rollNumber` | MODIFY: provisioning derivation, `resolveUsername` endpoint, import/export, profile display, notification audience fallback |
| P3 | `Teachers.joiningYear` (+ reader preference in `joiningYearOf`) | Derivable from `joiningDate` | Small backend+frontend change to always derive |
| P4 | `*.phoneNormalized` (Teachers/admins present; Students/Principals absent) | Duplicates `phone` and `phone_index`; only used as fast-path query in `findPhoneConflict` (which already falls back to a full scan) | Backend change to `findPhoneConflict`/provisioning writes; or conversely *populate everywhere* and drop raw-scan — pick one direction |
| P5 | `Principals.mustChangePassword` (true on both, never cleared in backend) | Stale provisioning flag; no clearing path exists in backend code | Confirm no frontend forced-change flow depends on it before touching |
| P6 | `Trades.code` (= doc ID), `Trades.fullName` (= `name`) | Exact duplicates | Serializer/frontend select changes |
| P7 | `admins.uid` (= doc ID); `student_unique_ids.studentDocId` (= `uid` on all 21 current docs) | Duplicate identifiers | Low risk (fallbacks exist) but also low value; `studentDocId` is semantically distinct for legacy keying — see §2I |
| P8 | Indexes `audit_logs(performedBy,createdAt)`, `audit_logs(action,createdAt)` | `listAuditLogs` now throws permission-denied for every role (in-app audit access removed); no remaining query uses them | Verify no external/admin query relies on them, then drop |
| P9 | Dormant collections: `batches`, `device_sessions`, `attendance_permission_requests` (0 docs) | Batch/RFID/permission-request features have no live data; backend handlers still reference them | Do **not** delete on emptiness alone — they are created lazily by live code paths; revisit only with the P1 batch decision / RFID decision |

## Section 5 — Required by Application

All collections and profile fields except §3/§4 items, including specifically: `attendance_records` (5-field schema), `login_id_registry`, `phone_index`, `student_unique_ids` + `counters` (allocation + retirement tombstones), `teacher_assignments` + `Teachers.tradeId` (scope + primary trade, kept in sync), `device_registrations` (sync auth — its absence caused the 25 Dec outage), `adminPasswordResetOtps` (OTP flow state), `holiday_requests`, the genuine `Holidays` doc (2026‑12‑25 approved AI holiday), `notifications` (new; empty is its correct idle state), `audit_logs` (write-only compliance trail; `details` variance is by design), and dual `status`+`isActive` (both read by `statusFromProfile` and security helpers).

## Section 6 — Duplicate and Redundant Data (authoritative source → copies)

| Information | Authoritative source | Duplicates/copies | Recommendation |
|---|---|---|---|
| Login ID → account | `login_id_registry` (resolution + uniqueness) | Profile `loginId` fields (display + fallback) | Keep both by design; fix drift (Abdul, orphans) |
| Phone uniqueness | `phone_index` (transactional claim) | Profile `phone`, `phoneNormalized` (partial) | Keep index; decide `phoneNormalized` direction (P4) |
| Student Unique ID | `student_unique_ids` registry (tombstones) + profile `studentUniqueId` (display) | — | Keep both; counter is the allocator state, not a copy |
| Teacher trade scope | `teacher_assignments` | `Teachers.tradeId` (primary mirror) | Keep both (now synced on assign) |
| Joining year | `Teachers.joiningDate` | `Teachers.joiningYear` | Derive-only is feasible (P3) |
| Roll number | `Students.rollNumber` | `Students.username` (20/21 identical) | P2 |
| Trade code/name | `Trades` doc ID / `name` | `code`, `fullName` fields | P6 |
| Admin/teacher identity | Doc ID (= Auth UID) | `admins.uid`, `student_unique_ids.studentDocId` | P7 (low priority) |

## Section 7 — Dependencies and Risks (per proposed removal)

- **C1–C5 (doc deletions):** no code change required. Backup each affected doc first; delete by exact ID; verify counts. Risk: negligible (verified unreferenced/expired/orphaned above).
- **P1 batchId:** backend must drop batch validation (`Handlers` batch checks ×~8 sites), assignment-pair logic, `scopes.js` batch branches, database-view filters; frontend import column. Risk: medium — assignment semantics touch student assignment flows; needs the full backend suite.
- **P2 username:** provisioning derivation, `resolveUsername`, import/export, profile display, notification matching. Risk: medium — `resolveUsername` is an unauthenticated resolution endpoint; removing it is also a small security-surface improvement, but any external caller would break.
- **P3 joiningYear / P4 phoneNormalized / P6 Trades duplicates / P7 ID duplicates:** small, localized code changes + tests each; do them only bundled with a broader cleanup release.
- **P8 indexes:** drop only after confirming no external queries (console/exports) use them.
- **Security rules (from prior audit, unchanged here):** `Students/{uid} allow get: if true` (unauthenticated read of student PII) and the malformed `profileActive()` fallback path should be fixed in a dedicated, approved rules deploy — highest priority item in this report, independent of data cleanup.

## Section 8 — Recommended Final Database Structure

Keep the current 16 collections plus `notifications` (already the live set). No collection merges recommended: `login_id_registry`, `phone_index`, `teacher_assignments`, `student_unique_ids`+`counters`, and `adminPasswordResetOtps` each provide a transactional/atomic guarantee that profile fields cannot. Target end-state per collection:

- `Students`: uid(doc), name, email, phone, rollNumber, loginId, tradeId, status, isActive, studentUniqueId, createdAt, updatedAt (+ `batchId`/`username` only if P1/P2 are not taken)
- `Teachers`: uid(doc), name, email, phone, tradeId, loginId, joiningDate, status, isActive, timestamps (+ username/joiningYear/phoneNormalized per P2–P4 decision)
- `Principals`/`admins`: as today (resolve `mustChangePassword`, P5)
- `Trades`, `Holidays`, `holiday_requests`, `teacher_assignments`, `attendance_records`, `audit_logs`: unchanged
- `login_id_registry`, `phone_index`, `student_unique_ids`, `counters`, `device_registrations`, `adminPasswordResetOtps`, `notifications`: unchanged shapes; pruned contents (§9)

## Section 9 — Cleanup and Migration Plan (recommended order; NOT executed)

1. **Export/backup** affected collections (full JSON) before any deletion.
2. **Security rules fix** (separate approval/deploy): scope `Students` get, repair `profileActive()`, remove legacy `|| true` reads (`Trades`, old `students/{id}/attendance`).
3. **Orphan/stale doc deletions (C1–C5)** by exact ID in one batch pass; re-verify counts (Holidays 3→1, attendance 58→53, registry 31→28, phone_index 29→27, OTPs 7→0).
4. **Abdul Kadir mapping decision:** pick canonical Login ID (profile `01ELEC@LMIT` matches his ELEC trade), add its registry entry after removing stale `01AI@LMIT`.
5. **OTP hygiene:** add opportunistic expired-doc sweep at request time (or scheduled job) so C5 doesn't recur.
6. **Field removals (code-coupled, one release):** P1 batchId, P2 username, P3 joiningYear, P4 phoneNormalized direction, P6 Trades duplicates — each with backend+frontend tests, then a data pass deleting the fields.
7. **Indexes:** drop the two `audit_logs` composites after confirming no external queries; keep the rest.
8. **Testing:** full backend + frontend + Python suites per step; live login/sync/export smoke tests after deploy. **Rollback:** backups from step 1 + git revert per release.

## Section 10 — Final Decision Table

| Path | Decision | Reasoning |
|---|---|---|
| `Holidays` (2026‑12‑25 doc) | **KEEP** | Real approved holiday, actively consumed |
| `Holidays` (2 LIVE TEST docs) | **REMOVE** | C1 — self-labelled verification leftovers |
| `Principals` (all fields) | **KEEP** | Clean; `mustChangePassword` semantics → REVIEW (P5) |
| `Students` core fields | **KEEP** | All actively read/written |
| `Students.batchId` | **MODIFY** | P1 — dormant but code-wired; remove only with backend pass |
| `Students.username` | **MODIFY** | P2 — legacy identifier, removal is code-coupled |
| `Teachers.username` | **MODIFY** | P2 (same) |
| `Teachers.joiningYear` | **MODIFY** | P3 — derivable duplicate |
| `Teachers/Admins.phoneNormalized` | **MODIFY** | P4 — partial duplicate; pick populate-everywhere or drop+scan |
| `Trades.code`, `Trades.fullName` | **MODIFY** | P6 — duplicates of doc ID / `name` |
| `admins.uid`, `student_unique_ids.studentDocId` | **REVIEW** | P7 — duplicates in current data, semantically distinct by design |
| `Principals.mustChangePassword` | **REVIEW** | P5 — never cleared; confirm semantics first |
| `adminPasswordResetOtps` collection | **KEEP** | F — required OTP/session state; prune expired docs (C5) |
| `adminPasswordResetOtps` expired docs (7) | **REMOVE** | C5 |
| `admins` (rest) | **KEEP** | Auth + profile for the single Admin |
| `attendance_records` schema | **KEEP** | H — approved 5-field schema |
| `attendance_records` orphan docs (5) | **REMOVE** | C2 — students deleted, records unreferenced |
| `counters` + `student_unique_ids` | **KEEP** | I — allocation + retirement guarantees |
| `device_registrations` | **KEEP** | J — sync-PC auth; absence caused a real outage |
| `holiday_requests` | **KEEP** | K — complete, consistent |
| `login_id_registry` | **KEEP** | L — resolution + atomic uniqueness; clean 3 orphans (C3) + Abdul stale entry (§9.4) |
| `phone_index` | **KEEP** | M — transactional uniqueness; clean 2 orphans (C4) |
| `teacher_assignments` | **KEEP** | N — authorization scope source of truth |
| `audit_logs` | **KEEP** | Compliance trail; `targetType` field → REMOVE (C6, optional/cosmetic) |
| `notifications` (0 docs) | **KEEP** | Live code path (holiday notifications); empty is correct idle state |
| `device_sessions`, `student_addition_requests`, `attendance_permission_requests`, `batches` (0 docs) | **REVIEW** | P9 — dormant-but-coded workflows; decide with P1, not by emptiness |
| Firestore indexes ×7 | **KEEP** except audit composites → **REMOVE (P8)** after query-log check | §2/§7 |
| Security Rules (`Students get:true`, `profileActive` path, legacy `|| true` reads) | **MODIFY (priority)** | Separate approved rules deploy; see §7 |

---
*End of assessment. No database, code, rules, or deployment changes were made. Awaiting explicit approval before any cleanup step.*
