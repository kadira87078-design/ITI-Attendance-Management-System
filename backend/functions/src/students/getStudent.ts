/**
 * Get a single student record by UID.
 *
 * Students may read their own record. PRINCIPAL and TEACHER (with assigned
 * trade/batch) may read any student record within their scope.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { resolveStudentDoc } from "../utils/students";
import { getCallerUser } from "../utils/authz";
import { hasPermission } from "../utils/permissions";

export interface StudentRecord {
  uid: string;
  studentDocId?: string;
  studentKey?: string;
  name: string;
  email: string;
  rollNumber: string;
  tradeId: string;
  batchId: string;
  status: string;
  deviceUserId?: string | null;
  createdAt?: any;
  updatedAt?: any;
}

export const getStudent = onCall<{ studentUid: string }>(
  async (request): Promise<StudentRecord> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }

    // Check permissions based on role
    const permissionResult = hasPermission(caller.role, "users:read-assigned");
    // For now, use role-based checks directly

    const studentDoc = await resolveStudentDoc(request.data.studentUid);

    if (!studentDoc) {
      throw new HttpsError("not-found", "Student not found.");
    }

    const data = studentDoc.data() as StudentRecord;

    // Check permissions: ADMIN/PRINCIPAL can read all, STUDENT can read own, TEACHER within scope
    if (caller.role === "STUDENT") {
      if (data.uid !== caller.uid) {
        throw new HttpsError(
          "permission-denied",
          "Students may read only their own records.",
        );
      }
    } else if (caller.role === "TEACHER") {
      // TEACHER can read students in their assigned trade/batch
      // Check teacher assignments
      const teacherAssignmentsRef = adminDb.collection("teacher_assignments");
      const snapshot = await teacherAssignmentsRef
        .where("teacherUid", "==", caller.uid)
        .get();

      const hasScope = snapshot.docs.some((doc) => {
        const assignment = doc.data();
        return assignment.tradeId === data.tradeId || assignment.batchId === data.batchId;
      });

      if (!hasScope) {
        throw new HttpsError(
          "permission-denied",
          "Teacher is not assigned to this student's trade or batch.",
        );
      }
    }
    // ADMIN/PRINCIPAL can read all - no additional check needed

    return {
      ...data,
      uid: data.uid || studentDoc.id,
      studentDocId: studentDoc.id,
      studentKey: studentDoc.id,
    };
  },
);