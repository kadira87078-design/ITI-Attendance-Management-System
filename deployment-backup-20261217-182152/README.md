# Production Backup — JSON SNAPSHOT COMPLETED; NATIVE EXPORT BLOCKED

- **Prepared:** 2026-12-17T18:21:52+05:30
- **Status:** Native managed export **BLOCKED** (no GCS bucket; project has
  no linked billing account). A complete read-only Admin SDK **JSON
  snapshot** was created instead (explicitly labeled
  `JSON_SNAPSHOT_NOT_NATIVE_BACKUP`), and Firestore Rules were deployed
  (only rules; indexes/storage untouched). See "Execution log" below.
- **Production project ID:** `iti-attendance-system-dd901`
  (from `backend/.firebaserc` default/production aliases; project selection
  was NOT changed — `firebase use` in `backend/` confirms this project is
  already selected locally)
- **Firestore database ID:** `(default)` — *expected, UNVERIFIED live*
- **Database location:** **UNKNOWN from local configuration** — no location
  string exists anywhere in `backend/` config/docs. Confirm with the
  read-only `firestore:databases:get` command below before exporting.
- **Backup folder:** this folder,
  `deployment-backup-20261217-182152/` at the project root. It is outside
  every served directory (Firebase Hosting serves only
  `backend/hosting-public/`; Vite serves only `frontend/`), and its local
  `.gitignore` ignores all contents except this README and itself, so future
  export files cannot be committed accidentally.

## Local checks completed (no production contact)

| Check | Result |
|---|---|
| Firebase CLI on PATH | Absent |
| Cached `firebase-tools` CLI | Present, version 15.40.0 (npx cache path used in prior sessions) |
| Firebase CLI login | 1 account configured locally (address intentionally not recorded) |
| Selected project (`firebase use`, backend/) | `iti-attendance-system-dd901` (unchanged) |
| Service-account key file on this machine | Present (path intentionally not recorded) |
| Google Cloud CLI (`gcloud`) | **Absent — blocker for the `gcloud firestore export` path** |
| Repo location hints for the Firestore database | None found |

## Proposed commands — APPROVAL REQUIRED, none executed yet

Run from `backend/` with the cached CLI binary
(`node <firebase.js>` below stands for that cached path):

1. **Verify access + database id/location (read-only):**
   `node <firebase.js> firestore:databases:get "(default)" --project iti-attendance-system-dd901`
   (omit the database argument if the CLI rejects it; record the returned
   `location` and `database` fields here before proceeding.)
2. **Snapshot currently deployed rules (read-only):** CLI 15.40.0 exposes no
   `firestore:rules:get` command (checked `--help`). Use gcloud after install:
   `gcloud firestore rulesets list --project=iti-attendance-system-dd901`
   then describe the latest ruleset into `deployed-firestore.rules` in this
   folder — or download the ruleset from the Firebase console. Diff against
   `backend/firestore.rules` before any future rules deploy.
3. **Firestore export — Option A (managed export, needs gcloud + bucket):**
   install Google Cloud CLI, ensure a bucket exists (e.g. the default
   `gs://iti-attendance-system-dd901.appspot.com`), confirm the plan allows
   managed export (may require Blaze), then:
   `gcloud firestore export gs://iti-attendance-system-dd901.appspot.com/backups/20261217-182152 --database="(default)" --project=iti-attendance-system-dd901`
4. **Firestore export — Option B (no new tooling, read-only Admin SDK dump):**
   a small script using the existing service-account key + `firebase-admin`
   from `backend/server/node_modules`, streaming every collection (including
   subcollections) to JSON files in this folder at a consistent read
   timestamp. Requires approval to write/run the script; restore would be a
   separate reviewed script (not a managed-import).
5. **Verify the backup:** list the export output / dump manifest, record
   per-collection document counts, and store a checksum manifest here.

## Blockers / unverified items

- Live project access and database **location** are unverified until step 1
  is approved and run.
- `gcloud` is not installed (Option A blocked until installed).
- Managed-export plan eligibility (Blaze?) is unconfirmed.
- Deployed-rules snapshot command depends on the tooling chosen in step 2.

**Next step:** approve (or amend) the commands above. Nothing in this
folder has touched production.

## Execution log (production deployment operation)

- Database verified read-only: `(default)`, `FIRESTORE_NATIVE` STANDARD,
  location **asia-south1**, created 2026-12-11 (`firestore:databases:get`).
- Deployed-rules snapshot **succeeded** (read-only Rules API via the
  release): `deployed-firestore.rules` (319 lines) + manifest in this
  folder. Diff vs local `backend/firestore.rules` is exactly the intended
  additive change (+27/−2 lines).
- Native export **BLOCKED**: the project has no GCS bucket (Storage never
  initialized) and bucket creation failed with
  `403: The billing account for the owning project is disabled in state absent`
  — the project has no linked billing account (Spark). No managed export
  exists yet (`export-backup.cjs` stopped before export start; no manifest).
  Per the deployment gate, Firestore Rules and backend deployment were
  therefore **not** performed.
- Firebase Hosting **deployed** (frontend only, `--only hosting`): fresh
  production build synced to `backend/hosting-public/` and released to
  https://iti-attendance-system-dd901.web.app — verified loading, with an
  existing prod teacher test-account login succeeding against the current
  backend.
- **JSON snapshot (Admin SDK) completed** (read-only, service account):
  `snapshot-backup.cjs` wrote per-collection JSON files plus
  `snapshot-manifest.json` in this folder. Totals: **5 collections,
  5 documents**, `readTime=2026-12-17T13:20:08.236Z` (top-level
  collections: `audit_logs`, `teacher_assignments`, `teachers`, `trades`,
  `users`). The manifest records per-file document counts and SHA-256.
- **Firestore Rules deployed** (only rules; `--only firestore:rules`):
  released ruleset `projects/iti-attendance-system-dd901/rulesets/35b5e339-70b5-46cc-b460-af0b3843c9b6`
  via `release/cloud.firestore`. Post-deploy read-back
  (`rules-snapshot.cjs` refresh) shows the deployed rules are
  **identical to `backend/firestore.rules`** (343 lines, 0 diff lines).
  Indexes and Storage Rules were **not** deployed (unchanged).
- **Git commit pushed**: `cc9fa11` on branch
  `backup/attendance-sync-current-work` and on `main`
  (https://github.com/kadira87078-design/ITI-Attendance-Management-System).
