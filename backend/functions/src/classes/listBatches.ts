/**
 * List batches with optional trade and status filtering.
 *
 * PRINCIPAL may see all batches.
 * TEACHER and STUDENT have limited access based on firestore.rules.
 */

import * as admin from "firebase-admin";
import { onCall } from "firebase-functions/v2/https";
import { HttpsError } from "firebase-functions/v2/https";
import { adminDb } from "../utils/admin";
import { getCallerUser, requirePrincipal } from "../utils/authz";
import { CollectionReference } from "firebase-admin/firestore";

export interface BatchRecord {
  id: string;
  name: string;
  tradeId?: string;
  academicYear: string;
  status: string;
}

export interface ListBatchesRequest {
  tradeId?: string;
  status?: string;
}

export interface ListBatchesResponse {
  batches: BatchRecord[];
}

export const listBatches = onCall<ListBatchesRequest>(
  async (request): Promise<ListBatchesResponse> => {
    if (!request.auth) {
      throw new HttpsError("unauthenticated", "Authentication required.");
    }

    const caller = await getCallerUser(request.auth.uid);
    if (!caller) {
      throw new HttpsError("permission-denied", "Authentication required.");
    }

    let query = adminDb.collection("batches");

    if (caller.role === "PRINCIPAL") {
      if (request.data.tradeId) {
        query = query.where("tradeId", "==", request.data.tradeId) as CollectionReference;
      }
      if (request.data.status) {
        query = query.where("status", "==", request.data.status) as CollectionReference;
      }
    } else if (caller.role === "TEACHER") {
      // TEACHER can see batches in their assigned trades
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
        "Students cannot list batches.",
      );
    }

    const snapshot = await query.get();

    const batches: BatchRecord[] = [];
    snapshot.forEach((doc) => {
      const data = doc.data() as BatchRecord;
      batches.push({
        id: doc.id,
        name: data.name,
        tradeId: data.tradeId,
        academicYear: data.academicYear,
        status: data.status,
      });
    });

    return { batches };
  },
);