/**
 * List subjects with optional trade and status filtering.
 *
 * PRINCIPAL may see all subjects.
 * TEACHER may see subjects in their assigned trades.
 * STUDENT cannot list subjects.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { CollectionReference } from "firebase-admin/firestore";

export interface SubjectRecord {
  id: string;
  code: string;
  name: string;
  tradeId: string;
  classBatchId: string;
  level: string;
  status: string;
}

export interface ListSubjectsRequest {
  tradeId?: string;
  status?: string;
}

export interface ListSubjectsResponse {
  subjects: SubjectRecord[];
}

export const listSubjects = onCall<ListSubjectsRequest>(
  async (request): Promise<ListSubjectsResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }

    let query = adminDb.collection("subjects");

    if (caller.role === "PRINCIPAL") {
      if (request.data.tradeId) {
        query = query.where("tradeId", "==", request.data.tradeId) as CollectionReference;
      }
      if (request.data.status) {
        query = query.where("status", "==", request.data.status) as CollectionReference;
      }
    } else if (caller.role === "TEACHER") {
      // TEACHER can see subjects in their assigned trades
      const teacherAssignmentsRef = adminDb.collection("teacher_assignments");
      const assignmentsSnapshot = await teacherAssignmentsRef
        .where("teacherUid", "==", caller.uid)
        .get();

      const assignedTradeIds = new Set<string>();
      assignmentsSnapshot.forEach((doc) => {
        const assignment = doc.data();
        if (assignment.tradeId) {
          assignedTradeIds.add(assignment.tradeId);
        }
      });

      if (assignedTradeIds.size > 0) {
        query = query.where("tradeId", "in", Array.from(assignedTradeIds)) as CollectionReference;
      }
      if (request.data.status) {
        query = query.where("status", "==", request.data.status) as CollectionReference;
      }
    } else if (caller.role === "STUDENT") {
      throw new HttpsError(
        "permission-denied",
        "Students cannot list subjects.",
      );
    }

    const snapshot = await query.get();

    const subjects: SubjectRecord[] = [];
    snapshot.forEach((doc) => {
      const data = doc.data() as SubjectRecord;
      subjects.push({
        id: doc.id,
        code: data.code,
        name: data.name,
        tradeId: data.tradeId,
        classBatchId: data.classBatchId,
        level: data.level,
        status: data.status,
      });
    });

    return { subjects };
  },
);