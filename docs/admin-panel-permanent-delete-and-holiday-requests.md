# Admin panel: trade/batch permanent deletion & holiday requests

Local implementation notes (not deployed). Canonical backend is the Express
server in `backend/server/`; TypeScript Cloud Functions in
`backend/functions/` mirror the same behaviour and are **not deployed**.

## Permanent deletion of trades and batches

Endpoints `permanentDeleteTrade {tradeId, expectedTradeCode}` and
`permanentDeleteBatch {batchId, expectedBatchId}` are ADMIN-only. A pure
plan function first verifies the confirmation code/ID matches the record,
then counts references in `batches`, `students`, `teachers`,
`teacher_assignments`, `student_addition_requests`, and
`attendance_records`. **Any** reference — including historical attendance —
blocks deletion with `failed-precondition` and an explanatory count list;
**nothing is deleted** in that case. When nothing references the record,
only the single trade/batch document is deleted (no cascade, no Auth
changes, attendance structurally untouched). Deactivate (status
`INACTIVE`) remains the separate, reversible action in the UI.

Audit: `TRADE_DELETED` / `BATCH_DELETED` (plus `TRADE_CREATED`,
`TRADE_UPDATED`, `BATCH_UPDATED`, and `CREDENTIALS_EXPORTED` for credential
exports — exports log trade, kind, and row count, never secret values).

## Holiday requests

Firestore collection `holiday_requests`, written only by the trusted
backend (client create/update/delete denied in rules; read = PRINCIPAL or
owning TEACHER/STUDENT; **ADMIN has no read access**).

| Action | TEACHER | STUDENT | PRINCIPAL | ADMIN |
|---|---|---|---|---|
| submitHolidayRequest | ✅ | ✅ | ❌ | ❌ |
| listHolidayRequests | own | own | all | ❌ |
| decideHolidayRequest | ❌ | ❌ | ✅ sole | ❌ |

Decisions are audited (`REQUEST_SUBMITTED/APPROVED/REJECTED`). Approval
records the decision only — it does **not** create calendar holidays. The
Holidays page direct-declare feature is unchanged and remains
browser-local (sessionStorage); it is not a shared institute holiday.
Legacy sessionStorage holiday requests are ignored, not migrated. The
separate student-addition workflow on the same Requests page is unchanged
(ADMIN still approves those; the `/requests` route therefore remains
accessible to ADMIN for that section only, with the holiday section not
rendered for ADMIN).

## Database Live View & Audit Logs (removed for every role)

Both surfaces were subsequently removed for ADMIN and then PRINCIPAL:
sidebar/routes/permissions/pages are gone, the backend endpoints deny
every authenticated role (403), and `audit_logs` client reads are denied
in rules (`allow read: if false`). Backend audit *writing* is unaffected —
only human in-app read access was withdrawn. Credential exports
(`exportTradeCredentials`, teacher + student kinds) are ADMIN/PRINCIPAL
only and audited (`CREDENTIALS_EXPORTED`); TEACHER/STUDENT are denied.

## Tests

- `backend/server/tests/tradeBatchHoliday.test.js` — plan/validation/guards.
- `backend/functions/tests/tradeBatchHoliday.test.ts` — mirror helpers.
- `frontend/tests/roles.test.js` — permission matrix.
- Emulator integration verified locally (see change report).
