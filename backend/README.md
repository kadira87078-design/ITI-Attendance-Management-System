# ITI Attendance Management System - Backend (Phase 1 + Phase 2)

Phase 1 backend: Firebase Admin SDK, Cloud Functions (v2), Firestore, Auth,
Storage security rules, audit logging, and the Firebase Emulator Suite. This
README documents how to configure and run the backend locally.

## Contents

- [Project structure](#project-structure)
- [Prerequisites](#prerequisites)
- [Configuration](#configuration)
- [Emulator startup](#emulator-startup)
- [Bootstrap the first PRINCIPAL](#bootstrap-the-first-principal)
- [ADMIN provisioning policy](#admin-provisioning-policy)
- [Cloud Functions reference](#cloud-functions-reference)
- [Permission matrix](#permission-matrix)
- [Security rules](#security-rules)
- [Audit logging](#audit-logging)
- [Testing](#testing)
- [Known limitations](#known-limitations)

## Project structure

```
backend/
├ .firebaserc
├ firebase.json
├ firestore.rules
├ firestore.indexes.json
├ storage.rules
├ .env.example
├ README.md
└── functions/
    ├── package.json
    ├── tsconfig.json
    └── src/
        ├── index.ts
        ├── auth/
        │   ├── createUser.ts
        │   └── assignRole.ts
        ├── assignments/
        │   └── assignTeacher.ts
        ├── attendance/
        │   ├── processAttendance.ts
        │   ├── validateAttendance.ts
        │   └── preventDuplicates.ts
        ├── iot/
        │   ├── authenticateDevice.ts
        │   ├── validateStudentCard.ts
        │   └── receiveRfidEvent.ts
        ├── reports/
        │   ├── dailyReport.ts
        │   └── monthlyReport.ts
        ├── students/
        │   ├── createStudent.ts
        │   ├── getStudent.ts
        │   └── listStudents.ts
        ├── teachers/
        │   ├── createTeacher.ts
        │   ├── listTeachers.ts
        │   └── [updateTeacher.ts, softDeleteTeacher.ts - upcoming]
        ├── trades/
        │   ├── createTrade.ts
        │   ├── listTrades.ts
        │   ├── updateTrade.ts
        │   └── [deactivateTrade.ts - upcoming]
        ├── batches/
        │   ├── createBatch.ts
        │   └── listBatches.ts
        ├── teacher_assignments/
        │   ├── assignTeacherToTrade.ts
        │   ├── assignTeacherToBatch.ts
        │   └── removeTeacherAssignment.ts
        └── utils/
            ├── admin.ts
            ├── authz.ts
            ├── permissions.ts
            └── auditLogger.ts
```

Tests live in `backend/functions/tests/` (jest, ts-jest). They mock the
Firebase Admin SDK, so they run without the emulators.

## Prerequisites

- Node.js >= 20 and npm
- Firebase CLI (`npm install -g firebase-tools` or use the bundled CLI)
- Java 17+ (required by the Firestore and Storage emulator binaries)

## Configuration

Copy the example environment file and fill in your Firebase project values:

```bash
cp .env.example .env
```

`.env.example` contains:

| Variable | Purpose |
| --- | --- |
| `FIREBASE_PROJECT_ID` | Firebase project ID (default project: `iti-attendance-system-dev`) |
| `FIREBASE_CLIENT_EMAIL` | Service account client email (production deploys) |
| `FIREBASE_PRIVATE_KEY` | Service account private key (production deploys) |
| `FIREBASE_STORAGE_BUCKET` | Default Storage bucket name |
| `FIREBASE_AUTH_EMULATOR_HOST` | Auth emulator address (local) |
| `FIRESTORE_EMULATOR_HOST` | Firestore emulator address (local) |
| `FUNCTIONS_EMULATOR_HOST` | Functions emulator address (local) |
| `STORAGE_EMULATOR_HOST` | Storage emulator address (local) |
| `APP_NAME` | Application name |
| `APP_ENV` | Environment name |
| `TEMP_PASSWORD_LENGTH` | Length of auto-generated temporary passwords (default 12) |

Never commit real credentials. The Admin SDK reads the service account
variables from the environment; no credentials are stored in the repository.

## Emulator startup

From the `backend/` directory:

```bash
firebase emulators:start
```

This starts the Auth (port 9099), Firestore (port 8080), Functions (port
5001), Storage (port 9199) emulators, and the emulator UI (enabled in
`firebase.json`). The emulator configuration is in `backend/firebase.json`
(ports, UI, singleProjectMode) and `.firebaserc`.

Notes:

- The Admin SDK auto-detects the emulators through the environment variables
  `FIREBASE_AUTH_EMULATOR_HOST`, `FIRESTORE_EMULATOR_HOST`, and
  `STORAGE_EMULATOR_HOST`. Do not call `useEmulator()` manually; the Admin
  SDK reads those variables automatically.
- The Firestore security rules are loaded from `backend/firestore.rules` and
  indexes from `backend/firestore.indexes.json` (the `users.cardId` and
  `users.email` indexes, plus audit-log indexes). Storage rules are loaded
  from `backend/storage.rules`.
- Because the Storage rules read user documents via
  `firestore.get(/databases/(default)/documents/users/...)` cross-service
  lookups, run the Firestore emulator as well (start all emulators, not just
  Storage).

## Bootstrap the first PRINCIPAL

`createUser` deliberately refuses to create PRINCIPAL accounts (privilege
escalation prevention). The first PRINCIPAL must be bootstrapped with a
one-off Node script using the Admin SDK.

Save the following as `backend/functions/bootstrap-principal.cjs`:

```js
// One-off bootstrap: create/find a Firebase Auth user, set the custom claim
// `role: "PRINCIPAL"`, and create the matching Firestore users document.
const admin = require("firebase-admin");

async function bootstrapPrincipal(email) {
  const app = admin.initializeApp();
  const auth = app.auth();

  let user;
  try {
    user = await auth.getUserByEmail(email);
  } catch (err) {
    if (err.code !== "auth/user-not-found") throw err;
    user = await auth.createUser({
      email,
      password: "TemporaryPassword123!", // reset on first sign-in
      displayName: "Principal",
    });
  }

  await auth.setCustomUserClaims(user.uid, { role: "PRINCIPAL" });

  await app.firestore().collection("users").doc(user.uid).set({
    uid: user.uid,
    name: "Principal",
    email,
    role: "PRINCIPAL",
    status: "ACTIVE",
    createdAt: admin.firestore.Timestamp.now(),
    updatedAt: admin.firestore.Timestamp.now(),
  });

  console.log("Bootstrap complete. Principal uid:", user.uid);
}

const email = process.env.FIREBASE_ADMIN_EMAIL;
if (!email) {
  throw new Error("Set FIREBASE_ADMIN_EMAIL to the bootstrap principal's email.");
}
bootstrapPrincipal(email).catch((err) => {
  console.error(err);
  process.exit(1);
});
```

Run it from `backend/functions` with the emulators' env vars set (for local
development):

```bash
# PowerShell
$env:FIREBASE_AUTH_EMULATOR_HOST="localhost:9099"
$env:FIRESTORE_EMULATOR_HOST="localhost:8080"
$env:FIREBASE_ADMIN_EMAIL="principal@example.com"
node bootstrap-principal.cjs

# Unix
export FIREBASE_AUTH_EMULATOR_HOST=localhost:9099
export FIRESTORE_EMULATOR_HOST=localhost:8080
export FIREBASE_ADMIN_EMAIL=principal@example.com
node bootstrap-principal.cjs
```

For a production deployment, set `FIREBASE_CLIENT_EMAIL`,
`FIREBASE_PRIVATE_KEY`, and `FIREBASE_PROJECT_ID` in the environment (or via
`GOOGLE_APPLICATION_CREDENTIALS`).

After the bootstrap, additional PRINCIPAL accounts can be created through
the administrative bootstrap procedure only; ordinary `createUser` calls
reject PRINCIPAL and ADMIN role creation. Other users (TEACHER, STUDENT)
can be created via `createUser` by an authenticated ADMIN.

## ADMIN provisioning policy

ADMIN is the highest-privilege role and is deliberately unavailable through
ordinary account creation or role-assignment endpoints.

- `createUser` rejects `role: "ADMIN"` (and `PRINCIPAL`) with
  `permission-denied`. Only TEACHER and STUDENT accounts can be created there.
- `assignRole` rejects assigning `ADMIN` (and `PRINCIPAL`) with
  `permission-denied`. It can only move an existing user between TEACHER and
  STUDENT.
- Existing ADMIN accounts and their custom claims must not be modified by
  ordinary role assignment.

The first ADMIN may be created with
`backend/server/scripts/bootstrap-admin.cjs` when no ADMIN exists. It requires
a unique email and a 12+ character password supplied through environment
variables, creates the Auth user with the `ADMIN` custom claim and a
matching `users/{uid}` document (`loginId` = email, `status: "ACTIVE"`), and
never prints the password. It refuses to run if any ADMIN already exists and
refuses to overwrite an existing account.

Additional ADMIN accounts require the separately approved controlled
provisioning procedure. That procedure must include: a project guard, a
least-privilege Admin SDK/Console credential, a unique email, a strong
password, the `{ role: "ADMIN" }` custom claim, a matching `users/{uid}`
profile with `loginId`, `status: "ACTIVE"`, and timestamps, an audit entry,
and rollback of any partial Auth/Firestore writes. Do not use `createUser` or
`assignRole` for this. The script's narrow promote-existing mode is limited
to the existing `admin@1234.com` account and preserves other claims.

## Cloud Functions reference

All callable functions require Firebase Authentication. Roles and status
are resolved from trusted sources only: the Firebase Auth custom claim
`role`, falling back to the Firestore `users/{uid}` document. Frontend
supplied roles are never trusted.

| Function | Type | Who may call | Description |
| --- | --- | --- | --- |
| `healthCheck` | HTTP (onRequest) | none (public) | GET health check. Verifies the Admin SDK and Firestore are reachable; returns `200` with status `ok`, or `503` with status `degraded` if Firestore is unreachable. |
| `createUser` | Callable (onCall) | ADMIN | Creates an account for TEACHER or STUDENT. Validates email/name/role/status, rejects duplicate emails, generates a temporary password (length from `TEMP_PASSWORD_LENGTH`), sets the Auth custom claim `role` and the Firestore `users/{uid}` document, and writes a `USER_CREATED` audit log. Rolls back the Auth user if provisioning fails partway. ADMIN and PRINCIPAL creation are not allowed via this endpoint. |
| `assignRole` | Callable (onCall) | ADMIN | Changes another user's role (target must exist in Auth and Firestore). Blocked for self-modification and for setting the target role to ADMIN or PRINCIPAL. Updates the Auth custom claim and the Firestore document, and writes a `ROLE_ASSIGNED` audit log. |
| `assignTeacher` | Callable (onCall) | PRINCIPAL | Links a TEACHER to a class group by writing `teacherUid` on the `class_groups/{classGroupId}` document. The target must have the TEACHER role; self-assignment is not allowed. Writes a `TEACHER_ASSIGNED` audit log. |
| `processAttendance` | Callable (onCall) | PRINCIPAL, TEACHER | Validates a batch of attendance records (max 500; valid UID, `YYYY-MM-DD` date, optional `subjectId` defaulting to `DAILY`, status PRESENT/ABSENT/LATE, marker), skips duplicates (student + date + attendance key already recorded), and writes new records to `attendance_records` in one batch. Writes an `ATTENDANCE_PROCESSED` audit log. |
| `receiveRfidEvent` | Callable (onCall) | none (device session token) | Validates the device (registration + session token), resolves the card UID to an ACTIVE student, prevents duplicates for the day, and records a PRESENT attendance record for the event date. Device-level failures and duplicates are audited (`RFID_EVENT_RECEIVED`). |
| `authenticateDevice` | Callable (onCall) | PRINCIPAL | Verifies a device registration and device key, and returns a short-lived session token (valid for 60 minutes). Failures are audited (`DEVICE_AUTHENTICATED`). |
| `validateStudentCard` | Callable (onCall) | PRINCIPAL, TEACHER | Validates an RFID card UID against student records (students with that `cardId`); returns the owning student only if the student is ACTIVE. |
| `dailyReport` | Callable (onCall) | PRINCIPAL, TEACHER | Returns a per-status summary for a date, optionally scoped to a class group. Teachers are scoped to their assigned class groups. Writes a `REPORT_GENERATED` audit log. |
| `monthlyReport` | Callable (onCall) | PRINCIPAL, TEACHER | Returns aggregated attendance for a month (year + month, valid range 2000-2100), optionally scoped to a class group. Teachers are scoped to their assigned class groups. Writes a `REPORT_GENERATED` audit log. |
| `createStudent` | Callable (onCall) | PRINCIPAL | Creates a student record with unique roll number, assigns trade and batch, stores eTimeTrackLite deviceUserId, validates capacity, and writes audit log. |
| `getStudent` | Callable (onCall) | PRINCIPAL, TEACHER | Retrieves a student record by UID. TEACHER can read students within their assigned trade/batch; STUDENT can read only their own record. |
| `listStudents` | Callable (onCall) | PRINCIPAL, TEACHER | Lists students with pagination and optional filters (trade, batch, status). TEACHER sees only students within their assigned trade/batch. |
| `deleteStudent` | Callable (onCall) | PRINCIPAL | Permanently deletes a student: removes the student profile, `users/{uid}`, the Firebase Auth account (already-missing Auth user ignored), and all `attendance_records`, `device_registrations`, and `device_sessions` documents keyed by `studentUid` (deleted in chunked batches of 450); writes a `USER_DELETED` audit log. |
| `createTeacher` | Callable (onCall) | PRINCIPAL | Creates a teacher profile with optional initial trade/batch assignment, sets TEACHER role as custom claim, and writes audit log. |
| `listTeachers` | Callable (onCall) | PRINCIPAL | Lists all teachers with optional status filtering. |
| `createTrade` | Callable (onCall) | PRINCIPAL | Creates a trade with code, name, full name, level, and capacity. Capacity is validated against existing student records. |
| `listTrades` | Callable (onCall) | PRINCIPAL | Lists trades with optional status filtering. |
| `updateTrade` | Callable (onCall) | PRINCIPAL | Updates trade details (name, fullName, level, capacity, status). Capacity reductions are validated against current enrollment. |
| `createBatch` | Callable (onCall) | PRINCIPAL | Creates a class/batch group with optional trade association and academic year. |
| `listBatches` | Callable (onCall) | PRINCIPAL, TEACHER | Lists batches with optional trade and status filtering. TEACHER sees batches in their assigned trades. |
| `assignTeacherToTrade` | Callable (onCall) | PRINCIPAL | Assigns a teacher to a trade. Determines which students (by trade) a teacher can access. |
| `assignTeacherToBatch` | Callable (onCall) | PRINCIPAL | Assigns a teacher to a batch. Determines which students (by batch) a teacher can access. |
| `removeTeacherAssignment` | Callable (onCall) | PRINCIPAL | Removes a teacher's assignment to a trade or batch. |

## Permission matrix

Roles and statuses (in `src/utils/permissions.ts`):

- Roles: `ADMIN`, `PRINCIPAL`, `TEACHER`, `STUDENT`.
- Statuses: `ACTIVE`, `INACTIVE`, `SUSPENDED`. Only `ACTIVE` callers may use
  privileged functions.

Permissions and the grants per role (least privilege; `ADMIN` receives the
wildcard `"*"` and `PRINCIPAL` is read-only):

| Role | Permissions |
| --- | --- |
| ADMIN | `*` (all permissions) |
| PRINCIPAL | read-only management (no write permissions) |
| TEACHER | `users:read-assigned`, `attendance:create`, `attendance:read-assigned`, `reports:read`, `iot:read-devices` |
| STUDENT | `profile:read-own`, `attendance:read-own` |

## Security rules

### Firestore (`backend/firestore.rules`)

- No global catch-all rule: unmatched collections/paths are denied by
  default (least privilege).
- `users/{uid}`: reads for any authenticated user; creates only by an ADMIN
  with a valid role (TEACHER or STUDENT), matching uid, and valid status;
  updates only by the owner (role unchanged, status optional-valid) or by
  ADMIN (role unchanged); deletes denied.
- `audit_logs/{id}`: read by PRINCIPAL only; create/update/delete denied
  for clients (Cloud Functions write via the Admin SDK).
- `attendance_records/{id}`: read by PRINCIPAL/TEACHER, and by a
  STUDENT for their own records; writes denied for clients.
- `device_registrations/{id}`: read by PRINCIPAL/TEACHER;
  update/delete by PRINCIPAL.
- `reports/{id}`: read by PRINCIPAL/TEACHER; writes denied.
- `students/{studentId}`: read by PRINCIPAL all; TEACHER within assigned
  trade/batch; STUDENT own records only. Create denied (via Cloud Function).
  Update: owner or PRINCIPAL; delete denied (soft delete via Function).
- `teachers/{teacherId}`: read by PRINCIPAL all; owner own record only.
  Create denied (via Cloud Function). Update: owner or PRINCIPAL; delete denied.
- `trades/{tradeId}`: read by all authenticated users. Create denied (via
  Cloud Function). Update/delete by PRINCIPAL only.
- `batches/{batchId}`: read by PRINCIPAL/TEACHER. Create denied (via Cloud
  Function). Update/delete by PRINCIPAL only.
- `teacher_assignments/{assignmentId}`: read by PRINCIPAL only. Create/
  update/delete denied (via Cloud Functions).

Rule helper functions are available in `src/utils/permissions.ts`
(`isValidRole`, `isValidStatus`) and are mirrored in the rules for the
`users` create/update constraints.

### Storage (`backend/storage.rules`)

- `/users/{userId}/profilePictures/{fileName}`: read for the owner only;
  write for the owner only.
- `/reports/{fileName}`: read for PRINCIPAL/TEACHER; write never.
- `/iot/{fileName}`: read and write for PRINCIPAL only.
- No catch-all; unmatched paths are denied.

Because the Storage rules read user documents through cross-service
`firestore.get(...)` lookups on the default Firestore database, run the
Firestore emulator (or configure access to the default database) in any
environment where the storage rules are used.

## Audit logging

`src/utils/auditLogger.ts` writes to the `audit_logs` Firestore collection.
Actions: `USER_CREATED`, `ROLE_ASSIGNED`, `USER_STATUS_CHANGED`,
`TEACHER_ASSIGNED`, `ATTENDANCE_PROCESSED`, `DEVICE_AUTHENTICATED`,
`REPORT_GENERATED`, `RFID_EVENT_RECEIVED`.

- Sensitive keys (password, token, secret, credential, privateKey, apiKey,
  case-insensitive) are stripped from details before persistence.
- Only the Admin SDK (Cloud Functions) writes audit logs; the rules deny
  client writes.
- For production deployments, the service account needs Firestore access
  (and, for Storage rule cross-lookups, access to the default Firestore
  database as a viewer).

## Testing

From `backend/functions`:

```bash
npm install
npm run build
npm test
```

Test suites (jest, ts-jest) live in `backend/functions/tests/`; they mock the
Firebase Admin SDK and do not require the emulators. Available scripts:
`build`, `build:watch`, `serve`, `serve:functions`, `shell`, `deploy`,
`test`, `test:watch`, `test:coverage`, `lint`.

All 73 existing tests pass, plus new tests for Phase 2 modules can be added
under `backend/functions/tests/`.

## Known limitations

- Device session tokens are held in an in-memory set; production should use
  Firebase App Check or signed JWTs.
- Device keys are stored in plain text in Phase 1 (hashed comparison is a
  Phase 2 item).
- createUser communicates temporary passwords out-of-band; the user must
  reset the password on first sign-in.
- Teacher assignment scoping (trade/batch-based student filtering) is
  enforced in Cloud Functions; Firestore rules provide a simplified check.
  Full scoping logic should be implemented in a future Phase.
- Phase 2 additional business rules, eSSL integration, and frontend
  integration are pending user approval.