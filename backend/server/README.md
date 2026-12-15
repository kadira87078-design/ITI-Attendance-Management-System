# ITI Attendance System — external trusted backend

Plain Node.js (>= 20) + Express + `firebase-admin` server for the Firebase
Spark production architecture (Cloud Functions cannot deploy on Spark). It
ports the Gen2 callable functions in `backend/functions/src/` faithfully —
same `{ data }` request envelope, `{ result }` / `{ error }` response
envelopes, validation messages, error codes, Firestore writes and audit
actions — with the fixes noted below.

## Transport contract

```
POST {BACKEND_URL}/call/<name>
Headers:  Authorization: Bearer <Firebase ID token>
          Content-Type: application/json
Body:     { "data": { ...callable payload... } }
Success:  200 { "result": { ... } }
Error:    { "error": { "status": "UPPER_SNAKE", "message": "..." } }
          with HTTP status mapped from the callable error code
          (unauthenticated 401, permission-denied 403, invalid-argument 400,
           already-exists 409, not-found 404, failed-precondition 412,
           internal 500, unavailable 503, ...)
```

The same dispatcher is also mounted at `POST /:projectId/:region/:name`
(emulator-style path; params are ignored). Unknown names return
`404 NOT_FOUND`; a non-POST method on `/call/...` returns `405`;
malformed JSON returns `400 INVALID_ARGUMENT`. CORS is implemented manually:
an `Origin` in `ALLOWED_ORIGINS` is reflected, preflight `OPTIONS` answers
`204`.

`GET /` and `GET /health` return
`{ status, timestamp, checks: { firestore } }` with HTTP 200/503. The
underlying Firestore error is never leaked. `POST /call/healthCheck` returns
the same object (also under `result`).

## Local development (emulators)

Prerequisites: Node >= 20, Firebase CLI emulators running, and an emulator
project seeded with a PRINCIPAL user + `users/{uid}` document.

PowerShell (from this `backend/server` folder):

```powershell
npm.cmd install
$env:FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099"
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
$env:FIREBASE_PROJECT_ID = "iti-attendance-system-dd901"
$env:PORT = "8081"
npm.cmd start
```

With either emulator env var set, `src/admin.js` initializes the Admin SDK
with only a `projectId` and no credential (emulators ignore credentials).
Probe it:

```powershell
Invoke-RestMethod http://127.0.0.1:8081/health
```

Without emulator env vars the server uses
`admin.credential.applicationDefault()` (service account via
`GOOGLE_APPLICATION_CREDENTIALS`).

## Endpoints

All require a Firebase Bearer token except where noted. Roles are resolved
from the token's custom claim falling back to `users/{uid}` — never from the
request body.

| Endpoint | Caller | Notes |
| --- | --- | --- |
| `createTrade`, `updateTrade` | PRINCIPAL | Trade code is the doc ID (uppercased). |
| `createBatch`, `updateBatch` | PRINCIPAL | Batch doc ID derived from name. |
| `createSubject`, `updateSubject`, `deactivateSubject` | PRINCIPAL | |
| `assignTeacherToBatch`, `assignTeacherToTrade`, `removeTeacherAssignment` | PRINCIPAL | Assignment doc + `teachers/{uid}` profile update in ONE WriteBatch (the functions wrote sequentially). |
| `createStudent` | PRINCIPAL | Derived email `student-<roll>@iti.edu`, temp password (not delivered), STUDENT claim, atomic `students`+`users` create with Auth rollback. |
| `bulkImportStudents` (alias `importStudents`) | PRINCIPAL | NEW. `{ students: [...] }`, max 1000 rows. Per-row results `{ index, rollNumber, status, reason?, uid?, email? }` + `summary`; one row's failure never aborts the rest. Trade/batch existence and within-file duplicate rolls are `invalid`/`duplicate`; DB duplicates (roll/email) are `duplicate`. |
| `createTeacher` | PRINCIPAL | Same provisioning pattern as students. |
| `assignRole` | PRINCIPAL | Cannot change own role; cannot assign PRINCIPAL. |
| `enableDisableUser` | PRINCIPAL | Auth disabled flag + refresh-token revocation + `users`/`students`/`teachers` status mirror in one batch flow. |
| `softDeleteStudent`, `softDeleteTeacher` | PRINCIPAL | Sets profile INACTIVE **and `users/{uid}.status = INACTIVE` in the same batch** (fix: the functions omitted the users sync, so a soft-deleted user could keep calling until token expiry) and disables the Auth account. |
| `deleteStudent` | PRINCIPAL | Hard delete. Removes the student profile, `users/{uid}`, the Auth account (already-missing Auth user ignored), and every `attendance_records`, `device_registrations`, and `device_sessions` document with `studentUid == uid` (deleted in batches of 450); writes a `USER_DELETED` audit entry. |
| `getStudent`, `listStudents`, `listTeachers` | Scoped (see functions) | Teacher scoping via `teacher_assignments`; students see only themselves. |
| `processAttendance` | PRINCIPAL / TEACHER | FIXED: client `markedBy` is ignored (always the caller); TEACHERs may only mark in-scope students (`permission-denied` listing out-of-scope rolls); deterministic doc ID `{studentUid}_{date}_{subjectId\|GENERAL}` with batch `create` semantics (pre-query + intra-request dedupe; a create race degrades that record to `skipped`). Missing subject canonicalizes to `GENERAL`. |
| `attendancePermissionRequest` | PRINCIPAL / TEACHER | FIXED: `teacherUid` forced to caller; scope checked against `teacher_assignments`; request doc stored with its generated `requestId` field. **Submission only — approval is not implemented.** |
| `studentAdditionRequest` | PRINCIPAL / TEACHER | FIXED: submission only. Writes a PENDING `student_addition_requests/{requestId}` doc (+ audit) and returns the pending notice. The original function immediately provisioned an Auth account and wrote no request doc. **No approval/provisioning flow exists yet** — approving a request should call the same provisioning logic as `createStudent`. Teacher callers are scope-checked and forced to their own uid; a principal may specify `teacherUid`. |
| `authenticateDevice` | PRINCIPAL (Bearer) | `{ deviceId, deviceKey }` -> `{ success, authenticated, deviceId, sessionToken, expiresAt }` (60 min). See device registration below. |
| `receiveRfidEvent` | **device session token** (no Firebase auth) | `{ deviceId, sessionToken, cardUid, timestamp? }`. Verifies `device_sessions/{sha256(token)}` (exists, unexpired, device-bound) + active registration, then the original student/duplicate logic. Writes deterministic attendance IDs with `create()`; an already-exists race is the duplicate outcome. |
| `processMachineAttendance` | **device session OR Firebase PRINCIPAL/TEACHER** | Device mode stamps `markedBy = device:{deviceId}`; Firebase mode stamps the caller uid. STUDENT Firebase callers are rejected; no valid credential -> `unauthenticated`. Duplicate check then deterministic-ID `create()`. |
| `healthCheck` | Public | Firestore probe; `ok`/`degraded`, HTTP 200/503, no error leakage. |

Ported additionally: `updateStudent`, `updateTeacher` (principal-only,
audited — the frontend calls both via `callFunction`).
Not ported (intentionally): `listTrades`, `listSubjects`, `listBatches`
(frontend migrated these reads to the Client SDK under Firestore rules),
`createUser`, `assignTeacher` (legacy Phase-1, unused by the frontend),
`dailyReport`/`monthlyReport` (frontend computes reports client-side),
`validateStudentCard` (device-side lookup; add the same authenticated
endpoint if a device ever needs it). Those names return `404 NOT_FOUND` here.

## Production deployment (Render blueprint in `render.yaml`)

- Runtime Node, build `npm install --omit=dev`, start `npm start`, free plan,
  region `oregon`. Render injects `PORT`; the blueprint sets `8081` as the
  default value (the server listens on `process.env.PORT || 8081`).
- Service account: create a dedicated Firebase/GCP service account with only
  what this server needs — **Firebase Authentication Admin**
  (`roles/firebaseauth.admin`) and Firestore data access
  (`roles/datastore.user`, or a custom role limited to the collections this
  server touches). No Owner/Editor, no other products. Download its JSON key,
  mount it on the host as a Render **secret file**, and set
  `GOOGLE_APPLICATION_CREDENTIALS` to that file's path (Render secret files
  live under `/etc/secrets/<filename>`). Never commit the key or expose it to
  the frontend.
- Env vars (`sync: false` = set in the dashboard): `GOOGLE_APPLICATION_CREDENTIALS`,
  `ALLOWED_ORIGINS` (comma-separated frontend origins, e.g. your
  `*.web.app`/`*.firebaseapp.com` hosts), `FIREBASE_PROJECT_ID`.
  `FIREBASE_AUTH_EMULATOR_HOST` / `FIRESTORE_EMULATOR_HOST` must stay empty in
  production.
- Point the frontend at it with `VITE_BACKEND_API_URL=https://<service>.onrender.com`.

## Device credential registration

Devices never use Firebase Auth. Registration is a Firestore document the
principal creates (Firebase console or an Admin SDK script with the service
account — never from the browser):

```
device_registrations/{deviceId}
{
  "deviceKeyHash": "<sha256 hex of the device key>",   // preferred
  "isActive": true,
  "name": "...", "location": "..."                      // optional, informational
}
```

Legacy documents may hold the plaintext key in `deviceKeyHash`;
`authenticateDevice` still accepts those (timing-safe compare), but new
registrations should store only the SHA-256 hex digest:

```powershell
# PowerShell: print the digest for a given device key (do not commit the key)
$bytes = [Text.Encoding]::UTF8.GetBytes("DEVICE_KEY_HERE")
$hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLower()
$hash
```

Flow: a PRINCIPAL calls `authenticateDevice { deviceId, deviceKey }`
(plaintext key over TLS) and receives a 60-minute `sessionToken`. The server
stores only `device_sessions/{sha256(token)} = { deviceId, createdAt,
expiresAt }`. The device then presents `{ deviceId, sessionToken, cardUid }`
to `receiveRfidEvent` / `processMachineAttendance` until the token expires,
then re-authenticates. Deactivating a device (`isActive: false`, or deleting
its sessions) cuts it off at the next call; audit entries record
`DEVICE_AUTHENTICATED` / `RFID_EVENT_RECEIVED` outcomes without secrets.

## Production Principal bootstrap (one-time, operator only)

No account-creation endpoint can create the first Principal (every
provisioning endpoint requires an existing Principal), so — exactly once,
from an authorized operator's machine with the production service-account
key — run:

```powershell
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\path\to\service-account.json"
$env:FIREBASE_PROJECT_ID = "iti-attendance-system-dd901"
$env:BOOTSTRAP_PRINCIPAL_EMAIL = "principal@your-institute.example"
$env:BOOTSTRAP_PRINCIPAL_PASSWORD = "<strong unique password, >= 12 chars>"
$env:BOOTSTRAP_PRINCIPAL_NAME = "Principal Name"
node scripts/bootstrap-principal.cjs
```

The script refuses non-production projects and emulator env vars, refuses
to overwrite an existing account, sets the `PRINCIPAL` custom claim,
creates `users/{uid}`, rolls the Auth user back if the Firestore write
fails, and never prints the password. Never commit these values. After
bootstrap, sign in once at the production URL and keep the service-account
key only on the backend host.

## Files

- `server.js` — entry: Admin init (via `src/admin.js`), manual CORS, JSON
  limit 2mb, routing/dispatch, callable error envelope, `PORT` (default 8081).
- `src/admin.js` — firebase-admin initialization (emulator vs ADC modes).
- `src/authz.js` — `HttpError`, Bearer verification, caller resolution, role guards.
- `src/audit.js` — best-effort `audit_logs` writes with secret-key sanitization.
- `src/scopes.js` — teacher-assignment scope helpers (`chunk`, `getTeacherScope`, deterministic assignment IDs).
- `src/handlers.js` — every endpoint handler noted above, plus the shared
  `provisionStudent(caller, row, { checkTradeBatchExists })` used by
  `createStudent` and bulk import.
