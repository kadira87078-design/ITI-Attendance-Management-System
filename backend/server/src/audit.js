"use strict";

// Audit logging ported from backend/functions/src/utils/auditLogger.ts.
// Administrative operations are recorded in the `audit_logs` collection.
// Passwords, tokens and other sensitive credentials are never stored.
// Audit logging is best-effort: failures are swallowed (logged to stderr) so
// an audit outage never turns a successful operation into a client-visible
// failure that invites a duplicate retry.

const { admin, adminDb } = require("./admin");

const AuditAction = {
  USER_CREATED: "USER_CREATED",
  USER_UPDATED: "USER_UPDATED",
  USER_DELETED: "USER_DELETED",
  ROLE_ASSIGNED: "ROLE_ASSIGNED",
  USER_STATUS_CHANGED: "USER_STATUS_CHANGED",
  TEACHER_ASSIGNED: "TEACHER_ASSIGNED",
  ATTENDANCE_PROCESSED: "ATTENDANCE_PROCESSED",
  DEVICE_AUTHENTICATED: "DEVICE_AUTHENTICATED",
  REPORT_GENERATED: "REPORT_GENERATED",
  RFID_EVENT_RECEIVED: "RFID_EVENT_RECEIVED",
  BATCH_CREATED: "BATCH_CREATED",
  ACCOUNT_STATUS_CHANGED: "ACCOUNT_STATUS_CHANGED",
  PASSWORD_RESET_ADMIN: "PASSWORD_RESET_ADMIN",
  REQUEST_SUBMITTED: "REQUEST_SUBMITTED",
  REQUEST_APPROVED: "REQUEST_APPROVED",
  REQUEST_REJECTED: "REQUEST_REJECTED",
  ATTENDANCE_PERMISSION_GRANTED: "ATTENDANCE_PERMISSION_GRANTED",
  STUDENT_MASTER_SYNCED: "STUDENT_MASTER_SYNCED",
  STUDENT_DELETED: "STUDENT_DELETED",
  TRADE_CREATED: "TRADE_CREATED",
  TRADE_UPDATED: "TRADE_UPDATED",
  TRADE_DELETED: "TRADE_DELETED",
  BATCH_UPDATED: "BATCH_UPDATED",
  BATCH_DELETED: "BATCH_DELETED",
  CREDENTIALS_EXPORTED: "CREDENTIALS_EXPORTED",
  TEACHER_DELETED: "TEACHER_DELETED",
  STUDENT_ASSIGNED: "STUDENT_ASSIGNED",
  STUDENT_UNASSIGNED: "STUDENT_UNASSIGNED",
  HOLIDAY_CREATED: "HOLIDAY_CREATED",
  HOLIDAY_UPDATED: "HOLIDAY_UPDATED",
  HOLIDAY_DELETED: "HOLIDAY_DELETED",
};

// Keys that must never be persisted in audit logs.
const SENSITIVE_KEY_PATTERN = /password|token|secret|credential|privateKey|apiKey/i;

function sanitizeDetails(details) {
  if (!details) {
    return undefined;
  }
  const sanitized = {};
  for (const [key, value] of Object.entries(details)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    sanitized[key] = value;
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

async function logAudit(entry) {
  try {
    const sanitized = sanitizeDetails(entry.details);
    const record = {
      action: entry.action,
      performedBy: entry.performedBy || entry.actorUid || null,
      targetId: entry.targetId || entry.targetUid || null,
      targetType: entry.targetType || null,
      details: sanitized !== undefined ? sanitized : {},
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    };
    // The original stored `details: undefined` when sanitization left nothing;
    // the Firestore SDK rejects undefined values, so omit the field instead.
    if (sanitized !== undefined) {
      record.details = sanitized;
    }
    await adminDb.collection("audit_logs").add(record);
  } catch (err) {
    console.error("Failed to write audit log.", err);
  }
}

module.exports = { AuditAction, logAudit, sanitizeDetails };
