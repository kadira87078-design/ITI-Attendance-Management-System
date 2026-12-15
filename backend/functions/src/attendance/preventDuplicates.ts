/**
 * Duplicate attendance prevention.
 *
 * Ensures a student cannot have more than one attendance record for the same
 * date (optionally scoped to a subject). Used by processAttendance before
 * writing new records.
 */

import { adminDb } from "../utils/admin";

export interface DuplicateCheckQuery {
  studentUid: string;
  date: string; // YYYY-MM-DD
  subjectId?: string;
  excludeRecordId?: string;
}

export interface DuplicateMatch {
  recordId: string;
  data: FirebaseFirestore.DocumentData;
}

/**
 * Finds an existing attendance record matching the query, if any.
 */
// Daily attendance identity: one record per student per day (subjects are
// not part of this model), identical across all writers.
export function attendanceDocId(studentUid: string, date: string): string {
  return `${studentUid}_${date}`;
}

// Snapshot fields copied from the student document onto attendance records.
export function studentSnapshotFields(student: { [key: string]: unknown } = {}): {
  studentName: string | null;
  rollNumber: string;
  tradeId: string;
  batchId: unknown;
} {
  return {
    studentName: typeof student.name === "string" ? student.name : null,
    rollNumber: typeof student.rollNumber === "string" ? student.rollNumber : "",
    tradeId: typeof student.tradeId === "string" ? student.tradeId : "",
    batchId:
      student.batchId !== undefined && student.batchId !== null
        ? student.batchId
        : student.classGroupId !== undefined && student.classGroupId !== null
          ? student.classGroupId
          : null,
  };
}

export async function findDuplicateAttendance(
  query: DuplicateCheckQuery,
): Promise<DuplicateMatch | null> {
  const baseQuery = adminDb
    .collection("attendance_records")
    .where("studentUid", "==", query.studentUid)
    .where("date", "==", query.date);

  const snapshot = await baseQuery.get();

  for (const doc of snapshot.docs) {
    if (query.excludeRecordId && doc.id === query.excludeRecordId) {
      continue;
    }
    // Daily model: any existing record for this student+date (including
    // legacy subject-scoped documents) is the duplicate.
    return { recordId: doc.id, data: doc.data() };
  }

  return null;
}

/**
 * Returns true when a duplicate attendance record exists.
 */
export async function hasDuplicateAttendance(
  query: DuplicateCheckQuery,
): Promise<boolean> {
  return (await findDuplicateAttendance(query)) !== null;
}
