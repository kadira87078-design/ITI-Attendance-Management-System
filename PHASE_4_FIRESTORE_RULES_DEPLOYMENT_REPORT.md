# PHASE 4C — FIRESTORE SECURITY RULES DEPLOYMENT REPORT

- **Date:** 2026-12-19 · **Project:** `iti-attendance-system-dd901` · **Deploy:** `firebase deploy --only firestore:rules` (no Storage/Functions rules touched)
- **Status: DEPLOYED AND VERIFIED BY READ-BACK**

## Pre-deployment
- Emulator rules tests re-run immediately before deploy (`rulesClient.test.js` against local `demo-iti` emulator with throwaway seeded fixtures, working-tree rules): **11 pass, 0 fail** — including new PHONE INDEX deny test (all roles + unauthenticated read/write denied).
- Live rules snapshot (read-only Rules API via the repo's existing snapshot script, service-account env): serving ruleset was still `…/35b5e339-70b5-46cc-b460-af0b3843c9b6` (17 Dec HEAD rules, 343 lines). Diff to repo `backend/firestore.rules` was exactly the reviewed **+28 / −31 lines**: owner profile-write allowances on `users`/`students`/`teachers` replaced by `allow update: if false`, plus explicit `phone_index` deny block. No other collection behaviour changes.

## Deployment
- `firebase deploy --only firestore:rules --project iti-attendance-system-dd901` from `backend/`: compiled successfully (only pre-existing unused-helper warnings), uploaded, released to `cloud.firestore` — “Deploy complete”.
- **Read-back verification:** post-deploy snapshot via the same Rules API returned new ruleset `…/dfc93491-f02f-4f72-9878-a507c10a70b1`, and the retrieved source is **line-for-line identical** to committed `backend/firestore.rules` (340 = 340 lines, equality checked programmatically).

## Effect on roles (confirmed by emulator + Phase 6 live tests)
- Writes: all client profile/contact/name/phone writes denied on `users`/`students`/`teachers` for every role (backend Admin SDK is the only writer); `phone_index` fully client-denied; `ensureUserProfile` ADMIN-create of TEACHER/STUDENT users docs still permitted (retained create rule) — the sole remaining client write in the frontend.
- Reads unchanged: institute-wide staff reads, teacher scoping, student own-only, trades any-active — all emulator-verified and live-tested in Phase 6 (student direct PATCH → 403; cross-student getStudent → 403 via backend).
- Attendance/enrollment workflows use Admin SDK (backend), unaffected.

## Remaining issues
- None for rules themselves. Old cached frontend bundles direct-writing profiles will 403 until refreshed to the Phase 5 build (intended; backend-routed writes replace them).

## Rollback
Restore previous rules from git (`git show a9db359:backend/firestore.rules` into a scratch copy), `firebase deploy --only firestore:rules`, then read back and diff to confirm the prior ruleset is serving. Note rollback re-opens direct owner writes — pair with backend/frontend rollback if fully reverting (see Phase 3/5 reports).
