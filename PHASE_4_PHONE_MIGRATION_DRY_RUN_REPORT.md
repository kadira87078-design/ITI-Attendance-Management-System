# PHASE 4A — PHONE MIGRATION DRY-RUN REPORT (PRODUCTION, READ-ONLY)

- **Date:** 2026-12-19 · **Project:** `iti-attendance-system-dd901` · **Mode:** hardened migration script, **dry-run only — zero writes**
- **Command shape:** `node scripts/phone-uniqueness-migration.cjs --report=<local temp path>` with Admin credentials from the existing local service-account file (path/content never recorded here). The detailed JSON report (containing phone numbers) was written to a local temp file **outside the repo** and is not committed.
- **Production project verification:** Firestore `(default)` via service account for `iti-attendance-system-dd901`; collection reads only.

## Dry-run results (counts only — no phone numbers or UIDs in this report)

| Metric | Count |
|---|---|
| Total entries read (`users` + `students` + `teachers`) | **16** (users 10, students 5, teachers 1) |
| Existing `phone_index` entries | **0** |
| Eligible reservations | **0** |
| Already-reserved (correct index exists) | 0 |
| Conflicts | **1** — one normalized number claimed by **3 owners** (roles TEACHER, PRINCIPAL, ADMIN; sources in `teachers` + `users`; duplicate-across-owners) |
| Divergent mirrors (same owner, different numbers) | 0 |
| Invalid legacy numbers | 0 |
| Missing phone numbers | **12 docs** (users 7, students 5) |
| Unresolved-ownership records | 0 |
| Orphan index entries | 0 |
| Blocking items | **1** (the duplicate conflict) |

Distinct users by role in production snapshot: ADMIN 1, PRINCIPAL 3, TEACHER 1, STUDENT 5. Trades: 2. Students: 5 assigned/unassigned split 2 assigned / 3 unassigned (B2 data check: **0 lowercase tradeIds, 0 unknown trades** — no production trade corrections needed).

## Interpretation
- The only phone number present in production data is a single normalized number shared by three staff accounts (ADMIN + PRINCIPAL + TEACHER test-seeded accounts). **No owner was chosen automatically** (per brief). Until the institute designates the correct owner (or assigns fresh unique numbers to the other two via profile/admin update flows — the live backend now enforces this), that number correctly remains unreserved in `phone_index` (currently empty).
- Every other account has no phone on file (students: 5/5 missing). Per approved decision, **no numbers were invented**; missing-phone users are unaffected (phone is not a login factor) and gain uniqueness enforcement whenever a number is next set/saved.
- Enforcement is already live for new writes: the deployed backend's conflict scan (including legacy raw-phone scan) rejects any *new* claim on the shared number by a fourth party, and rejects re-saves of the shared number by any of the three owners until duplicates are resolved (each such save sees the other owners). Resolving = change two owners to fresh unique numbers through their profile/admin flows; the third owner's number can then be reserved by re-running apply.

## Decision
**Apply NOT executed** — brief gate: "Do not apply the migration if unresolved ownership conflicts or duplicate numbers remain," and independently there are **zero eligible reservations** to apply. See `PHASE_4_PHONE_MIGRATION_FINAL_REPORT.md`.

## Rollback
Dry-run performed no writes; nothing to roll back. The temp JSON report can be deleted locally; this summary report is the auditable record retained in-repo (counts/roles only).
