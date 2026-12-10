/**
 * List students with pagination and optional filters.
 *
 * PRINCIPAL may see all students.
 * TEACHER may see students within their assigned trade/batch only.
 * STUDENT may see only their own record.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { CollectionReference } from "firebase-admin/firestore";
import { isValidStatus, USER_STATUSES } from "../utils/permissions";

export interface StudentRecord {
  uid: string;
  name: string;
  email: string;
  rollNumber: string;
  tradeId: string;
  batchId: string;
  status: string;
  deviceUserId?: string | null;
}

export interface ListStudentsRequest {
  pageSize?: number;
  tradeId?: string;
  batchId?: string;
  status?: string;
}

export interface ListStudentsResponse {
  students: StudentRecord[];
  total: number;
}

export const listStudents = onCall<ListStudentsRequest>(
  async (request): Promise<ListStudentsResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }

    let query = adminDb.collection("students");

    // Apply filters based on role
    if (caller.role === "PRINCIPAL") {
      // PRINCIPAL sees all students
      if (request.data.tradeId) {
        query = query.where("tradeId", "==", request.data.tradeId) as CollectionReference;
      }
      if (request.data.batchId) {
        query = query.where("batchId", "==", request.data.batchId) as CollectionReference;
      }
      if (request.data.status) {
        query = query.where("status", "==", request.data.status) as CollectionReference;
      }
    } else if (caller.role === "TEACHER") {
      // TEACHER sees only students in assigned trade/batch
      const teacherAssignmentsRef = adminDb.collection("teacher_assignments");
      const assignmentsSnapshot = await teacherAssignmentsRef
        .where("teacherUid", "==", caller.uid)
        .get();

      const assignedTradeIds = new Set<string>();
      const assignedBatchIds = new Set<string>();

      assignmentsSnapshot.forEach((doc) => {
        const assignment = doc.data();
        if (assignment.tradeId) {
          assignedTradeIds.add(assignment.tradeId);
        }
        if (assignment.batchId) {
          assignedBatchIds.add(assignment.batchId);
        }
      });

      if (assignedTradeIds.size > 0) {
        query = query.where("tradeId", "in", Array.from(assignedTradeIds)) as CollectionReference;
      }
      if (assignedBatchIds.size > 0) {
        // For TEACHER, if they have batch assignments, also filter by those batches
        query = query.where("batchId", "in", Array.from(assignedBatchIds)) as CollectionReference;
      }
    } else if (caller.role === "STUDENT") {
      // STUDENT sees only own record
      query = query.where("uid", "==", caller.uid) as CollectionReference;
    }

    const snapshot = await query.get();

    const students: StudentRecord[] = [];
    snapshot.forEach((doc) => {
      const data = doc.data() as StudentRecord;
      students.push({
        uid: doc.id,
        name: data.name,
        email: data.email,
        rollNumber: data.rollNumber,
        tradeId: data.tradeId,
        batchId: data.batchId,
        status: data.status,
        deviceUserId: data.deviceUserId,
      });
    });

    return { students, total: students.length };
  },
);