# Phase 11 — Production Migration Plan (Planning Only — Nothing Executed)

Project root (confirmed): `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
Locked decisions honoured throughout: `backend/server/` authoritative; `backend/functions/` never deployed; `{FirebaseAuthUID}_{YYYY-MM-DD}` attendance IDs; nine approved collections; `(default)` DB; `holiday_requests` retained.
Legend: **[FACT]** = verified in repo/HEAD/reports · **[PROPOSED]** = migration decision recommended, requires approval · **[UNKNOWN]** = cannot be confirmed without a production export (not accessed) · **[BLOCKED]** = cannot proceed without production access/credentials/windows.

## 1. Current vs approved architecture

| Area | Legacy production (HEAD `10ff0a0`, per repo deployment reports) [FACT] | Approved target (working tree, Phases 1–9) [FACT] |
|---|---|---|
| Identity profile | `users/{uid}` authoritative (`role`, `status`, `uid` fields); role mirrors in lowercase `students/{studentKey}` (Auth UID in `uid` field), `teachers/{uid}` | Role collections only: `admins/{uid}`, `Principals/{uid}`, `Teachers/{uid}`, `Students/{uid}`; doc ID = Auth UID; `isActive` boolean; login via custom claim → role collection |
| Students doc ID | `studentKey` = `studentname_rollnumber` (`studentKeyFromNameRoll`, HEAD handlers) | Auth UID |
| Trades | `trades/{code}` + legacy fields (`level`, `fullName`, …) | `Trades/{code}`: `name, code, status, capacity` |
| Attendance | Rich `attendance_records` (`studentUid`=student doc ID, `studentName, rollNumber, tradeId, batchId, subjectId, checkInTime/checkOutTime` strings, `source/markedBy/punches/syncBatchId…`, subject-suffixed IDs possible) **plus** lean `students/{id}/attendance/{date}` mirror (`attendanceSync.js dailyAttendanceRef` at HEAD) | `attendance_records/{authUid}_{date}` with exactly `studentId, date, inTime, outTime, status` |
| Holidays | No shared `Holidays` collection: frontend session-local extra holidays + `holiday_requests` workflow (teacher/student → principal decision, no holiday doc created) | `Holidays/{YYYY-MM-DD_NAME}` approved fields; approval creates docs; frontend reads via backend |
| Audit | `audit_logs` with `actorUid/targetUid` | `performedBy/targetId/targetType/details/createdAt` |
| Login ID | Stored on profile/`users` docs; **no `login_id_registry` references at HEAD** | `login_id_registry/{loginId}` = `{role, accountUid, createdAt}` |
| Rules | Based on `users/{uid}.role/.status` (`callerDoc()`), matches for `users, students, teachers, trades, batches, class_groups, reports`, device/request collections | Nine collections only, claim + profile `isActive`, trade-scoped holidays, deny-by-default (Phase 5) |
| Backend transport | Render-deployed Express (Phase 3 report: deployed & verified 2026-12-19) + Firebase Hosting (Phase 5 report: live) | Same Express codebase, migrated handlers (uncommitted in working tree) |

**[UNKNOWN]** Actual production document counts, field presence per document, Auth user count/claims state, whether the Phase 4 phone migration left any conflicting docs, Render service env/secret-file state, and current live build hash. The dated audit in `attendance-sync/audit_reports/` describes a *different* path/instance (demo seeding) and must **not** be treated as the production inventory.

## 2. Collection migration mapping

General principles **[PROPOSED]**: copy, never move/delete legacy docs during migration; new collections populated by a rehearsed, idempotent script run with Admin SDK; legacy collections remain intact until post-migration validation + rollback window closes.

| Legacy | Destination | Field mapping | Doc ID mapping | Reference updates | Preservation / risks | Validation |
|---|---|---|---|---|---|---|
| `users/{uid}` (all roles) | Split by `role` → `admins` / `Principals` / `Teachers` / `Students` | `name, loginId, email, phone` direct; `isActive ← (status=="ACTIVE")`; `tradeId` (Teacher/Student from role mirror, else `""`); `rollNumber` (Student mirror); `mustChangePassword` (Principal: `true` if newly migrated, else existing value/unknown→`true`); `createdAt/updatedAt` preserved. Drop `role/status/uid/phoneNormalized/username/address…` into a **quarantine copy** (see risks) | `users/{uid}` → `{roleColl}/{uid}` (UID preserved) | `login_id_registry` build (§3); rules switch | Risk: role mirror missing/divergent (two copies drifted — known HEAD issue); dual-source conflicts need precedence rule (role mirror wins for tradeId/roll; `users` wins for status) **[PROPOSED]** | Per-UID reconciliation report: counts by role, conflict list, sample logins in rehearsal |
| `students/{studentKey}` | `Students/{uid}` | Merge with `users` row above; `uid` field → doc ID | `studentKey` → embedded `uid` field (fallback: `users` lookup by rollNumber+tradeId) | Attendance `studentUid` remap (§4) | Risk: docs with no `uid` and no matching `users` (seed-bypass docs existed in demo data) → quarantine, never guess | Orphan list must be 0 unresolved or explicitly waived |
| `teachers/{uid}` | `Teachers/{uid}` | As `users` split; `tradeId` direct | Same UID | Teacher assignments keyed by UID — unchanged | Low risk | Count parity `teachers`→`Teachers` |
| `admins` / `principals` (lowercase) | `admins` / `Principals` | HEAD server code has **no such collections** (principals/admins lived in `users` by role) **[FACT]** | n/a — sourced from `users` | — | If a production export shows such collections (scripts/manual edits), map by UID with same field rules | Export-driven check |
| `trades/{code}` | `Trades/{code}` | `name←name/fullName, code, status, capacity` | Same code, upper-cased | `tradeId` references are code strings — unchanged | Drop `level` etc. to quarantine; capacity default if missing | Count + code-set equality |
| Attendance: rich `attendance_records` + lean `students/{id}/attendance/{date}` | `attendance_records/{authUid}_{date}` | `studentId ← resolved Auth UID`; `date` direct; `inTime ← inTime ?? checkInTime` (+lean), `outTime ← outTime ?? checkOutTime` (+lean); `status` direct. All other rich fields → quarantine record | `studentUid_{date}[_subject]` / lean `{id}/{date}` → `{authUid}_{date}` | Report/history readers already field-based (§4) | Duplicates per (student,date): merge rule in §4; subject-suffixed docs collapse to one daily record | Per-student date-count reconciliation; sample punch equality |
| Holidays (none shared) + `holiday_requests` | `Holidays/{date}_{NAME}` for approved requests going forward; **retain `holiday_requests` as-is** | On approval only (already implemented): `name←reason, date, description←reason, scope←tradeId?TRADE:GLOBAL, tradeIds, createdBy←decider UID, createdAt` | `YYYY-MM-DD_HOLIDAYNAME` slug | Frontend reads `Holidays` | Historical approved requests: **[PROPOSED]** backfill optional — decide; default no backfill (preserve requests as record) | Approval rehearsal creates exactly 1 doc/date in range |
| `audit_logs` (`actorUid/targetUid`) | Same collection, **new writes only** compliant | Historical: leave untouched; readers tolerate both (`performedBy??actorUid`) — optionally backfill `targetType:"UNKNOWN"` **[PROPOSED: skip]** | Unchanged (auto IDs) | Indexes: new-field indexes apply to new docs; historical queries by old fields may need old indexes retained during transition | Low | Spot-check recent logs post-migration |
| `teacher_assignments` | **Retained, no migration** | — | Deterministic IDs unchanged | Teacher scope authz depends on it | Retiring needs replacement scope from `Teachers.tradeId` | Scope tests post-migration (Phase 9 style) |
| `batches` | **Retained** | — | — | Validation in provisioning/sync | Future decision only | — |
| `phone_index` | **Retained** | Ownership = UID — unchanged by UID-preserving migration | Phone → `{uid}` | — | Must stay consistent with migrated profiles' phones | Conflict scan = 0 |
| `device_registrations` / `device_sessions` | **Retained** | — | — | RFID/machine auth | Device re-enrolment if touched — avoid | Device auth rehearsal |
| `student_addition_requests`, `attendance_permission_requests` | **Retained** | — | — | Onboarding/permission workflows | Pending items must survive cutover | Pending-count parity |
| `class_groups`, `reports` (HEAD rules only; no server refs found) | No destination | — | — | — | **[UNKNOWN]** whether prod docs exist; export decides | Export check |

Quarantine **[PROPOSED]**: script writes a migration report (JSON) listing every dropped legacy field value per doc and every unresolved reference. Legacy collections stay in place until rollback window closes; nothing is deleted by the migration.

## 3. Authentication & account identity strategy

- **Preserve every existing Auth UID** — no new accounts, no password resets (passwords are not exportable and must not be touched). **[FACT]** Auth is project-level; custom claims already carry `role` (set at provisioning, HEAD and new code consistently).
- Mapping: for each Auth user (from export), resolve profile source in order: role collection (if any) → `users/{uid}` (`role` field/claim) → role mirror (`students.uid==uid` / `teachers/{uid}`). Conflicts → manual-review list, never auto-guess role.
- `isActive`: from `users.status` if present, else Auth `disabled` flag inverted; disagreements flagged (disabled Auth + ACTIVE profile and vice versa).
- `login_id_registry` build: from profile `loginId` values — exact-case ID, `{role, accountUid, createdAt: serverTimestamp-or-migrated}`. Duplicate Login IDs → collision list blocking cutover until resolved by an operator (renaming a Login ID changes user-facing credentials — **[BLOCKED]** on operator decision per collision).
- Missing profiles (Auth user with no source doc) → quarantine list; **[PROPOSED]** create minimal profile only with operator-supplied role/name, else account stays unable to log in (same as today).
- Orphan registry entries (none expected pre-migration since registry is new) → drop only from the *new* registry build, logged.
- **Login validation post-migration:** in rehearsal, mint/verify tokens for migrated UIDs against emulator Auth with imported claims (passwords cannot be imported — validate via custom-token/session simulation + direct rules reads per role, as in Phase 9), plus one operator-supervised real login per role in the cutover window (test accounts, not user passwords).

## 4. Attendance migration strategy

- Resolve `studentUid`/lean parent ID → Auth UID via `students.uid` field, else `users` by roll+trade, else quarantine (never guess).
- Group all records (rich + lean + subject-suffixed) by `(authUid, date)`. Merge **[PROPOSED rule]**: `inTime` = earliest punch, `outTime` = latest punch, `status` precedence: manual-marked LATE/ABSENT beats sync PRESENT only if explicitly flagged `source:MANUAL` (legacy marker), else latest `updatedAt` wins; every discarded punch value recorded in migration report.
- Timezone: legacy `checkInTime` strings are wall-clock; convert using `Asia/Kolkata` explicitly (not server-local) to Timestamp, and verify round-trip (`HH:MM` equality) for every migrated doc. Lean display strings (`"09:05 AM"`) parse to the same wall-clock.
- Roll-number changes: irrelevant post-migration (ID is Auth UID) — the migration report should still record roll at migration time for audit.
- Duplicate prevention post-migration is structural (deterministic ID + `create()` semantics in writers).
- Rollback safety: originals untouched; new docs written to the *same* `attendance_records` collection would intermix with legacy rich docs — **[PROPOSED]** run migration with legacy writers stopped (maintenance window), then flip rules/backend; rollback = restore backup + redeploy prior backend/rules (legacy docs untouched throughout).

## 5. Legacy workflow preservation plan [FACT-based]
Must remain operational through and after migration (Phase 7/8 inventory): `teacher_assignments` (teacher scope), `batches` (validation), `phone_index` (phone uniqueness — UID-keyed, survives UID-preserving migration unchanged), `device_registrations`/`device_sessions` (RFID/sync auth), `student_addition_requests`, `attendance_permission_requests`, `holiday_requests` (approval creates `Holidays`). None are deleted/renamed by this plan. Each needs a separate, approved replacement project before retirement (Phase 9+ recommendations in Phase 7 report §8).

## 6. Backup & recovery plan [PROPOSED — nothing exists today: FACT, `backups/` dirs are empty]
- **Firestore:** managed export (`gcloud firestore export` to a dedicated GCS bucket, versioning on) **before** any migration step. Verify: export manifest + per-collection doc counts vs pre-export query counts (difference = 0), spot-restore into an isolated demo project.
- **Auth identity:** Admin SDK list-users export (uid/email/claims/disabled/displayName — **no passwords exist to export**) to encrypted operator storage; recovery = same Auth project preserved + claims re-applied from export if ever needed.
- **Storage:** bucket inventory + copy (gsutil mirror to backup bucket) if any objects exist **[UNKNOWN]**.
- **Config/rules/indexes:** snapshot serving rules/indexes via Firebase APIs (Phase 4 report shows this was done then) + git tag of the exact release commit.
- **Recovery decision:** rollback triggers = post-migration validation failures in §8 criteria; rollback = restore export to `(default)` (or point prior backend/rules at untouched legacy collections during the dual-shape window) + redeploy prior commit. Estimated windows must be measured in rehearsal, not assumed. **[BLOCKED]** BGM: all backup steps require production credentials/access — not available in this phase.

## 7. Ordered migration sequence (dependencies in brackets)
1. **Pre-migration inventory** [read-only export: collections, counts, field-presence samples, Auth list, claims] →
2. **Verified backup** (§6) [1] →
3. **Rehearsal** (§8) on restored copy [2] →
4. **Identity mapping** (§3 conflict/quarantine lists resolved or waived) [1] →
5. **Profile + registry migration** (copy into approved collections; legacy untouched) [2,3,4] →
6. **Trade compatibility** (`Trades` copy; verify `tradeId` references resolve) [5] →
7. **Attendance migration** (§4 merge, maintenance window, writers stopped) [2,3,5] →
8. **Holiday continuity** (no-op for stored data; approvals start creating `Holidays`; decide historical backfill) [5] →
9. **Rules/indexes transition** (deploy new rules **only after** 5–7 verified; old collections remain but client-inaccessible) [5,6,7] →
10. **Coordinated release** (commit tag → Render backend → hosting build with real `VITE_BACKEND_API_URL`; fix `hosting.public` first) [9] →
11. **Post-migration validation** (§8 criteria against production-adjacent checks + operator-supervised per-role logins) [10] →
12. **Rollback decision window** (defined duration; legacy data still intact for revert) [11] → only then schedule legacy cleanup as a separate approved phase.

## 8. Migration rehearsal test plan (measurable)
Dataset: restored backup copy **or** synthetic equivalent (if restore refused): ≥3 roles × trades, inactive users, duplicate Login IDs, missing profiles, orphans.
Pass/fail criteria (all must pass):
- Identity: 100% Auth UIDs mapped or quarantined-with-reason; 0 duplicate Login IDs in built registry; every migrated profile doc ID == Auth UID; approved-field set exact per collection (schema validator over 100% of docs).
- Attendance: per-(student,date) count parity (rich+lean+suffixed → 1 target doc); 100% of in/out times round-trip equal (HH:MM); 0 unresolved student references; duplicate-mark attempt post-migration creates 0 new docs.
- Workflows: teacher sees only assigned-trade students; holiday approval creates exactly range-length `Holidays` docs; cross-trade holiday read denied; inactive login denied.
- Rollback: restore-from-backup rehearsal completes with doc-count parity = 100% and spot-check logins (emulator custom tokens) succeed per role.
- Rehearsal is repeatable from a clean target in < agreed window (measure; record actual).

## 9. Critical risks & blockers
- **CRITICAL [FACT]:** deploying new rules/backend before data migration locks out legacy-shaped production data (Phase 10 C1/C2).
- **CRITICAL [UNKNOWN]:** production data shape/counts/orphans unknown — every mapping above must be re-validated against the step-1 inventory; divergent mirrors (`users` vs role doc) may be common.
- **HIGH [BLOCKED]:** no backup exists; creating one needs production access + a maintenance window (owner approval).
- **HIGH [FACT]:** release not committed (working tree ≠ HEAD `10ff0a0`); hosting target/`VITE_BACKEND_API_URL` unresolved (Phase 10 C3/H1).
- **MEDIUM:** manual-marker loss in attendance merge (Phase 3/6 noted); Login-ID collisions may require user-facing changes; Render free-plan limits during cutover.

## 10. Information still required from production inventory
Collection list + per-collection doc counts; per-collection field-presence samples; Auth user count + claim/disabled distribution; `users.role` distribution; students with missing `uid`; duplicate Login IDs; attendance doc-ID shapes present (subject-suffixed? lean subcollections?); `teacher_assignments` count vs teachers; storage bucket object inventory; current serving rules/indexes snapshot; Render service env/secret-file status (names only, no values).

## 11. Phase 12 recommendations
1. Execute §7 steps 1–3 only (inventory → backup → rehearsal on restored copy) under a separate approval with production read/export credentials.
2. Resolve blockers in §9 (commit/tag release, hosting config, backend URL, assignment-read transport).
3. Rehearse rollback with timed restore before any production write.
4. Only then schedule the §7 step 4+ cutover window with operator-supervised validation.

**Confirmation:** planning only — no production access, no migration execution, no deployment, no source/config/data changes in this phase.
