# ADMIN LOGIN PRODUCTION FAILURE REPORT

## Incident Summary
After Phase 5 deployment, existing Admin login fails with "Invalid login ID or password. Please try again." on https://iti-attendance-system-dd901.web.app

## Root Cause

The `verifyLoginId` backend handler (Phase 5 reconciliation fallback) cannot resolve the existing Admin account because **the Admin profile documents do not have the `loginId` field set**.

### Evidence from Code Analysis

1. **Phase 5 change to `verifyLoginId`** (`backend/server/src/handlers.js`, lines 6889-6915):
   - Added reconciliation fallback for accounts without `login_id_registry` entries
   - Fallback searches profile collections (`admins`, `Principals`, `Teachers`, `Students`) via `findProfilesByField("loginId", loginId)`
   - **Requires** the profile document to have a `loginId` field

2. **Existing Admin accounts were created BEFORE the `login_id_registry` and `loginId` profile field existed**:
   - The two Admin UIDs (`T23gEp8ex5UT8wHvYEbmpdcRzYe2`, `uXkvnuzWCAbvWueKncEJZTSsBrl2`) pre-date the login ID system
   - New accounts provisioned through the Phase 5 workflow DO get `loginId` set (e.g., `ADMIN001@LMIT`, `PRINCIPAL001@LMIT`)
   - But existing Admins' profiles lack the `loginId` field

3. **Login flow failure path**:
   - User enters Login ID + password on frontend
   - `loginWithLoginId(loginId, password)` → `authService.loginId()` → `loginIdLogin()`
   - `verifyLoginId(loginId)` called via trusted backend callable
   - Registry lookup finds no entry (empty for old accounts)
   - **Reconciliation fallback runs**: `findProfilesByField("loginId", loginId)` → returns empty (no `loginId` field on profile)
   - Fallthrough: throws `HttpError("not-found", "Login ID not found: ${loginId}")`
   - Caught by `loginIdLogin` → `friendlyAuthError()` → doesn't match Firebase Auth code → default message
   - Login.jsx catch block: message matches `/invalid/` pattern → displays "Invalid login ID or password. Please try again."
   - **Anti-enumeration**: same message shown for both "unknown Login ID" and "wrong password"

4. **The error message is deliberately generic** (anti-enumeration), so the exact failure reason ("Login ID not found") is hidden from the user, but the code path is clear from the backend handler.

### Why it worked before Phase 5
- The original `verifyLoginId` only checked the `login_id_registry` collection
- If the existing Admin had no registry entry, it would also fail
- OR: the original flow may have used email-based sign-in (`authService.login(email, password)`) rather than Login ID flow
- The Phase 5 migration added the Login ID auth flow, which requires the `loginId` field on profiles

### Phase 5 Reconciliation Fallback Design
The fallback was specifically designed to handle this exact case:
> "accounts provisioned before the registry existed (e.g. the production ADMIN) carry `loginId` on their role profile but have no registry entry"

**But the fallback assumes the `loginId` field EXISTS on the profile.** If the field is absent, the fallback cannot resolve the account.

## Files Involved

| File | Change |
|------|--------|
| `backend/server/src/handlers.js` | Added reconciliation fallback to `verifyLoginId` (Phase 5) |
| `frontend/src/features/auth/services/authService.js` | `loginIdLogin` function uses `verifyLoginId` + `signInWithEmailAndPassword` |
| `frontend/src/features/auth/pages/Login.jsx` | Login form with Login ID + password; anti-enumeration error message |
| `frontend/src/app/providers/AuthProvider.jsx` | `loginWithLoginId` callback coordinating two-stage login |

## Impact Assessment

- **Both existing Admin accounts preserved**: UIDs unchanged, custom claims unchanged, passwords unchanged
- **No credential exposure**: No passwords or tokens reported or transmitted
- **No production data deletions or recreations**: Fix adds missing field, doesn't delete/recreate accounts
- **No security rules weakening**: Rules unchanged; the fallback is read-only resolution
- **Login flow restored**: Once `loginId` field is added to Admin profiles, login works via existing two-stage flow

## Required Fix

### Step 1: Add `loginId` field to existing Admin profiles

The Admin profiles need a `loginId` field with the correct login ID value. The format is `{prefix}@LMIT`, e.g.:

- `ADMIN001@LMIT` for Admin accounts
- The login ID should match what users would enter (typically the issued Login ID)

**How to add** (owner execution, via Firebase Console or Admin SDK):

```javascript
// For Admin profile in "admins" collection:
await adminDb.collection("admins").doc("T23gEp8ex5UT8wHvYEbmpdcRzYe2").set({
  loginId: "ADMIN001@LMIT",  // or whatever the issued Login ID is
  isActive: true,  // ensure status is ACTIVE
}, { merge: true });

// Same for the second Admin UID
```

**Alternative**: If the Admin knows their issued Login ID, use that exact value. The format is typically `{role_prefix}{number}@LMIT`.

### Step 2: Verify login works

After adding the `loginId` field:
1. Visit https://iti-attendance-system-dd901.web.app
2. Enter the Admin Login ID and password
3. Login should succeed
4. User should be redirected to dashboard

### Step 3: Run regression tests

- Run backend `loginIdVerify.test.js` - all 13 tests should pass
- Run frontend tests: `npm test` - 137/137 should pass
- Run functions tests: `npm test` - 238/238 should pass (20 suites, 3 skipped for emulator)

## Confirmation Checklist

- [ ] Both existing Admin UIDs preserved: `T23gEp8ex5UT8wHvYEbmpdcRzYe2`, `uXkvnuzWCAbvWueKncEJZTSsBrl2`
- [ ] No password resets or credential changes
- [ ] No Admin account deletions or recreations
- [ ] No custom claims modifications
- [ ] Firebase Auth accounts still exist and are not disabled
- [ ] Firestore profile documents updated with `loginId` field (merged, not replaced)
- [ ] Production login flow: Admin enters Login ID + password → successful authentication → dashboard
- [ ] Frontend tests pass (137/137)
- [ ] Backend tests pass (238+ functions tests)

## Notes

- The `loginId` value should be the **issued Login ID** for the Admin account, typically in format `ADMIN001@LMIT` or similar
- If the Admin doesn't know their Login ID, they may need to contact the current administrator (this is expected - the system issues Login IDs at account creation)
- After the fix, new accounts created through the provisioning workflow will continue to work as before (they already have `loginId` set)
- The reconciliation fallback in `verifyLoginId` will now work for both old accounts (with `loginId` on profile) and new accounts (with registry entry)

## Report Classification

- **Severity**: High (production login broken)
- **Root Cause**: Missing `loginId` field on pre-existing Admin profiles
- **Phase**: 5 (reconciliation deployment)
- **Safety**: Fix preserves all existing Admin accounts, passwords, and UIDs; no credential exposure