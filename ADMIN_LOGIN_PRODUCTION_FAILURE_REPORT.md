# ADMIN LOGIN PRODUCTION FAILURE REPORT

## Incident Summary
After Phase 5 deployment, the existing Admin login (Login ID / Email: `admin@iti-attendance.edu`, Password: `TestPass123456`) failed with "Invalid login ID or password. Please try again." on https://iti-attendance-system-dd901.web.app

## Live Test Results

### Step 1 — Open LIVE Website
- Opened https://iti-attendance-system-dd901.web.app in a real browser.
- Confirmed the LIVE production site (bundle `index-CCLRaCqD.js`).
- Login page rendered with form ("Email, Login ID or username" + password).

### Step 2 — First Live Login Attempt (FAILED)
- Entered Login ID `admin@iti-attendance.edu` and password `TestPass123456`, clicked Sign in.
- Result: **"Invalid login ID or password. Please try again."** (login page stayed, error banner shown).

### Network Evidence (first attempt)
- `POST https://iti-attendance-backend.onrender.com/call/verifyLoginId` → **200**
  - Request body: `{"data":{"loginId":"admin@iti-attendance.edu"}}`
  - Response: `{"result":{"uid":"T23gEp8ex5UT8wHvYEbmpdcRzYe2","role":"ADMIN","loginId":"admin@iti-attendance.edu","email":"admin@iti-attendance.edu"}}`
  - → Login ID resolved correctly to the existing Admin UID, role ADMIN, email `admin@iti-attendance.edu`.
- `POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword` → **200**
  - Request body: `{"returnSecureToken":true,"email":"admin@iti-attendance.edu","password":"TestPass123456","clientType":"CLIENT_TYPE_WEB"}`
  - Response: **200 OK** with idToken, `localId: T23gEp8ex5UT8wHvYEbmpdcRzYe2`, `email: admin@iti-attendance.edu`.
  - → **Password was correct; Firebase Auth sign-in succeeded.**
- No successful profile load followed; the app signed out and showed the generic error.

### Step 3 — Root Cause Investigation

The failure was **after** successful authentication, during the frontend's post-login profile loading (`authService.loadUserProfile` → `readUserProfile`).

**Evidence:**
- Production data (queried read-only via the service account):
  - Admin UID `T23gEp8ex5UT8wHvYEbmpdcRzYe2` exists in Firebase Auth, not disabled, custom claims `{"role":"ADMIN"}`.
  - Profile exists in Firestore `admins` collection with doc ID = UID, containing `status: "ACTIVE"` and **no** `isActive` field.
- Firestore rules (`backend/firestore.rules`) define:
  ```
  function profileActive(collection) {
    return exists(...) && get(...).data.get('isActive', false) == true;
  }
  ```
  The Admin profile has `status: "ACTIVE"` (string) but no `isActive: true`, so `profileActive('admins')` evaluates to **false**.
- Consequently `isAdmin()` is false, and the rule for `match /admins/{uid}` (`allow read: if isAdmin() || isPrincipal();`) denies the client-side `getDoc` of the Admin profile.
- The frontend `readUserProfile` probes `admins/{uid}` (and other role collections); all reads are denied → `userSnap` stays null → throws "Your account has no application profile."
- The thrown error is caught in the login flow and displayed as the anti-enumeration generic message "Invalid login ID or password. Please try again."

**Conclusion:** The password and account were fine; the Firestore security rules were too strict for the legacy profile format. The backend `statusFromProfile()` already accepted both `isActive: true` and `status: "ACTIVE"`; the rules only accepted the former.

## Fix Applied

Smallest necessary change: update the Firestore rules `profileActive()` function to accept the legacy `status: "ACTIVE"` format in addition to `isActive: true`.

### Files changed
- `backend/firestore.rules` — `profileActive()` now returns true if the profile doc exists AND (`isActive == true` OR `status == "ACTIVE"`).
- `backend/functions/tests/trades.rules.test.ts` — added regression test: "accepts legacy profile status 'ACTIVE' (no isActive) for role-active access".

No production data was modified (no data changes made).

### Deployment of rules
- Command: `firebase deploy --only firestore:rules --project iti-attendance-system-dd901`
- Result: rules compiled and released successfully.

### Regression tests
- All three rules suites: **19/19 pass** (trades, students, batches), including the new legacy-format test.

## Step 4 — Second Live Login (SUCCESSFUL)

- Re-opened the LIVE site and logged in again with the exact same credentials (Login ID `admin@iti-attendance.edu`, Password `TestPass123456`).
- Result: **Login succeeded**; the app redirected to `/dashboard`.
- Dashboard opened (Institute overview, attendance calendar, etc.).
- ADMIN role confirmed: admin-only UI elements visible (e.g., "Add student", "Bulk Assign", trade edit/deactivate/delete actions on the Trades page).

## Confirmation Checklist

- [x] Existing Admin UIDs preserved: `T23gEp8ex5UT8wHvYEbmpdcRzYe2`, `uXkvnuzWCAbvWueKncEJZTSsBrl2`
- [x] No password resets or credential changes (password was correct all along)
- [x] No Admin account deletions or recreations
- [x] No custom claims modifications (claims were already `{"role":"ADMIN"}`)
- [x] Firebase Auth accounts still exist and are not disabled
- [x] No production data modified (rules-only change)
- [x] Production login flow: Admin enters Login ID + password → successful authentication → dashboard
- [x] Rules tests pass (19/19)
- [x] Frontend/backend test suites unchanged (no code changes to frontend/backend)

## Notes

- The root cause was a rules/data format mismatch, not a credential issue.
- The existing Admin profile (in `admins` collection) uses the legacy `status: "ACTIVE"` field; the rules now accept it, matching the backend `statusFromProfile()` behavior.
- The second Admin UID (`uXkvnuzWCAbvWueKncEJZTSsBrl2`) has no profile document; this was pre-existing and is unrelated to this login issue (the tested Admin is the first UID).

## Report Classification

- **Severity**: High (production login broken for existing Admin)
- **Root Cause**: Firestore rules `profileActive()` rejected legacy `status: "ACTIVE"` profile format
- **Phase**: 5 (reconciliation deployment)
- **Safety**: Rules-only change; no data, credential, UID, or claim modifications; no password reset
