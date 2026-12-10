/**
 * Daily attendance report Cloud Function.
 *
 * Returns an attendance summary for a given date, optionally scoped to a
 * class group. Teachers only see their assigned class group.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireTeacherOrAbove } from "../utils/authz";
import { hasPermission } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface DailyReportRequest {
  date: string; // YYYY-MM-DD
  classGroupId?: string;
}

export interface DailyReportResponse {
  date: string;
  classGroupId: string | null;
  totalStudents: number;
  present: number;
  absent: number;
  late: number;
  records: Array<{
    recordId: string;
    studentUid: string;
    status: string;
    markedBy: string;
  }>;
}

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const dailyReport = onCall<DailyReportRequest>(
  async (request): Promise<DailyReportResponse> => {
    // ------------------------------------------------------------------
    // 1. Authenticate and authorize the caller.
    // ------------------------------------------------------------------
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireTeacherOrAbove(caller);

    if (!hasPermission(caller.role, "attendance:read-assigned") &&
        !hasPermission(caller.role, "attendance:read-all")) {
      throw new HttpsError("permission-denied", "Insufficient permissions to read attendance.");
    }

    // ------------------------------------------------------------------
    // 2. Validate input.
    // ------------------------------------------------------------------
    const { date, classGroupId } = request.data;

    if (!date || typeof date !== "string" || !DATE_REGEX.test(date)) {
      throw new HttpsError("invalid-argument", "Date must be a valid YYYY-MM-DD date.");
    }

    const isValidDate = !isNaN(new Date(date).getTime());
    if (!isValidDate) {
      throw new HttpsError("invalid-argument", "Date must be a valid calendar date.");
    }

    // ------------------------------------------------------------------
    // 3. Scope teachers to their assigned class group(s).
    // ------------------------------------------------------------------
    let effectiveClassGroupId: string | null = classGroupId && typeof classGroupId === "string"
      ? classGroupId.trim()
      : null;

    if (caller.role === "TEACHER") {
      const assigned = await adminDb
        .collection("class_groups")
        .where("teacherUid", "==", caller.uid)
        .get();
      const assignedIds = assigned.docs.map((d) => d.id);

      if (effectiveClassGroupId && !assignedIds.includes(effectiveClassGroupId)) {
        throw new HttpsError("permission-denied", "You are not assigned to this class group.");
      }
      if (!effectiveClassGroupId && assignedIds.length > 0) {
        effectiveClassGroupId = assignedIds[0];
      }
    }

    // ------------------------------------------------------------------
    // 4. Query attendance records for the date.
    // ------------------------------------------------------------------
    let query = adminDb.collection("attendance_records").where("date", "==", date);
    if (effectiveClassGroupId) {
      query = query.where("classGroupId", "==", effectiveClassGroupId);
    }

    const snapshot = await query.get();

    const records: DailyReportResponse["records"] = [];
    let present = 0;
    let absent = 0;
    let late = 0;

    for (const doc of snapshot.docs) {
      const data = doc.data();
      const status = data.status as string;
      records.push({
        recordId: doc.id,
        studentUid: data.studentUid,
        status,
        markedBy: data.markedBy,
      });
      if (status === "PRESENT") present += 1;
      else if (status === "ABSENT") absent += 1;
      else if (status === "LATE") late += 1;
    }

    // ------------------------------------------------------------------
    // 5. Audit log.
    // ------------------------------------------------------------------
    await logAudit({
      actorUid: caller.uid,
      action: AuditAction.REPORT_GENERATED,
      details: {
        reportType: "daily",
        date,
        classGroupId: effectiveClassGroupId,
        recordsCount: records.length,
      },
    });

    return {
      date,
      classGroupId: effectiveClassGroupId,
      totalStudents: records.length,
      present,
      absent,
      late,
      records,
    };
  },
);
