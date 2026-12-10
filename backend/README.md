# ITI Attendance Management System - Backend (Phase 1)

Phase 1 backend: Firebase Admin SDK, Cloud Functions (v2), Firestore, Auth,
Storage security rules, audit logging, and the Firebase Emulator Suite. This
README documents how to configure and run the backend locally.

## Contents

- [Project structure](#project-structure)
- [Prerequisites](#prerequisites)
- [Configuration](#configuration)
- [Emulator startup](#emulator-startup)
- [Bootstrap the first PRINCIPAL](#bootstrap-the-first-principal)
- [Cloud Functions reference](#cloud-functions-reference)
- [Permission matrix](#permission-matrix)
- [Security rules](#security-rules)
- [Audit logging](#audit-logging)
- [Testing](#testing)
- [Known limitations (Phase 2)](#known-limitations-phase-2)

## Project structure

```
backend/
├── .firebaserc
├── firebase.json
├── firestore.rules
├── firestore.indexes.json
├── storage.rules
├── .env.example
├── README.md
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
will reject PRINCIPAL role creation. Other users (TEACHER, STUDENT) can
be created via `createUser` by an authenticated PRINCIPAL.

## Cloud Functions reference

All callable functions require Firebase Authentication. Roles and status
are resolved from trusted sources only: the Firebase Auth custom claim
`role`, falling back to the Firestore `users/{uid}` document. Frontend
supplied roles are never trusted.

| Function | Type | Who may call | Description |
| --- | --- | --- | --- |
| `healthCheck` | HTTP (onRequest) | none (public) | GET health check. Verifies the Admin SDK and Firestore are reachable; returns `200` with status `ok`, or `503` with status `degraded` if Firestore is unreachable. |
| `createUser` | Callable (onCall) | PRINCIPAL | Creates an account for TEACHER or STUDENT. Validates email/name/role/status, rejects duplicate emails, generates a temporary password (length from `TEMP_PASSWORD_LENGTH`), sets the Auth custom claim `role` and the Firestore `users/{uid}` document, and writes a `USER_CREATED` audit log. Rolls back the Auth user if provisioning fails partway. PRINCIPAL creation is not allowed via this endpoint. |
| `assignRole` | Callable (onCall) | PRINCIPAL | Changes another user's role (target must exist in Auth and Firestore). Blocked for self-modification and for setting the target role to PRINCIPAL. Updates the Auth custom claim and the Firestore document, and writes a `ROLE_ASSIGNED` audit log. |
| `assignTeacher` | Callable (onCall) | PRINCIPAL | Links a TEACHER to a class group by writing `teacherUid` on the `class_groups/{classGroupId}` document. The target must have the TEACHER role; self-assignment is not allowed. Writes a `TEACHER_ASSIGNED` audit log. |
| `processAttendance` | Callable (onCall) | PRINCIPAL, TEACHER | Validates a batch of attendance records (max 500; valid UID, `YYYY-MM-DD` date, subject, status PRESENT/ABSENT/LATE, marker), skips duplicates (student + date + subject already recorded), and writes new records to `attendance_records` in one batch. Writes an `ATTENDANCE_PROCESSED` audit log. |
| `receiveRfidEvent` | Callable (onCall) | none (device session token) | Validates the device (registration + session token), resolves the card UID to an ACTIVE student, prevents duplicates for the day, and records a PRESENT attendance record for the event date. Device-level failures and duplicates are audited (`RFID_EVENT_RECEIVED`). |
| `authenticateDevice` | Callable (onCall) | PRINCIPAL | Verifies a device registration and device key, and returns a short-lived session token (valid for 60 minutes). Failures are audited (`DEVICE_AUTHENTICATED`). |
| `validateStudentCard` | Callable (onCall) | PRINCIPAL, TEACHER | Validates an RFID card UID against student records (students with that `cardId`); returns the owning student only if the student is ACTIVE. |
| `dailyReport` | Callable (onCall) | PRINCIPAL, TEACHER | Returns a per-status summary for a date, optionally scoped to a class group. Teachers are scoped to their assigned class groups. Writes a `REPORT_GENERATED` audit log. |
| `monthlyReport` | Callable (onCall) | PRINCIPAL, TEACHER | Returns aggregated attendance for a month (year + month, valid range 2000-2100), optionally scoped to a class group. Teachers are scoped to their assigned class groups. Writes a `REPORT_GENERATED` audit log. |

## Permission matrix

Roles and statuses (in `src/utils/permissions.ts`):

- Roles: `PRINCIPAL`, `TEACHER`, `STUDENT`.
- Statuses: `ACTIVE`, `INACTIVE`, `SUSPENDED`. Only `ACTIVE` callers may use
  privileged functions.

Permissions and the grants per role (least privilege; `PRINCIPAL` receives
the wildcard `"*"`):

| Role | Permissions |
| --- | --- |
| PRINCIPAL | `*` (all permissions) |
| TEACHER | `users:read-assigned`, `attendance:create`, `attendance:read-assigned`, `reports:read`, `iot:read-devices` |
| STUDENT | `profile:read-own`, `attendance:read-own` |

## Security rules

### Firestore (`backend/firestore.rules`)

- No global catch-all rule: unmatched collections/paths are denied by
  default (least privilege).
- `users/{uid}`: reads for any authenticated user; creates only by a PRINCIPAL
  with a valid role (TEACHER or STUDENT), matching uid, and valid status;
  updates only by the owner (role unchanged, status optional-valid) or by
  PRINCIPAL (role unchanged); deletes denied.
- `audit_logs/{id}`: read by PRINCIPAL only; create/update/delete denied
  for clients (Cloud Functions write via the Admin SDK).
- `attendance_records/{id}`: read by PRINCIPAL/TEACHER, and by a
  STUDENT for their own records; writes denied for clients.
- `device_registrations/{id}`: read by PRINCIPAL/TEACHER;
  update/delete by PRINCIPAL.
- `reports/{id}`: read by PRINCIPAL/TEACHER; writes denied.
- `class_groups`, `subjects`, `trades`: read for any authenticated user;
  writes by PRINCIPAL only.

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

## Known limitations (Phase 2)

- Device session tokens are held in an in-memory set; production should use
  Firebase App Check or signed JWTs.
- Device keys are stored in plain text in Phase 1 (hashed comparison is a
  Phase 2 item).
- createUser communicates temporary passwords out-of-band; the user must
  reset the password on first sign-in.
- Phase 2 (frontend, real device firmware integration, additional business
  rules) is pending user approval.
