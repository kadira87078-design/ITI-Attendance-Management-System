/**
 * Shared report scoping.
 *
 * Reports are scoped through `teacher_assignments` (trades and batches), not
 * through the legacy `class_groups` collection. A teacher without assignments
 * is denied instead of silently receiving institute-wide data.
 */

import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { AppUser } from "../utils/authz";
import { getTeacherScope, hasTeacherScope, listStudentsInScope } from "../utils/scopes";

export interface ReportScope {
  /** Requested batch/trade scope, if any. */
  requestedScopeId: string | null;
  /** All students that belong to the scope (empty means nothing visible). */
  studentUids: string[];
  /** Number of students in scope (attendance denominator). */
  totalStudents: number;
  /** True when the caller may read the whole institute. */
  instituteWide: boolean;
}

async function listAllStudentUids(): Promise<string[]> {
  const snapshot = await adminDb.collection("students").get();
  return snapshot.docs.map((doc) => doc.id);
}

async function listStudentUidsForTradeOrBatch(scopeId: string): Promise<string[]> {
  const uids = new Set<string>();

  const byBatch = await adminDb
    .collection("students")
    .where("batchId", "==", scopeId)
    .get();
  byBatch.forEach((doc) => uids.add(doc.id));

  const byTrade = await adminDb
    .collection("students")
    .where("tradeId", "==", scopeId)
    .get();
  byTrade.forEach((doc) => uids.add(doc.id));

  return Array.from(uids);
}

export async function resolveReportScope(
  caller: AppUser,
  requestedScopeId?: string,
): Promise<ReportScope> {
  const requested =
    typeof requestedScopeId === "string" && requestedScopeId.trim().length > 0
      ? requestedScopeId.trim()
      : null;

  if (caller.role === "PRINCIPAL" || caller.role === "ADMIN") {
    const studentUids = requested
      ? await listStudentUidsForTradeOrBatch(requested)
      : await listAllStudentUids();

    return {
      requestedScopeId: requested,
      studentUids,
      totalStudents: studentUids.length,
      instituteWide: true,
    };
  }

  if (caller.role !== "TEACHER") {
    throw new HttpsError(
      "permission-denied",
      "Only principals and teachers may read attendance reports.",
    );
  }

  const scope = await getTeacherScope(caller.uid);
  if (!hasTeacherScope(scope)) {
    throw new HttpsError(
      "permission-denied",
      "You are not assigned to any trade or batch.",
    );
  }

  if (requested && !scope.tradeIds.includes(requested) && !scope.batchIds.includes(requested)) {
    throw new HttpsError(
      "permission-denied",
      "You are not assigned to this class.",
    );
  }

  const students = await listStudentsInScope(scope);
  const scoped = requested
    ? students.filter(
        (student) =>
          student.data.tradeId === requested || student.data.batchId === requested,
      )
    : students;

  return {
    requestedScopeId: requested,
    studentUids: scoped.map((student) => student.id),
    totalStudents: scoped.length,
    instituteWide: false,
  };
}
