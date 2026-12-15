/**
 * Monthly attendance report Cloud Function.
 *
 * Visibility is identical to the daily report: principals see the institute
 * (optionally narrowed), teachers see only assigned trades/batches, students
 * are denied.
 *
 * Month boundaries are calculated in UTC with `monthDateRange`. The previous
 * implementation derived the last day with local-time `new Date(year, month, 0)`
 * followed by `toISOString()`, which shifted the range by one day in non-UTC
 * deployments.
 */

import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requireRole } from "../utils/authz";
import { logAudit, AuditAction } from "../utils/auditLogger";
import { chunk } from "../utils/scopes";
import { monthDateRange } from "../utils/dates";
import { resolveReportScope } from "./reportScope";

export interface MonthlyReportRequest {
  year: number;
  month: number; // 1-12
  classGroupId?: string;
  batchId?: string;
  tradeId?: string;
}

export interface MonthlyReportResponse {
  year: number;
  month: number;
  classGroupId: string | null;
  totalRecords: number;
  present: number;
  absent: number;
  late: number;
  halfDay: number;
  byDay: Record<string, { present: number; absent: number; late: number; halfDay: number }>;
}

interface MonthlyRow {
  recordId: string;
  studentUid: string;
  status: string;
  date: string;
}

async function queryRange(
  start: string,
  end: string,
  studentUids: string[] | null,
  classGroupId: string | null,
): Promise<MonthlyRow[]> {
  const rows = new Map<string, MonthlyRow>();

  if (studentUids === null) {
    let query: FirebaseFirestore.Query = adminDb
      .collection("attendance_records")
      .where("date", ">=", start)
      .where("date", "<=", end);
    if (classGroupId) {
      query = query.where("classGroupId", "==", classGroupId);
    }
    const snapshot = await query.get();
    snapshot.forEach((doc) => {
      const data = doc.data();
      rows.set(doc.id, {
        recordId: doc.id,
        studentUid: data.studentUid,
        status: data.status,
        date: data.date,
      });
    });
    return Array.from(rows.values());
  }

  for (const group of chunk(studentUids)) {
    if (group.length === 0) {
      continue;
    }
    const snapshot = await adminDb
      .collection("attendance_records")
      .where("date", ">=", start)
      .where("date", "<=", end)
      .where("studentUid", "in", group)
      .get();
    snapshot.forEach((doc) => {
      const data = doc.data();
      rows.set(doc.id, {
        recordId: doc.id,
        studentUid: data.studentUid,
        status: data.status,
        date: data.date,
      });
    });
  }

  return Array.from(rows.values());
}

export const monthlyReport = onCall<MonthlyReportRequest>(
  async (request): Promise<MonthlyReportResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    requireRole(caller, ["ADMIN", "PRINCIPAL", "TEACHER"]);

    const { year, month } = request.data ?? ({} as MonthlyReportRequest);

    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw new HttpsError("invalid-argument", "Year must be an integer between 2000 and 2100.");
    }
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new HttpsError("invalid-argument", "Month must be an integer between 1 and 12.");
    }

    const { start, end } = monthDateRange(year, month);

    const requestedScope =
      request.data?.classGroupId ?? request.data?.batchId ?? request.data?.tradeId;

    const scope = await resolveReportScope(caller, requestedScope);

    let rows: MonthlyRow[];
    if (scope.instituteWide && !scope.requestedScopeId) {
      // Principal viewing the whole institute: a single range query.
      rows = await queryRange(start, end, null, null);
    } else if (scope.studentUids.length > 0) {
      rows = await queryRange(start, end, scope.studentUids, null);

      if ((caller.role === "PRINCIPAL" || caller.role === "ADMIN") && scope.requestedScopeId) {
        // Include legacy classGroupId records as well, without double counting.
        const legacy = await queryRange(start, end, null, scope.requestedScopeId);
        for (const row of legacy) {
          if (!rows.some((existing) => existing.recordId === row.recordId)) {
            rows.push(row);
          }
        }
      }
    } else if ((caller.role === "PRINCIPAL" || caller.role === "ADMIN") && scope.requestedScopeId) {
      rows = await queryRange(start, end, null, scope.requestedScopeId);
    } else {
      rows = [];
    }

    let present = 0;
    let absent = 0;
    let late = 0;
    let halfDay = 0;
    const byDay: MonthlyReportResponse["byDay"] = {};

    for (const row of rows) {
      const date = row.date;
      if (!byDay[date]) {
        byDay[date] = { present: 0, absent: 0, late: 0, halfDay: 0 };
      }
      if (row.status === "PRESENT") {
        present += 1;
        byDay[date].present += 1;
      } else if (row.status === "ABSENT") {
        absent += 1;
        byDay[date].absent += 1;
      } else if (row.status === "LATE") {
        late += 1;
        byDay[date].late += 1;
      } else if (row.status === "HALF_DAY") {
        halfDay += 1;
        byDay[date].halfDay += 1;
      }
    }

    try {
      await logAudit({
        actorUid: caller.uid,
        action: AuditAction.REPORT_GENERATED,
        details: {
          reportType: "monthly",
          year,
          month,
          classGroupId: scope.requestedScopeId,
          recordsCount: rows.length,
        },
      });
    } catch (err) {
      console.error("Failed to write audit log for monthlyReport.", err);
    }

    return {
      year,
      month,
      classGroupId: scope.requestedScopeId,
      totalRecords: rows.length,
      present,
      absent,
      late,
      halfDay,
      byDay,
    };
  },
);
