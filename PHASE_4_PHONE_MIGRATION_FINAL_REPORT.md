# PHASE 4B — PHONE MIGRATION FINAL REPORT (APPLY STOPPED — GATE NOT MET)

- **Date:** 2026-12-19 · **Status: APPLY NOT EXECUTED** (by design — see gate below). No production documents were written by the migration.

## Why apply was stopped
1. Dry-run (Phase 4A) found **1 unresolved duplicate**: a single normalized phone number claimed by 3 owners (ADMIN, PRINCIPAL, TEACHER seeded staff accounts). Brief gate: do not apply while unresolved ownership conflicts/duplicates remain, and never choose an owner automatically.
2. Independently, eligible reservations = **0** (the only number in the database is the disputed one; all other accounts have no phone). Applying would have been a no-op even without the gate.

## Verification that nothing changed
- `phone_index` collection: **0 entries** before and after (dry-run read; Phase 6 cleanup also verified 0 after removing only its own test reservations).
- No Auth passwords touched, no users deleted, no attendance/enrollment/trade records modified by the migration. (Phase 6 separately created and then fully deleted its own labelled test accounts; baseline counts verified restored — see Phase 6 report.)
- Backend uniqueness enforcement is nevertheless **live** (deployed Phase 3): normalization, `phone_index` reservation for new numbers, legacy-scan conflict detection, phone-required registrations — all exercised live in Phase 6 (concurrent duplicate → exactly one success; sequential duplicate → 409; missing phone → 400; delete-release-reuse cycle).

## Required manual resolution (institute action, then re-run)
1. Decide which of the ADMIN/PRINCIPAL/TEACHER accounts should keep the shared number (if any — it appears to be seeded test data).
2. For the other accounts, set fresh unique numbers via their profile (ADMIN/PRINCIPAL self-service `updateOwnProfile`) or ADMIN `updatePrincipal`/`updateTeacher`. The backend will reserve the new numbers immediately.
3. Re-run dry-run (`node scripts/phone-uniqueness-migration.cjs`), confirm `conflicts: 0`, then apply with `ITI_PHONE_MIGRATION_APPLY=1 node scripts/phone-uniqueness-migration.cjs --apply` in a maintenance window; verify report `apply` section and re-dry-run (expect `alreadyReserved` = reserved count, 0 failures).
4. Optionally collect phones for the 12 missing docs operationally (students/teachers/principals) — never invent placeholders.

## Rollback
Nothing applied, nothing to roll back. If a future apply is performed, rollback is owner-checked via the hardened script (`--rollback --report=<apply-report>`, dry listing unless `--execute` + env gate; deletes only entries that apply created and whose owner is unchanged) — see Phase 2.2 report §B3.
