# PHASE 2.2 — BLOCKER FIX REPORT (B1, B2, B3)

- **Date:** 2026-12-19 · **Project:** `iti-attendance-system-dd901`
- **Status:** All three blockers resolved locally and committed/pushed (`c1d2531` on `origin/main`). No production data changed in this phase.

## B1 — Git / deployment preparation
- Inventoried working tree vs HEAD `a9db359`: 27 tracked modified files + Phase 2 new files; pre-existing untracked artifacts (login JSONs, xlsx demos, bootstrap emulator scripts, deployment-backup dir, older phase reports) explicitly **excluded**.
- Staged only: all tracked modifications (`git add -u`) + approved new files (`phone-uniqueness-migration.cjs`, `phoneMigration.test.js`, `profilePhone.test.js`, `frontend/src/utils/phone.js`, `frontend/tests/phoneAndTrades.test.js`, `frontend/tests/profilePhase2.test.js`, `docs/legacy-student-credentials-procedure.md`, Phase 1/2/2.1 reports). Secret-pattern scan of staged diff (`BEGIN PRIVATE KEY`, `private_key=`, `AIza…`): **0 hits**. No `.env` files, credentials, or service-account keys staged (the Admin SDK key file lives outside the repo in Downloads and was never copied in).
- Branch/remote: `main` → `https://github.com/kadira87078-design/ITI-Attendance-Management-System` (pre-existing remote, no credentials embedded).
- Commit `c1d2531` “Phase 2 fixes: … (incl. Phase 2.1 B2 trade canonicalization and B3 migration hardening)”, **37 files, +4052/−326**, pushed successfully (`a9db359..c1d2531 main -> main`). This same push triggered the Render deployment verified in Phase 3.
- Firebase Hosting config verified: `backend/firebase.json` → `hosting-public`, `--project iti-attendance-system-dd901` used for all Firebase CLI operations; CLI logged in (account not recorded here).

## B2 — Trade ID case sensitivity (mandatory)
Backend canonicalization (store actual trade doc ID, never caller case):
- `provisionStudent`: captures `tradeDoc.id` as `canonicalTradeId`; used for stored `tradeId`, Login ID, audit, and return value.
- `updateStudent` **and** `updateTeacher`: `updateData.tradeId = tradeCheck.id`.
- `updateExistingStudent` (bulk upsert): `updates.tradeId = tradeDoc.id`, Login ID from canonical ID.
- Already-canonical paths verified unchanged: `assignStudentToTrade` (stores `tradeDoc.id`), device-sync resolve (`canonicalTradeId = tradeSnap.id` feeding `provisionStudent`).
Frontend case-insensitive comparisons (legacy stored values):
- `authService`: `profile.trades` normalized to upper-case trimmed codes (student + teacher branches).
- `TradesPage`: visibility filter compares upper-cased trimmed codes; `tradeService` student count matches case-insensitively against listed canonical IDs; `TradeDetailPage` guard compares case-insensitively.
Regression tests: backend behavioral test (lowercase `racs` input → stored/returned `RACS`, Login ID `7001RACS@LMIT`) + frontend source assertions. Production data check (read-only, Phase 4A): 5 students, 2 assigned, **0 lowercase tradeIds, 0 unknown trades** — no production corrections required.

## B3 — Phone migration hardening (`backend/server/scripts/phone-uniqueness-migration.cjs`, rewritten)
1. Dry-run now reads existing `phone_index` records (`existingIndexEntries`) and partitions planned phones into `reservations` / `alreadyReserved` / `existing-index-foreign-owner` conflicts / `indexOrphans` (inconsistencies) **before** any apply.
2. Foreign entries are never overwritten (planner exclusion + apply-time transaction owner re-check).
3. Unsafe `ownerUidOf` doc-ID fallback removed: students require the `uid` field; users/teachers require doc-ID/uid-field agreement; otherwise the doc is reported in `unresolvedOwner` and skipped (never reserved under a studentKey).
4. Duplicates across owners → `conflicts`; divergent mirrors → `divergent`; invalid → `invalid`; missing → `missing` (listed, never invented; `parentGuardianPhone` untouched).
5. Detailed dry-run summary counts incl. `blockingItems`.
6. Idempotent apply (already-reserved recognized; mirroring only fills differing `phoneNormalized`).
7. Safe rollback: `--rollback --report=<apply-report>` lists deletions dry by default; `--execute` + `ITI_PHONE_MIGRATION_APPLY=1` deletes **only** entries in `apply.appliedReservations` whose current owner still matches — subsequently changed/foreign entries are skipped, never deleted. Refuses reports without `appliedReservations`.
8. Auditable report: plan always written; apply appends `apply{reserved, mirrored, skippedForeign, failures[], appliedReservations[]}` and rewrites the report. Apply loop is fault-isolated per reservation.
9. Gates verified live in this session: no-env run and `--apply` without the env gate both refuse (exit 2) before any Admin SDK load. Planner tests cover mirrors, cross-owner duplicates, divergent mirrors, unresolved-owner students, existing-index foreign/already-reserved/orphans, invalid/missing (suite in §Tests).

## Tests executed (Phase 2.2)
- Backend server full: **173 pass, 0 fail** (incl. new B2 canonicalization + phone-required provision tests, hardened planner tests, sync tests).
- Frontend: **96 pass, 0 fail**; build success (asset `index-CIl1C_jE.js`); ESLint clean on all changed files.
- Functions: `tsc --noEmit` exit 0; Jest **226 passed, 18 skipped** (emulator suites self-skip; run separately under emulator in Phase 2.2/4C where applicable).
- Migration refusal probes: exit 2 as designed (no credentials configured in those probes).

## Remaining issues
- Production duplicate phone (3 owners) unresolved — Phase 4A/4B reports; manual resolution required, no automatic owner choice.
- This commit is the Render production source as of push time; later phase reports are committed separately and do not change backend code.

## Rollback
Revert commit `c1d2531` (`git revert c1d2531`) and redeploy Render from the reverted tree; hosting/rules rollbacks per their phase reports. B2/B3 code changes are additive/canonicalizing — reverting restores prior storage behaviour; records canonicalized meanwhile keep canonical IDs (valid under both versions' reads, frontend compare is case-insensitive in new code and exact-match in old code would still match canonical upper-case IDs).
