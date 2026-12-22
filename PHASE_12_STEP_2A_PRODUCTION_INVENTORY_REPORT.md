# Phase 12 — Step 2A: Read-Only Production Inventory Report

Project: `iti-attendance-system-dd901` · Root: `C:\Users\ADMIN\OneDrive\Documents\Default Project\iti-project` · Method: existing Firebase CLI login only (ADC refresh exchanged in-memory; token never printed/stored). **No gcloud installed, no service account created, no production writes of any kind.**

## Summary — verified production findings
- Exactly **one** Firestore database exists: `(default)`, `FIRESTORE_NATIVE`, STANDARD edition, location `asia-south1`, created **2026-12-11** (via `firebase firestore:databases:list` + Firestore REST get).
- **That database contains no documents in any of the 25 candidate collections checked** (see §1) — `listCollectionIds` returned empty.
- **No Storage buckets** were returned for the project.
- **No Firestore backups exist** (`firebase firestore:backups:list` → "No backups found").
- Hosting site `iti-attendance-system-dd901` exists (default URL `https://iti-attendance-system-dd901.web.app`).
- Deployed indexes are the **legacy set**: `attendance_records`(9), `audit_logs`(2), `batches`(1), `holiday_requests`(1), `students`(1), `teacher_assignments`(2), `teachers`(1), `users`(1) — via `firebase firestore:indexes`.
- **Auth user inventory: BLOCKED** (see §2) — counts/claims/disabled distribution unknown.

> Interpretation: as observed today, production Firestore is an empty database and production Storage has no buckets. This contradicts the optimistic deployment narrative in older repo reports (Dec 19 deploys/live tests) — those reports do not describe currently observable data. Treat the DB as empty-but-unverified for Auth until §2 is unblocked.

## 1. Firestore (access SUCCEEDED — read-only REST + CLI)
Operation: Firestore v1 REST `documents:listCollectionIds` (200, `{}`) and `documents:runQuery` limit-1 per candidate collection (all HTTP 200, no document returned):

`users, students, teachers, admins, principals, Principals, Students, Teachers, trades, Trades, attendance_records, audit_logs, login_id_registry, holidays, Holidays, holiday_requests, batches, teacher_assignments, phone_index, device_registrations, device_sessions, student_addition_requests, attendance_permission_requests, class_groups, reports` — **every one empty**.

- Counts: complete for the checked set (**0 documents** in each; a collection with zero docs does not appear in `listCollectionIds`, so "complete" = no other top-level collections exist with documents).
- Field names/types, doc-ID patterns, references: **not applicable — no documents exist to sample.** (Subcollections cannot exist without parent documents in the checked set.)
- Limitations: limit-1 presence checks (not full scans) — sufficient to prove emptiness per collection because listCollectionIds independently returned none. Aggregation-count query was attempted on `students` and rejected by the API (400, malformed aggregation payload) — superseded by the limit-1 + listCollectionIds evidence.
- Permission errors: none. Reads were performed with the CLI user's OAuth token; HTTP 200 (not 403) on every read.

## 2. Firebase Authentication (BLOCKED)
- Operation attempted: Identity Toolkit `accounts:lookup` with the CLI OAuth access token → **HTTP 400 `MISSING_ID_TOKEN`**. This endpoint requires an ID token / service-account access token; the CLI user refresh token is not accepted for it.
- `firebase auth:export` was **deliberately not run**: it dumps password hashes/salts to disk, which this phase forbids.
- No Admin SDK path exists: no `GOOGLE_APPLICATION_CREDENTIALS`, no service-account key in repo, no gcloud config (verified Step 1).
- **Unknowns:** total user count, role/claim distribution, disabled counts, orphan/missing profiles — all unresolved until a service account or `gcloud auth` is provided by the operator (Step 2B prerequisite). Nothing about Auth is inferred from the empty Firestore.

## 3. Storage (access SUCCEEDED — metadata only)
- Operation: GCS JSON API `GET /storage/v1/b?project=iti-attendance-system-dd901` → HTTP 200, **no buckets returned** (`{}`).
- Object counts/sizes: not applicable (no buckets). No downloads attempted.
- Limitation: if the CLI token lacked storage-admin scope it could under-report; the 200 (not 403) response indicates the list call itself was authorized and simply empty. Confirm with service-account credentials in Step 2B.

## 4. Partially accessible / configuration observations
- Indexes: legacy set deployed (above) — new approved-schema indexes in repo are **not** deployed.
- Hosting site exists; its currently served build content was **not** inspected (would require fetching production HTTP — outside the agreed read-only inventory ops; recommend checking in Step 2B).
- Serving rules text: no read-only CLI command exists to fetch it (`firebase deploy` would be a write) — **blocked without Admin/GCP API credentials**; repo rules are the only evidence (Phase 10).
- Render backend state (env names, secret file, live revision): not checked — needs Render dashboard/API access from the operator.

## 5. Recommendations for Step 2B (backup)
1. **Provide credentials locally (never in chat):** either a service-account JSON for `iti-attendance-system-dd901` with Firestore read/export + Auth read + Storage read (set `GOOGLE_APPLICATION_CREDENTIALS` to its path), or `gcloud auth login` on this machine. This unblocks Auth inventory (§2) and managed Firestore export.
2. **Decide backup bucket:** create/identify a versioned GCS bucket; run Firestore export there (expected near-empty, but creates the verified-restore baseline), Auth identity export (uid/email/claims/disabled only — strip hashes before storage), storage listing (expected empty).
3. **Verify restore** into an isolated demo project/emulator (doc-count parity = 0 + config-level checks) before any migration rehearsal.
4. **Strategic implication to confirm with operator:** if Auth also proves empty, production is effectively greenfield — migration simplifies to a clean deployment sequence (commit/tag → rules/indexes → backend → hosting → bootstrap admin → smoke tests) with no data migration. If Auth has users but Firestore is empty, those accounts have no profiles and will need the §3 identity-mapping work first.

**Confirmation:** read-only operations only; no documents/Auth/Storage created, modified, or deleted; no backup created in this step; nothing deployed. Temporary inventory scripts lived outside the repo and will not be committed.
