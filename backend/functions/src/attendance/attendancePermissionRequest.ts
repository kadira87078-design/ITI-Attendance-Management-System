/***
 * Teacher Attendance Permission Request Cloud Function.
 *
 * A TEACHER may submit a PENDING attendance permission request to mark
 * attendance for students in an assigned trade or batch within a specific
 * time window. The principal must approve or reject the request.
 *
 * Approval:
 *   1. Grants the teacher temporary permission to mark attendance for the
 *      specified students within the time window.
 *   2. Records the approval in an attendance_permission_requests document.
 *   3. The teacher may then use processAttendance within the approved window.
 *
 * Rejection simply updates the request status and denies the permission.
 *
 * The permission has an explicit expiry time. After expiry, the request is
 * automatically denied and the teacher must submit a new request.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireTeacherOrAbove } from "../utils/authz";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";
import { DEFAULT_SUBJECT_ID } from "./validateAttendance";

export interface AttendancePermissionRequestRequest {
  teacherUid: string;
  tradeId?: string; // Optional: trade this permission applies to
  batchId?: string; // Optional: batch this permission applies to
  studentUids: string[]; // Students the teacher wants to mark attendance for
  date: string; // YYYY-MM-DD attendance date
  subjectId?: string; // Optional: defaults to DEFAULT_SUBJECT_ID
  validFrom: string; // YYYY-MM-DD inclusive start of validity window
  validUntil: string; // YYYY-MM-DD inclusive end of validity window
  reason?: string; // Optional reason for the marking
}

export interface AttendancePermissionRequestResponse {
  requestId: string;
  notice: string;
}

export const attendancePermissionRequest = onCall<
  AttendancePermissionRequestRequest
>(
  async (request): Promise<AttendancePermissionRequestResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }
    requireTeacherOrAbove(caller);

    const {
      teacherUid,
      tradeId,
      batchId,
      studentUids,
      date,
      subjectId,
      validFrom,
      validUntil,
      reason,
    } = request.data;

    // Validate inputs
    if (
      !teacherUid ||
      typeof teacherUid !== "string" ||
      teacherUid.trim().length === 0
    ) {
      throw new HttpsError("invalid-argument", "Teacher UID is required.");
    }

    if (
      !tradeId &&
      !batchId
    ) {
      throw new HttpsError(
        "invalid-argument",
        "Either tradeId or batchId must be specified.",
      );
    }

    if (
      !studentUids ||
      !Array.isArray(studentUids) ||
      studentUids.length === 0
    ) {
      throw new HttpsError(
        "invalid-argument",
        "At least one student UID is required.",
      );
    }

    if (
      !date ||
      typeof date !== "string" ||
      date.trim().length === 0
    ) {
      throw new HttpsError("invalid-argument", "Date is required.");
    }

    // Validate date format YYYY-MM-DD
    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(date.trim())) {
      throw new HttpsError(
        "invalid-argument",
        "Date must be a valid YYYY-MM-DD date.",
      );
    }

    const trimmedDate = date.trim();

    if (
      !validFrom ||
      typeof validFrom !== "string" ||
      !dateRegex.test(validFrom)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "validFrom must be a valid YYYY-MM-DD date.",
      );
    }

    if (
      !validUntil ||
      typeof validUntil !== "string" ||
      !dateRegex.test(validUntil)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "validUntil must be a valid YYYY-MM-DD date.",
      );
    }

    // Teacher must have scope in the specified trade or batch
    const teacherDoc = await adminDb
      .collection("teachers")
      .doc(teacherUid.trim())
      .get();

    if (!teacherDoc.exists) {
      throw new HttpsError("not-found", "Teacher record not found.");
    }

    const teacherData = teacherDoc.data() ?? {};
    const teacherTradeId = teacherData.tradeId ?? "";
    const teacherBatchId = teacherData.batchId ?? "";

    const teacherAssignsToTrade = tradeId
      ? teacherTradeId.trim().toUpperCase() === tradeId.trim().toUpperCase()
      : true; // If no trade specified, batch assignment is sufficient
    const teacherAssignedToBatch = batchId
      ? teacherBatchId.trim() === batchId.trim()
      : false;

    if (!teacherAssignedToBatch && !teacherAssignsToTrade) {
      throw new HttpsError(
        "permission-denied",
        "Teacher is not assigned to the specified trade or batch.",
      );
    }

    // Validate the date falls within the teacher's active session / academic period
    // (basic check: validFrom <= validUntil)
    if (validFrom > validUntil) {
      throw new HttpsError(
        "invalid-argument",
        "validFrom must be before or equal to validUntil.",
      );
    }

    // Check for duplicate pending request
    const duplicateCheck = await adminDb
      .collection("attendance_permission_requests")
      .where("teacherUid", "==", teacherUid.trim())
      .where("date", "==", trimmedDate)
      .where("status", "==", "PENDING")
      .get();

    if (!duplicateCheck.empty) {
      throw new HttpsError(
        "already-exists",
        "A pending attendance permission request already exists for this teacher and date.",
      );
    }

    const now = new Date();
    const requestId = `req-att-perm-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 9)}`;

    try {
      // Create the permission request document
      await adminDb.collection("attendance_permission_requests").add({
        teacherUid: teacherUid.trim(),
        tradeId: tradeId ? tradeId.trim().toUpperCase() : "",
        batchId: batchId ? batchId.trim() : "",
        studentUids: studentUids.map((uid) => uid.trim()),
        date: trimmedDate,
        subjectId: subjectId ? subjectId.trim() : DEFAULT_SUBJECT_ID,
        validFrom: validFrom.trim(),
        validUntil: validUntil.trim(),
        reason: reason || "",
        status: "PENDING",
        createdAt: now,
        createdBy: caller.uid,
      });

      // Log the request submission
      await logAudit({
        actorUid: caller.uid,
        targetUid: `${teacherUid}-${trimmedDate}`,
        action: AuditAction.REQUEST_SUBMITTED,
        details: {
          requestId,
          teacherUid: teacherUid.trim(),
          date: trimmedDate,
          tradeId: tradeId ?? "",
          batchId: batchId ?? "",
          studentCount: studentUids.length,
          requestedBy: caller.uid,
        },
      });

      return {
        requestId,
        notice:
          "Attendance permission request submitted. Awaiting principal approval.",
      };
    } catch (err) {
      if (err instanceof HttpsError) {
        throw err;
      }
      throw new HttpsError(
        "internal",
        "Failed to create attendance permission request.",
        err as Error,
      );
    }
  },
);

/** Helper: validates YYYY-MM-DD date strings. */
function isValidDateString(value: string): boolean {
  const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
  if (!DATE_REGEX.test(value)) {
    return false;
  }
  const date = new Date(value);
  if (isNaN(date.getTime())) {
    return false;
  }
  return date.toISOString().slice(0, 10) === value;
}