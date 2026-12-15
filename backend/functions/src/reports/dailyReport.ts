/**
 * Daily attendance report Cloud Function.
 *
 * Visibility:
 *   - PRINCIPAL: whole institute, optionally narrowed to a trade or batch.
 *   - TEACHER:   only students in their assigned trades/batches.
 *   - STUDENT:   denied (students use their own attendance history).
 *
 * `totalStudents` is the size of the scoped student roster, not the number of
 * attendance rows. The previous implementation used the row count, which made
 * the denominator collapse to zero on days without records.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireRole } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";
import { chunk } from "../utils/scopes";
import { isValidDateString } from "../utils/dates";
import { resolveReportScope } from "./reportScope";

export interface DailyReportRequest {
  date: string; // YYYY-MM-DD
  classGroupId?: string;
  batchId?: string;
  tradeId?: string;
}

export interface DailyReportResponse {
  date: string;
  classGroupId: string | null;
  totalStudents: number;
  present: number;
  absent: number;
  late: number;
  halfDay: number;
  unmarked: number;
  records: Array<{
    recordId: string;
    studentUid: string;
    status: string;
    markedBy: string;
  }>;
}

interface AttendanceRow {
  recordId: string;
  studentUid: string;
  status: string;
  markedBy: string;
}

async function queryForStudents(
  date: string,
  studentUids: string[],
): Promise<AttendanceRow[]> {
  const rows = new Map<string, AttendanceRow>();

  for (const group of chunk(studentUids)) {
    if (group.length === 0) {
      continue;
    }
    const snapshot = await adminDb
      .collection("attendance_records")
      .where("date", "==", date)
      .where("studentUid", "in", group)
      .get();
    snapshot.forEach((doc) => {
      const data = doc.data();
      rows.set(doc.id, {
        recordId: doc.id,
        studentUid: data.studentUid,
        status: data.status,
        markedBy: data.markedBy ?? "",
      });
    });
  }

  return Array.from(rows.values());
}

export const dailyReport = onCall<DailyReportRequest>(
  async (request): Promise<DailyReportResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireRole(caller, ["ADMIN", "PRINCIPAL", "TEACHER"]);

    const { date } = request.data ?? ({} as DailyReportRequest);

    if (!isValidDateString(date)) {
      throw new HttpsError("invalid-argument", "Date must be a valid YYYY-MM-DD date.");
    }

    const requestedScope =
      request.data?.classGroupId ?? request.data?.batchId ?? request.data?.tradeId;

    const scope = await resolveReportScope(caller, requestedScope);

    let records: AttendanceRow[];
    if (scope.studentUids.length > 0) {
      records = await queryForStudents(date, scope.studentUids);
    } else if ((caller.role === "PRINCIPAL" || caller.role === "ADMIN") && scope.requestedScopeId) {
      // Legacy compatibility: records may carry a classGroupId even when the
      // student document cannot be resolved.
      const snapshot = await adminDb
        .collection("attendance_records")
        .where("date", "==", date)
        .where("classGroupId", "==", scope.requestedScopeId)
        .get();
      records = snapshot.docs.map((doc) => {
        const data = doc.data();
        return {
          recordId: doc.id,
          studentUid: data.studentUid,
          status: data.status,
          markedBy: data.markedBy ?? "",
        };
      });
    } else {
      records = [];
    }

    let present = 0;
    let absent = 0;
    let late = 0;
    let halfDay = 0;
    for (const record of records) {
      if (record.status === "PRESENT") present += 1;
      else if (record.status === "ABSENT") absent += 1;
      else if (record.status === "LATE") late += 1;
      else if (record.status === "HALF_DAY") halfDay += 1;
    }

    const markedStudents = new Set(records.map((record) => record.studentUid));
    const unmarked = Math.max(scope.totalStudents - markedStudents.size, 0);

    try {
      await logAudit({
        actorUid: caller.uid,
        action: AuditAction.REPORT_GENERATED,
        details: {
          reportType: "daily",
          date,
          classGroupId: scope.requestedScopeId,
          recordsCount: records.length,
          totalStudents: scope.totalStudents,
        },
      });
    } catch (err) {
      console.error("Failed to write audit log for dailyReport.", err);
    }

    return {
      date,
      classGroupId: scope.requestedScopeId,
      totalStudents: scope.totalStudents,
      present,
      absent,
      late,
      halfDay,
      unmarked,
      records,
    };
  },
);
