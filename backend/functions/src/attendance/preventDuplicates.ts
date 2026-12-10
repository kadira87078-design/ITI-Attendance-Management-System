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
    const data = doc.data();
    if (query.subjectId !== undefined && data.subjectId !== query.subjectId) {
      continue;
    }
    return { recordId: doc.id, data };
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
