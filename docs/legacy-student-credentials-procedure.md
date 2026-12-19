# Legacy Student Credentials — Safe Handling Procedure (Phase 2, Issue 4)

## Background

The fixed initial student password changed from `students` to `student` in
Phase 2. **No existing student's password was changed** (approved decision:
do not force-reset existing student passwords).

Existing STUDENT accounts therefore have one of two effective passwords,
depending on how and when they were created:

| Creation path | Effective initial password |
|---|---|
| UI single creation before the singular-password frontend deploy | `students` |
| UI single creation after that deploy | `student` |
| Bulk import (`bulkImportStudents`) or device sync (`syncStudentMaster`) before the Phase 2 backend deploy | `students` |
| Bulk import / device sync after the Phase 2 backend deploy | `student` |
| Any account whose password was later changed by an administrator process outside the app | unknown to the app (Auth passwords are never readable) |

Firestore stores no marker of which policy an account was created under,
and students cannot change their own password in the app (self-service
password change is ADMIN-only; `adminResetPassword` refuses STUDENT
targets), so in practice every student password is one of the two values
above unless it was changed outside the application.

## What staff must do

1. **Do not rely on the exported credential sheet alone for legacy
   students.** `exportTradeCredentials` prints the *current* policy
   (`student`) for every row. For a legacy bulk-created student that
   printed value will not sign them in.
2. **First sign-in helpdesk check:** if a legacy student cannot sign in
   with `student`, try `students` (the legacy value) exactly once. Do not
   share both values in writing beyond the student's own Login ID
   communication.
3. **Never edit Auth passwords ad hoc.** If a student's credential is lost
   or neither value works, use the institute's approved account-recovery
   path (Firebase password-reset email to the account email, or an
   administrator-managed reset in a maintenance window). Any bulk reset
   to `student` is a production Auth change and requires separate
   approval — it was explicitly **not** performed in Phase 2.
4. **New creations** (UI, bulk import, sync, addition-request approval)
   all use `student` after the Phase 2 deployment, and the credential
   sheet/modal will match the Auth password for those accounts.
5. **Phones:** legacy students without a phone on file keep working.
   Phase 2 requires phones only for *new* registrations; staff may collect
   a legacy student's phone via the existing ADMIN student-edit flow
   (uniqueness is enforced server-side). Never invent a placeholder
   number.

## Verification (Phase 2, local)

- `resolveStudentCredentials` fallback and `exportTradeCredentials`
  student policy both emit `student` (backend/server unit tests).
- Frontend creation modal/service display `student`; exported sheets
  render the backend `passwordPolicy` verbatim.
- No migration script in Phase 2 touches Firebase Auth users.
