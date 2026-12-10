/**
 * Audit logging foundation.
 *
 * Important administrative operations are recorded in the `audit_logs`
 * collection. Passwords, access tokens, and other sensitive credentials are
 * never stored.
 *
 * Access restriction: Firestore Security Rules allow only PRINCIPAL to
 * read audit logs and block client writes entirely. Cloud Functions (Admin SDK
 * bypasses rules) perform their own authorization before writing.
 */

import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "./admin";

export const AuditAction = {
  USER_CREATED: "USER_CREATED",
  ROLE_ASSIGNED: "ROLE_ASSIGNED",
  USER_STATUS_CHANGED: "USER_STATUS_CHANGED",
  TEACHER_ASSIGNED: "TEACHER_ASSIGNED",
  ATTENDANCE_PROCESSED: "ATTENDANCE_PROCESSED",
  DEVICE_AUTHENTICATED: "DEVICE_AUTHENTICATED",
  REPORT_GENERATED: "REPORT_GENERATED",
  RFID_EVENT_RECEIVED: "RFID_EVENT_RECEIVED",
} as const;

export type AuditAction = typeof AuditAction[keyof typeof AuditAction];

export interface AuditLogEntry {
  actorUid: string;
  targetUid?: string | null;
  action: AuditAction;
  details?: Record<string, unknown>;
}

// Keys that must never be persisted in audit logs.
const SENSITIVE_KEY_PATTERN = /password|token|secret|credential|privateKey|apiKey/i;

/**
 * Removes sensitive fields from audit details before persistence.
 */
function sanitizeDetails(details?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!details) {
    return undefined;
  }
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    sanitized[key] = value;
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

/**
 * Writes an audit log entry.
 */
export async function logAudit(entry: {
  actorUid: string;
  targetUid?: string;
  action: AuditAction;
  details?: Record<string, unknown>;
}): Promise<void> {
  await adminDb.collection("audit_logs").add({
    actorUid: entry.actorUid,
    targetUid: entry.targetUid ?? null,
    action: entry.action,
    details: sanitizeDetails(entry.details),
    createdAt: FieldValue.serverTimestamp(),
  });
}
