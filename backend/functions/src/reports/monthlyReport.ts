/**
 * Monthly attendance report Cloud Function.
 *
 * Returns attendance aggregates for a given month (year + month), optionally
 * scoped to a class group. Teachers only see their assigned class group.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireTeacherOrAbove } from "../utils/authz";
import { hasPermission } from "../utils/permissions";
import { logAudit, AuditAction } from "../utils/auditLogger";

export interface MonthlyReportRequest {
  year: number;
  month: number; // 1-12
  classGroupId?: string;
}

export interface MonthlyReportResponse {
  year: number;
  month: number;
  classGroupId: string | null;
  totalRecords: number;
  present: number;
  absent: number;
  late: number;
  byDay: Record<string, { present: number; absent: number; late: number }>;
}

export const monthlyReport = onCall<MonthlyReportRequest>(
  async (request): Promise<MonthlyReportResponse> => {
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
    const { year, month, classGroupId } = request.data;

    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw new HttpsError("invalid-argument", "Year must be an integer between 2000 and 2100.");
    }
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new HttpsError("invalid-argument", "Month must be an integer between 1 and 12.");
    }

    const startDate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
    const endDate = new Date(year, month, 0);
    const endDateStr = endDate.toISOString().slice(0, 10);

    let effectiveClassGroupId: string | null = classGroupId && typeof classGroupId === "string"
      ? classGroupId.trim()
      : null;

    // ------------------------------------------------------------------
    // 3. Scope teachers to their assigned class group(s).
    // ------------------------------------------------------------------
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
    // 4. Query attendance records in the month range.
    // ------------------------------------------------------------------
    let query = adminDb
      .collection("attendance_records")
      .where("date", ">=", startDate)
      .where("date", "<=", endDateStr);

    if (effectiveClassGroupId) {
      query = query.where("classGroupId", "==", effectiveClassGroupId);
    }

    const snapshot = await query.get();

    let present = 0;
    let absent = 0;
    let late = 0;
    const byDay: MonthlyReportResponse["byDay"] = {};

    for (const doc of snapshot.docs) {
      const data = doc.data();
      const status = data.status as string;
      const date = data.date as string;

      if (!byDay[date]) {
        byDay[date] = { present: 0, absent: 0, late: 0 };
      }
      if (status === "PRESENT") {
        present += 1;
        byDay[date].present += 1;
      } else if (status === "ABSENT") {
        absent += 1;
        byDay[date].absent += 1;
      } else if (status === "LATE") {
        late += 1;
        byDay[date].late += 1;
      }
    }

    // ------------------------------------------------------------------
    // 5. Audit log.
    // ------------------------------------------------------------------
    await logAudit({
      actorUid: caller.uid,
      action: AuditAction.REPORT_GENERATED,
      details: {
        reportType: "monthly",
        year,
        month,
        classGroupId: effectiveClassGroupId,
        recordsCount: snapshot.size,
      },
    });

    return {
      year,
      month,
      classGroupId: effectiveClassGroupId,
      totalRecords: snapshot.size,
      present,
      absent,
      late,
      byDay,
    };
  },
);
