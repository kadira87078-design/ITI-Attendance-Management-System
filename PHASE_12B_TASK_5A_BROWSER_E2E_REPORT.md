# Phase 12B — Task 5A Report: Browser UI E2E Verification

Project: ITI Attendance Management System
Project root: `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project`
Branch/HEAD: `main` @ `10ff0a0` (unchanged)
Date: 2026-12-22
Status: **PARTIAL** (browser UI executed for real; positive Student/Teacher creation blocked by a pre-existing frontend defect — see §5/§6)

No application code was modified. All writes were emulator-only (`demo-iti`) and cleaned up (§12). Passwords are not reproduced in this report.

## 1. Browser automation availability

- No Playwright/Puppeteer/Selenium packages exist in `frontend/node_modules` or `backend/server/node_modules` (checked; none installed, per restrictions).
- The OpenCode in-app Chromium browser **was** available and used (`tools.browser.*`: open/navigate/snapshot/fill/click/wait/screenshot/console/network). System Chrome also exists but was not needed.
- All browser steps below are **actual browser verification** (real DOM interaction with the running Vite app), distinct from Task 5's API-level tests.

## 2. Emulator isolation evidence

- Emulators started as `firebase emulators:start --only auth,firestore --project demo-iti` (Auth 127.0.0.1:9099, Firestore 127.0.0.1:8080, hub 4400). CLI confirmed: *"Detected demo project ID \"demo-iti\", emulated services will use a demo configuration and attempts to access non-emulated services for this project will fail."*
- Backend launched with `FIREBASE_AUTH_EMULATOR_HOST`/`FIRESTORE_EMULATOR_HOST` set **and** `FIREBASE_PROJECT_ID=demo-iti` (admin.js emulator mode, `backend/server/src/admin.js:19-27`); `/health` → `{"status":"ok","checks":{"firestore":"reachable"}}`.
- Frontend (Vite dev) launched with `VITE_FIREBASE_USE_EMULATORS=true`, `VITE_FIREBASE_EMULATOR_PROJECT_ID=demo-iti`, `VITE_FIREBASE_EMULATOR_HOST=127.0.0.1`, `VITE_BACKEND_API_URL=http://127.0.0.1:18081`. No `.env.local` exists to override this. `frontend/src/firebase/config.js:12` restricts emulators to DEV builds; project id resolves to `demo-iti`.
- Production-isolation proof in-browser: the test admin exists **only** in the emulator, yet UI sign-in succeeded; browser network shows Auth calls to `http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-api-key`. No production fallback occurred; production `iti-attendance-system-dd901` received no writes.

## 3. Frontend/backend local URLs

- Frontend: `http://127.0.0.1:5173` (Vite dev, strict port 5173)
- Backend: `http://127.0.0.1:18081` (`/health` OK)
- Emulator UI/hub: `http://127.0.0.1:4400` (hub), Auth 9099, Firestore 8080

## 4. Admin login result — ✅ PASS (browser-verified)

- Fresh emulator admin bootstrapped via the existing script (`ADMIN001@LMIT`, emulator-only).
- Login page renders Login ID + Password only ("Sign in with your Login ID", placeholder `9601ELEC@LMIT`).
- Entered `ADMIN001@LMIT` + approved initial password → redirected to `/dashboard` showing "Administrator / Admin"; dashboard stats rendered. Screenshot captured (§11).
- Console showed non-fatal 401s from background `listHolidays` prefetch (holiday context) — unrelated to login; login itself succeeded.

## 5. Student creation UI result — ⚠️ BLOCKED (positive path), ✅ negative path

- Trade created **through the UI** first: Trades page → Add trade (ELEC) → "Trade created successfully with capacity 50." However the Trades list then fails to render with **"Null value error. for 'list' "** and *0 trades*.
- Students page shows the same list error; the Add-student Trade dropdown contains only "Select trade (required)" — the just-created ELEC trade is **not selectable**.
- Negative test ✅: filled the form (name/roll/phone/email) with no trade and submitted → clear validation: *"Trade is required to create a student account. A Login ID ({RollNumber}{Trade}@LMIT) cannot be generated without a trade."* (screenshot captured). No account was created (verified §10).
- Root cause (pre-existing defect, not introduced here, not fixed per testing-only scope): `tradeService.getTrades()` performs direct Client-SDK reads including a `Students` enrollment-count query (`frontend/src/services/tradeService.js:51-115`) that the deny-by-default rules cannot prove for `list`, so the whole listing rejects and dropdowns stay empty. This matches the long-standing Phase 10 H4 / Phase 12A direct-read findings. The backend `createStudent` path itself is proven good (Task 5 API E2E + unit tests).

## 6. Teacher creation UI result — ⚠️ BLOCKED (positive path), ✅ negative path

- Assign page loads with *"No matching allow statements"* on the assignments list (direct `teacher_assignments` SDK read denied by rules — same pre-existing class of defect).
- Add Teacher dialog opens; Primary trade dropdown contains only "No trade" (same `getTrades()` failure). Filled name/joining date (15-06-2026)/phone/email and submitted → validation: *"Trade is required to generate the teacher Login ID ({Trade}{DDMMYYYY}@LMIT)."* (screenshot captured). No account created (verified §10).
- Credential dialog/copy for teachers therefore **untested in-browser** (blocked upstream by the empty trade list); the dialog's existence/behaviour was verified statically + unit tests in Task 4.

## 7. Credential dialog and copy verification

- Student dialog: **not reached** (creation blocked at trade selection). Copy action untested in-browser.
- Teacher dialog: **not reached** (same block).
- Negative-path dialogs (validation states) were exercised and screenshotted (§11). API-level credential return values were verified in Task 5.

## 8. Student and Teacher login results

- **Not testable in-browser**: no student/teacher accounts could be created through the UI (§5/§6), so UI logins as those roles and their dashboards were not executed.
- Task 5 (API-level) already proved both Login-ID sign-ins and role-correct backend access against the same backend/emulators.

## 9. Dashboard navigation and logout results

- Admin dashboard navigation ✅ (login → dashboard; Trades/Students/Assign pages reachable; trade creation succeeded server-side).
- Logout ✅: user menu → Logout → redirected to `/login` with the login form (screenshot captured); session cleared.

## 10. Firestore/Auth persistence verification (Admin SDK, emulator-only)

- `Trades/ELEC` exists with fields `capacity,code,createdAt,fullName,level,name,status,updatedAt` — UI trade creation persisted ✅.
- `Students` collection: **0 documents**; `Teachers` collection: **0 documents** (blocked creations correctly produced nothing) ✅.
- `login_id_registry`: exactly one entry (`ADMIN001@LMIT`) — no student/teacher mappings were created ✅.
- No Auth accounts exist for the attempted student/teacher test emails ✅.
- No plaintext passwords stored (no password fields in the created trade doc; provisioning writes verified password-free in Tasks 3–5).
- No test data exists in production (all operations targeted `demo-iti` emulator endpoints only).

## 11. Screenshot evidence

Captured in-browser during this task (session images):
1. Admin dashboard after UI login (Administrator/Admin, institute overview stats).
2. Add-student dialog with filled fields and trade-required validation context.
3. Add Teacher dialog (Primary trade = "No trade" only).
4. Login page after logout (session cleared).
Supporting traces: browser network (Auth calls to 127.0.0.1:9099), console log (non-fatal `listHolidays` 401 prefetch noise), emulator hub readiness, backend `/health`.

## 12. Cleanup verification

Scoped to this task's emulator records only, via Admin SDK:
- `Trades/ELEC` deleted (verified absent) ✅
- Test admin Auth user deleted (verified `auth/user-not-found`) ✅; `admins/{uid}` profile and `ADMIN001@LMIT` registry entry deleted (verified absent) ✅
- No pre-existing emulator data was touched (fresh in-memory dataset for this run).
- Backend, frontend dev server, and emulators stopped; no listeners remain on 5173/18081/9099/8080/4400.

## 13. Git state before and after

- Before: branch `main`, HEAD `10ff0a0`, staged: none; 55 short-status entries.
- After: branch/HEAD unchanged; staged: none; 55 entries (this report adds one untracked file). No application files modified; emulator debug log/build output produced no tracked changes.

## 14. Blocked / untested items

1. **BLOCKED (pre-existing defect):** UI Student/Teacher creation with a trade selected — trade dropdowns are empty because `tradeService.getTrades()` fails under security rules ("Null value error. for 'list'", Assign page: "No matching allow statements"). Fixing requires routing those reads through backend callables (code change — out of scope for this testing-only task; recommend a follow-up fix task).
2. **Untested (consequence of #1):** credential dialogs + copy actions in-browser; Student/Teacher UI logins and role dashboards.
3. Non-fatal background `listHolidays` 401 console noise observed (holiday context prefetch without token) — cosmetic, unrelated to the blocked items.

## 15. Final status

**PARTIAL** — Real browser verification passed for: emulator-isolated stack, admin UI login + dashboard, UI trade creation (persisted), both negative validation paths, and logout/session clearing. The positive Student/Teacher creation UI flows are **blocked by the pre-existing trade-listing defect** (§14.1), so credential dialogs/copy and role logins remain browser-untested (API-level equivalents passed in Task 5). No production data was touched and cleanup is verified complete.
