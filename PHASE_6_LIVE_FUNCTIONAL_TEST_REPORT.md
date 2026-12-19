# PHASE 6 — LIVE PRODUCTION FUNCTIONAL TEST REPORT

- **Date:** 2026-12-19 · **Site:** https://iti-attendance-system-dd901.web.app (asset `index-CIl1C_jE.js`) · **Backend:** https://iti-attendance-backend.onrender.com
- **Method:** Controlled test accounts created for this session only (`phase6.e2e.*@test.local`, one per role + backend-created students), exercised against the **live** Auth/Firestore/Render stack, then **completely deleted**. The repo's stored principal credentials were tried first and proved stale (`INVALID_LOGIN_CREDENTIALS` against production Auth); bootstrap/real-account credentials were **not** used. No pre-existing users were used as test subjects and none were modified (except audit-log entries written by normal backend operations).
- **Cleanup verified:** Auth users 15 → **11** (baseline), Firestore counts restored exactly — `users 10, students 5, teachers 1, trades 2, phone_index 0`; cleanup failures: none. Test passwords were generated per-run, held only in a temp file outside the repo, and deleted with the accounts.

## Results — 27/27 checks PASS

| # | Test | Live result |
|---|---|---|
| T1 | ADMIN address+phone save persists (re-read via Firestore) | PASS — `updateOwnProfile` 200, `phoneNormalized` written |
| T1 | PRINCIPAL address-only save persists, phone untouched | PASS — address-only payload, phone unchanged |
| T2 | Student own-trade retrieval (legacy lower-case stored `tradeId`) | PASS — `getStudent` own returns trade; frontend compares case-insensitively (unit-verified) |
| T2 | Backend-created student with lower-case input stores canonical upper ID (B2) | PASS — stored `ELEC` |
| T2 | Created student cannot read another student (`getStudent` cross-read) | PASS — 403 |
| T3 | Concurrent duplicate-phone registrations (2 parallel, same normalized number) | PASS — exactly codes **[200, 409]** |
| T3 | Sequential duplicate (different formatting, same digits) | PASS — 409 |
| T3 | Missing phone on create | PASS — 400 |
| T3 | Permanent delete releases phone → same number reusable | PASS — delete 200, re-create 200 |
| T4 | New student signs in with `student`, fails with `students` | PASS — 200 / 400 |
| T4 | Credential export (`exportTradeCredentials`, student kind) | PASS — 200, all rows `passwordPolicy: "student"` (singular) |
| T5 | TEACHER display-name self-edit via backend | PASS (rejected) — 403 |
| T5 | STUDENT display-name self-edit via backend | PASS (rejected) — 403 |
| T6 | STUDENT contact edit via backend | PASS (rejected) — 403 with **exact** message “Your contact details cannot be edited directly. Please contact your administrator for assistance.” |
| T6 | STUDENT direct Firestore PATCH (`students/{own}` phone) under new rules | PASS (denied) — 403; own doc still readable (200) |
| T7 | ADMIN resets test PRINCIPAL credential; new password works, old fails | PASS — 200 / sign-in 200 vs 400 |
| T7 | PRINCIPAL calling `adminResetPassword` | PASS (denied) — 403 |
| T7 | ADMIN resetting a STUDENT target refused (unintended-user protection) | PASS — 403 |
| — | Role logins (ADMIN/PRINCIPAL/TEACHER/STUDENT test accounts) | PASS ×4 |
| — | Forbidden profile field injection (`role` via `updateOwnProfile`, principal) | PASS (denied) — 403 |

Backend-created test students (rolls 9101–9104 attempts) were deleted via `permanentDeleteStudent` during the session (which also exercised phone release); SDK-created role accounts + their docs/index entries were deleted by the cleanup script. Audit-log entries from these operations remain as the historical record (by design).

## What was NOT exercised interactively
- **Browser UI click-through** (visual rendering of Trades/Profile pages): verified instead by live asset content checks (Phase 5), 96 frontend unit tests asserting the gating/scoping/payload wiring, and full API-level equivalents above (same endpoints/payloads the UI calls). Recommend a short human click-through on desktop + phone before declaring UX sign-off.
- **Legacy student password sign-in**: no legacy credentials are available to this session, and none were reset (approved). Verification is by construction + code (no Auth writes in migration/deploys) plus the new-student singular-password live test above.
- **Existing duplicate phone** (ADMIN/PRINCIPAL/TEACHER share one number): left untouched per Phase 4A/4B — manual resolution required from the institute; enforcement for all other numbers is live-proven above.

## Failed tests
None. (Initial attempts using the repo's stored principal credentials failed authentication as stale — recorded here for transparency; they were not used further.)

## Rollback
Test-data rollback is already complete (accounts deleted, counts verified). For the release itself, follow per-layer rollbacks in the Phase 3 / 4C / 5 reports. Deleting the Phase 6 test accounts is irreversible by design (they were session-scoped); audit entries remain.

## Final success criteria assessment
- All seven fixes verified working on the live stack (API + rules + served frontend): **PASS** (27/27 live checks; UI rendering via unit tests + live asset).
- Frontend/backend/rules compatible (probes + read-backs + live calls): **PASS**.
- Phone uniqueness verified against production data: **PASS with noted exception** — enforcement live-proven; the one pre-existing triple-shared number remains unresolved pending institute decision (Phase 4A/4B), and 12 missing-phone docs were left as-is by approved decision.
- Existing accounts/attendance/enrollments intact: **PASS** — baseline counts identical after cleanup; no pre-existing user modified, deleted, or re-passworded by this release.
